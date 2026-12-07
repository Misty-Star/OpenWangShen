import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";

test("legacy review and closed tasks stay unconfirmed until a receipt or personal confirmation", () => {
  const dir = mkdtempSync(join(tmpdir(), "wangshen-legacy-applications-"));
  const path = join(dir, "materials.sqlite");
  const old = new DatabaseSync(path);
  old.exec(
    "create table tasks(id text primary key,url text,state text,result text)",
  );
  const url = "https://company.zhiye.com/zpdetail/42";
  const login = new URL("/login", url);
  login.searchParams.set("returnUrl", url);
  for (const state of ["ready_for_review", "closed"])
    old
      .prepare("insert into tasks values(?,?,?,?)")
      .run(state, login.href, state, "{}");
  old.close();
  const s = new Store(path);
  try {
    const ledger = s.applications;
    assert.deepEqual(ledger.list(), []);
    const manual = ledger.confirm("closed", "manual")!;
    assert.equal(manual.applicationUrl, login.href);
    const seen = ledger.confirm("closed", "website", "R-42")!;
    assert.equal(seen.confirmedAt, manual.confirmedAt);
    assert.equal(seen.applicationNumber, "R-42");
    assert.deepEqual(ledger.confirm("closed", "manual"), seen);
    assert.deepEqual(ledger.list(), [seen]);
    assert.throws(() => ledger.confirm("unknown", "manual"), /任务不存在/);

    const jobs = [
      "https://company.zhiye.com/form?jobAdId=42",
      "https://other.zhiye.com/form?jobAdId=42",
      "https://company.zhiye.com/form",
    ].map((applicationUrl, index) => ({
      jobId: String(index),
      title: "同名岗位",
      applicationUrl,
    }));
    assert.deepEqual(
      ledger.decorateJobs(jobs).jobs.map((job) => !!job.application),
      [true, false, false],
    );
    ledger.createTask("second", url, {
      jobId: "second",
      sourceType: "job",
      title: "另一次投递",
    });
    const latest = ledger.confirm("second", "manual");
    assert.deepEqual(ledger.list(), [latest, seen]);
    assert.equal(
      ledger.decorateJobs(jobs).jobs[0].application?.taskId,
      "second",
    );
  } finally {
    s.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
