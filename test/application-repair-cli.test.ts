import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("CLI repairs an application and saves only explicitly accepted reusable facts", async () => {
  const home = await mkdtemp(join(tmpdir(), "wangshen-application-repair-"));
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html;charset=utf-8");
    response.end(`<!doctype html><main>
      <fieldset><legend>家庭情况</legend>
        <label>称谓<input readonly value="父亲"></label>
        <label>姓名<input></label>
      </fieldset>
      <fieldset><legend>家庭情况</legend>
        <button type="button" onclick="this.closest('fieldset').before(document.querySelector('template').content.cloneNode(true))">添加</button>
      </fieldset>
      <template><fieldset><legend>家庭情况</legend>
        <label>称谓<input></label><label>姓名<input></label>
      </fieldset></template>
      <fieldset><legend>求职意向</legend>
        <label>期望税前年薪<input type="number" step="0.01" value="16" onblur="this.value = Number(this.value).toFixed(2)"></label>
      </fieldset>
      <fieldset><legend>校园经历</legend>
        <label>组织名称<input value="校园数据社"></label>
        <label>职务<input required></label>
      </fieldset>
    </main>`);
  });
  const env = { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" };
  const run = (args: string[], input?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const proc = execFile(
        process.execPath,
        ["src/cli.ts", ...args],
        { env },
        (error, stdout, stderr) => {
          if (error) {
            reject(
              new Error(
                `wangshen ${args.join(" ")} failed: ${stdout || stderr}`,
                { cause: error },
              ),
            );
            return;
          }
          try {
            resolve(JSON.parse(stdout));
          } catch (parseError) {
            reject(parseError);
          }
        },
      );
      proc.stdin!.end(input === undefined ? undefined : JSON.stringify(input));
    });

  let task: string | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const csv = join(home, "records.csv");
    await writeFile(
      csv,
      [
        "平台,来源,模块,条目序号,字段,内容",
        "通用材料,基础材料,家庭成员,1,姓名,家人甲",
        "通用材料,基础材料,家庭成员,1,关系,母亲",
        "通用材料,基础材料,家庭成员,2,姓名,家人乙",
        "通用材料,基础材料,家庭成员,2,关系,父亲",
        "通用材料,基础材料,校园经历,1,组织名称,校园数据社",
      ].join("\n"),
    );
    await run(["import", csv]);

    const first = await run([
      "fill",
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/form`,
    ]);
    task = first.id;
    assert.ok(task);
    assert.equal(first.state, "needs_input");
    const family = first.recordDifferences.find(
      ({ section }) => section === "家庭情况",
    );
    assert.equal(family.rows.length, 1);
    assert.equal(family.rows[0].status, "matched");
    const [missing] = family.candidates.filter(
      ({ status }) => status === "missing",
    );
    assert.ok(missing?.recordId, JSON.stringify(family));
    assert.deepEqual(missing.fields, [
      { fieldKey: "name", values: ["家人甲"] },
      { fieldKey: "relationship", values: ["母亲"] },
    ]);
    const roleGap = first.gaps.find(({ label }) => label === "职务");
    assert.ok(roleGap, JSON.stringify(first));

    const salary = await run(["fields", task, "--section", "求职意向"]);
    assert.deepEqual(
      salary.sections.map(({ section }) => section),
      ["求职意向"],
    );
    const [annual] = salary.sections[0].rows[0].fields;
    assert.equal(annual.value, "16");

    const added = await run(["resume", task, "--stdin"], {
      addRows: [{ section: "家庭情况", recordId: missing.recordId }],
      answers: [
        {
          id: roleGap.id,
          value: "项目组长",
          scope: "task",
          confirmation: "我在校园数据社担任项目组长。",
        },
      ],
    });
    assert.equal(added.state, "needs_review", JSON.stringify(added));

    const latest = await run(["fields", task, "--section", "求职意向"]);
    const edited = await run(["resume", task, "--stdin"], {
      revision: latest.revision,
      edits: [{ id: annual.id, expectedOldValue: "16", newValue: "13" }],
    });
    assert.deepEqual(
      edited.editResults?.map(({ id, status, value }) => ({
        id,
        status,
        value,
      })),
      [{ id: annual.id, status: "applied", value: "13.00" }],
    );
    assert.equal(edited.state, "needs_review", JSON.stringify(edited));
    assert.deepEqual(await run(["status", task]), edited);

    const verified = await run(["fields", task, "--section", "求职意向"]);
    assert.equal(verified.sections[0].rows[0].fields[0].value, "13.00");
    const familyFields = await run(["fields", task, "--section", "家庭情况"]);
    assert.deepEqual(
      familyFields.sections[0].rows.map(({ fields }) =>
        fields.map(({ value }) => value),
      ),
      [
        ["父亲", "家人乙"],
        ["母亲", "家人甲"],
      ],
    );

    const { suggestions } = await run(["facts", "suggest", task]);
    assert.deepEqual(
      suggestions.map(({ section, fieldKey, value, status }) => [
        section,
        fieldKey,
        value,
        status,
      ]),
      [["校园经历", "role", "项目组长", "ready"]],
    );
    const [role] = suggestions;
    assert.equal(role.evidence.kind, "user");
    const inspectRecord = () => run(["records", "show", role.recordId]);
    assert.equal((await inspectRecord()).fields.role, undefined);
    assert.deepEqual(
      (await run(["facts", "accept", task, "--stdin"], { ids: [role.id] }))
        .accepted,
      [role.id],
    );
    assert.equal((await inspectRecord()).fields.role, "项目组长");

    const closed = await run(["close", task]);
    assert.equal(closed.closed, true);
    assert.deepEqual(
      await run(["fields", task, "--section", "求职意向"]),
      verified,
    );
    assert.deepEqual((await run(["facts", "suggest", task])).suggestions, []);
    task = undefined;
  } finally {
    try {
      if (task) await run(["close", task]);
    } finally {
      if (server.listening)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  }
});
