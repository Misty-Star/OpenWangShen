import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import {
  indexText,
  search,
  resolveGap,
  resolveGapsForResume,
} from "../src/material.ts";
test("resolve a gap with a retrievable exact citation, keep drafts task-local", () => {
  const s = new Store(":memory:");
  indexText(s, "cv.txt", "第一段\f硕士入学于2021-09");
  const [cite] = search(s, "入学");
  assert.equal(cite.page, 2);
  const gap = {
    id: "x",
    label: "入学年月",
    section: "教育经历",
    entity: "master",
  };
  s.db
    .prepare("insert into tasks values(?,?,?,?)")
    .run(
      "t",
      "https://example.org",
      "needs_input",
      JSON.stringify({ gaps: [gap] }),
    );
  assert.throws(() =>
    resolveGap(s, "t", "x", { value: "2020", scope: "fact", source: cite.id }),
  );
  resolveGap(s, "t", "x", { value: "2021-09", scope: "fact", source: cite.id });
  assert.equal(s.db.prepare("select entity from facts").get().entity, "master");
  resolveGap(s, "t", "x", { value: "草稿", scope: "task" });
  assert.equal(s.db.prepare("select count(*) n from facts").get().n, 1);
});

test("batch resume atomically keeps task answers and cited or confirmed facts", () => {
  const s = new Store(":memory:");
  try {
    const entity = s.profile.create("education");
    const base = { entity, section: "教育经历", type: "text" };
    const gaps = [
      { ...base, id: "score", label: "gpa" },
      { ...base, id: "school", label: "学校名称" },
      {
        ...base,
        id: "multi",
        label: "多选",
        type: "select-multiple",
        optionsStatus: "complete",
        options: ["甲", "乙"],
      },
      {
        ...base,
        id: "partial",
        label: "城市",
        optionsStatus: "partial",
        options: ["丙"],
      },
      { ...base, id: "manual", label: "附件", manual: true },
      { ...base, id: "unbound", entity: "", label: "院系" },
    ];
    s.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run(
        "test",
        "https://example.test",
        "needs_input",
        JSON.stringify({ gaps, closed: true }),
      );
    const doc = indexText(s, "cv.txt", "绩点 3.8/4.0");
    const source = s.profile.passages(doc.id)[0].id;
    const fact = { id: "score", scope: "fact", value: "3.8/4.0", source };
    const confirmed = {
      id: "school",
      scope: "fact",
      value: "甲大学",
      confirmation: "我读的是甲大学。",
    };
    const batch = (answers: unknown[]) =>
      resolveGapsForResume(s, "test", { answers });
    for (const invalid of [
      { ...fact }, // repeated payload ID
      { id: "stale", value: "甲" },
      { id: "multi", value: "甲，丙" },
      { id: "manual", value: "附件.pdf" },
      { id: "unbound", scope: "fact", value: "甲", confirmation: "甲学院" },
      { ...confirmed, source },
      { ...confirmed, confirmation: "不相关的文字" },
      {
        ...confirmed,
        scope: "fact",
        value: "乙大学",
        source,
        confirmation: undefined,
      },
      { ...confirmed, source: "unknown" },
    ]) {
      assert.throws(() => batch([fact, invalid]));
      assert.equal(s.db.prepare("select count(*) n from answers").get()?.n, 0);
      assert.deepEqual(s.profile.show(entity).fields, {});
      assert.equal(
        s.db.prepare("select state from tasks").get()?.state,
        "needs_input",
      );
    }
    const before = s.db.prepare("select count(*) n from sources").get()?.n;
    assert.throws(() => batch([confirmed, { id: "manual", value: "x" }]));
    assert.equal(
      s.db.prepare("select count(*) n from sources").get()?.n,
      before,
    );

    assert.equal(
      batch([
        fact,
        confirmed,
        { id: "multi", value: "甲，乙" },
        { id: "partial", value: "丁" },
      ]),
      true,
    );
    assert.deepEqual(s.profile.show(entity).fields, {
      gpa: "3.8/4.0",
      school: "甲大学",
    });
    const evidence = s.profile
      .show(entity)
      .values.find((v) => v.key === "school")?.evidence;
    assert.equal(evidence?.[0].kind, "user");
    assert.equal(evidence?.[0].body, "我读的是甲大学。");
    assert.equal(
      s.db.prepare("select state from tasks").get()?.state,
      "running",
    );
    const draft = JSON.parse(
      String(
        s.db.prepare("select payload from answers where field='multi'").get()
          ?.payload,
      ),
    );
    assert.equal(draft.scope, "task");
    assert.throws(() => batch([confirmed]));
  } finally {
    s.db.close();
  }
});
