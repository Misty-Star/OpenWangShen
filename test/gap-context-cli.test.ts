import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("CLI pairs each award gap with its description through status and partial resume", async () => {
  const home = await mkdtemp(join(tmpdir(), "wangshen-award-context-"));
  const award = (description: string) => `<fieldset><legend>获奖情况</legend>
    <label>奖项<input required></label><label>获奖描述<textarea>${description}</textarea></label></fieldset>`;
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(award("创新项目评选一等奖") + award("算法挑战赛二等奖"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" };
  const run = (args: string[], input?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const proc = execFile(
        process.execPath,
        ["src/cli.ts", ...args],
        { env },
        (err, stdout) => {
          if (err) reject(err);
          else resolve(JSON.parse(stdout));
        },
      );
      proc.stdin!.end(input === undefined ? undefined : JSON.stringify(input));
    });
  let task: string | undefined;
  try {
    const first = await run([
      "fill",
      `http://127.0.0.1:${server.address().port}/form`,
    ]);
    task = first.id;
    assert.equal(first.state, "needs_input");
    assert.deepEqual(
      first.gaps.map((gap) => [gap.label, gap.index]),
      [
        ["奖项", 0],
        ["奖项", 1],
      ],
    );
    assert.deepEqual(
      first.sectionContexts?.map((context) => context.section),
      ["获奖情况"],
    );
    const [firstRow, secondRow] = first.sectionContexts[0].rows;
    for (const [row, gap, description] of [
      [firstRow, first.gaps[0], "创新项目评选一等奖"],
      [secondRow, first.gaps[1], "算法挑战赛二等奖"],
    ]) {
      assert.equal(row.index, gap.index);
      assert.equal(row.fields[0].id, gap.id);
      assert.equal(row.fields[0].status, "gap");
      assert.equal(row.fields[1].value, description);
    }
    assert.deepEqual(
      (await run(["status", task])).sectionContexts,
      first.sectionContexts,
    );
    assert.deepEqual(await run(["gaps", task]), first.gaps);
    assert.deepEqual(await run(["gaps", task, "--context"]), {
      gaps: first.gaps,
      sectionContexts: first.sectionContexts,
    });

    const next = await run(["resume", task, "--stdin"], {
      answers: [{ id: first.gaps[0].id, value: "创新项目奖" }],
    });
    assert.deepEqual(
      next.gaps.map((gap) => gap.id),
      [first.gaps[1].id],
    );
    const rows = next.sectionContexts[0].rows;
    assert.equal(rows[0].fields[0].value, "创新项目奖");
    assert.equal(rows[1].fields[0].id, next.gaps[0].id);
    assert.deepEqual(
      (await run(["status", task])).sectionContexts,
      next.sectionContexts,
    );
  } finally {
    try {
      if (task) await run(["close", task]);
    } finally {
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  }
});
