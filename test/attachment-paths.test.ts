import assert from "node:assert/strict";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.ts";
import { validatedAttachmentPaths } from "../src/attachment-paths.ts";
import { resolveGap, resolveGapsForResume } from "../src/material.ts";

test("file answers are task-local, validated before resume and canonicalized", () => {
  const s = new Store(":memory:");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wangshen-files-")));
  try {
    const one = join(dir, "cv.pdf"),
      two = join(dir, "sample.txt"),
      unregistered = join(dir, "private.txt");
    for (const file of [one, two, unregistered]) writeFileSync(file, "test");
    const link = join(dir, "shortcut");
    symlinkSync(one, link);
    const allow = s.db.prepare("insert into files values(?)");
    for (const path of [one, two, dir]) allow.run(path);
    const base = { type: "file", section: "附件", entity: "", label: "材料" };
    const gaps = [
      { ...base, id: "single" },
      { ...base, id: "multi", multiple: true },
      { ...base, id: "ordinary", type: "text" },
    ];
    s.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run("t", "https://example.org", "needs_input", JSON.stringify({ gaps }));
    for (const invalid of [
      [],
      ["relative.pdf"],
      [one, link],
      [dir],
      [one, unregistered],
      [two, null],
      [null],
      [""],
    ]) {
      assert.throws(() =>
        resolveGapsForResume(s, "t", {
          answers: [
            { id: "single", value: one },
            { id: "multi", value: invalid },
          ],
        }),
      );
      assert.equal(s.db.prepare("select count(*) n from answers").get()?.n, 0);
    }
    assert.throws(() => resolveGap(s, "t", "single", { value: [one] }));
    assert.throws(() => resolveGap(s, "t", "ordinary", { value: [one, two] }));
    assert.throws(() =>
      resolveGap(s, "t", "multi", {
        value: one,
        scope: "fact",
        confirmation: one,
      }),
    );
    resolveGap(s, "t", "single", { value: link });
    resolveGapsForResume(s, "t", {
      answers: [{ id: "multi", value: [two, link] }],
    });
    const saved = s.db.prepare("select payload from answers where field=?");
    assert.equal(JSON.parse(String(saved.get("single")?.payload)).value, one);
    assert.deepEqual(JSON.parse(String(saved.get("multi")?.payload)).value, [
      two,
      one,
    ]);

    unlinkSync(one);
    symlinkSync(unregistered, one);
    assert.throws(() => validatedAttachmentPaths(s, one, false), /登记/);
    unlinkSync(two);
    assert.throws(() => validatedAttachmentPaths(s, two, false), /不可访问/);
  } finally {
    s.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
