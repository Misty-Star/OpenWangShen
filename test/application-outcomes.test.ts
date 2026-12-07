import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserContext } from "playwright";
import { Store } from "../src/store.ts";
import { quotaReason } from "../src/application-quota.ts";
import {
  completedHistoryRecord,
  expectedAccount,
  reconcileHistory,
} from "../src/application-history.ts";

const target = "https://company.zhiye.com/campus/detail?jobAdId=42";
const reason = "校园招聘已达 3 个岗位上限";
const account = expectedAccount(target, "123");
const finished = { JobAdID: "42", IsCancel: false };

test("task status, batch list and retries honor terminal evidence without creating another task", () => {
  const home = mkdtempSync(join(tmpdir(), "fj-outcomes-"));
  const s = new Store(join(home, "materials.sqlite"));
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ["src/cli.ts", ...args], {
        env: { ...process.env, WANGSHEN_HOME: home },
        encoding: "utf8",
        timeout: 10_000,
      }),
    );
  try {
    for (const id of ["one", "duplicate", "different", "unknown"])
      s.applications.createTask(id, target);
    s.db.exec(
      `update tasks set state='needs_input', result='{"gaps":[{"id":"stale"}],"closed":true}'`,
    );
    s.applications.bindAccount("one", account);
    s.applications.bindAccount("duplicate", account);
    s.applications.bindAccount("different", expectedAccount(target, "234"));
    assert.equal(
      cli("applications", "quota", "one", reason).quota.source,
      "manual",
    );
    s.applications.recordQuota("one", "site_quota", reason);
    assert.equal(
      cli("applications", "quota", "one", "已达投递上限").quota.source,
      "website",
    );
    assert.equal(cli("resume", "one", "--stdin").state, "quota_blocked");
    assert.equal(cli("fill", target).id, "one");
    assert.equal(cli("status", "one").quota.summary, reason);
    assert.equal(cli("status", "duplicate").state, "needs_input");
    s.applications.confirm("one", "website", "receipt", {
      kind: "beisen_api",
      summary: "正式 Save 成功",
    });
    const status = cli("status", "one");
    assert.equal(status.state, "applied");
    assert.equal(status.formState, "needs_input");
    assert.deepEqual(status.gaps, []);
    const rows = cli(
      "tasks",
      "list",
      "different",
      "one",
      "duplicate",
      "unknown",
    );
    assert.deepEqual(
      rows.map((r: any) => r.state),
      ["needs_input", "applied", "applied", "needs_input"],
    );
    assert.equal(rows[2].application.taskId, "one");
    assert.equal(
      cli("resume", "one", "--stdin").application.evidenceKind,
      "beisen_api",
    );
    assert.equal(cli("fill", target).reusedTask, true);
    assert.equal(cli("tasks", "list").length, 4);
    assert.equal(
      s.applications.existing(target.replace("company.", "another.")),
      null,
    );
  } finally {
    s.db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a verified history receipt requires the same authenticated account around the exact job's finished row", async () => {
  const s = new Store(":memory:");
  try {
    s.applications.createTask("task", target);
    const history = (rows: any[]) => ({
      Code: 200,
      Data: {
        Finished: { Submissions: [{ Datas: rows }] },
        UnFinished: { Datas: [finished] },
      },
    });
    for (const row of [
      { ...finished, JobAdID: "142" },
      { ...finished, IsCancel: true },
      { ...finished, IsOtherPortalApply: true },
      { ...finished, CancelDate: "today" },
    ]) {
      assert.equal(completedHistoryRecord(history([row]), "42"), null);
    }
    let users = [123, 456];
    let result = history([]);
    const methods: string[] = [];
    const context = {
      request: {
        fetch: async (url: string, options: any) => {
          assert.equal(options.maxRedirects, 0);
          const path = new URL(url).pathname;
          methods.push([options.method, path].join(" "));
          const json = path.endsWith("GetUserInfoV2")
            ? { Code: 200, Data: { UserId: users.shift() } }
            : result;
          return {
            ok: () => true,
            json: async () => json,
            dispose: async () => {},
          };
        },
      },
    } as unknown as BrowserContext;
    assert.equal(
      (await reconcileHistory(s, "task", context)).state,
      "unconfirmed",
    );
    assert.deepEqual(methods, []);
    assert.equal(
      (await reconcileHistory(s, "task", context, account)).state,
      "unconfirmed",
    );
    assert.equal(s.applications.account("task"), undefined);
    users = [123, 123];
    assert.equal(
      (await reconcileHistory(s, "task", context, account)).state,
      "unconfirmed",
    );
    users = [123, 123];
    result = history([finished]);
    const matched = await reconcileHistory(s, "task", context);
    assert.equal(matched.application?.evidenceKind, "beisen_history");
    assert.equal(s.applications.get("task")?.source, "website");
    assert.deepEqual(methods.slice(-3), [
      "GET /api/Login/GetUserInfoV2",
      "POST /api/Submission/GetAllDeliveryRecord",
      "GET /api/Login/GetUserInfoV2",
    ]);
  } finally {
    s.db.close();
  }
});

test("quota evidence requires an exhausted limit", () => {
  assert.equal(quotaReason(reason), reason);
  assert.equal(quotaReason("您最多可投递 3 个岗位"), null);
  assert.equal(quotaReason("尚未达到岗位投递上限"), null);
  assert.equal(quotaReason("验证码次数已达上限"), null);
});
