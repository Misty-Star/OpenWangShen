import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Store } from "../src/store.ts";
test("installed-style CLI indexes and searches a local document", () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-test-")),
    path = join(home, "cv.md");
  writeFileSync(path, "在学校参与资料整理");
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ["src/cli.ts", ...args], {
        env: { ...process.env, WANGSHEN_HOME: home },
        encoding: "utf8",
      }),
    );
  assert.equal(run("material", "add", path).passages, 1);
  assert.equal(run("material", "search", "资料")[0].page, 1);
  assert.ok(run("attachment", "add", path).registered);
  assert.throws(() => run("status", "missing"));
});

test("gaps --context reads a legacy task without inventing observed values", () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-old-context-"));
  const store = new Store(join(home, "materials.sqlite"));
  const gaps = [
    { id: "old-award", label: "奖项", section: "获奖情况", index: 0 },
  ];
  store.db
    .prepare("insert into tasks values(?,?,?,?)")
    .run(
      "old",
      "https://example.test/form",
      "needs_input",
      JSON.stringify({ gaps }),
    );
  store.db.close();
  const json = execFileSync(
    process.execPath,
    ["src/cli.ts", "gaps", "old", "--context"],
    {
      env: { ...process.env, WANGSHEN_HOME: home },
      encoding: "utf8",
    },
  );
  assert.deepEqual(JSON.parse(json), { gaps, sectionContexts: [] });
});
