import assert from "node:assert/strict";
import test from "node:test";
import { Store } from "../src/store.ts";
import { indexText } from "../src/material.ts";
import { saveFieldSnapshot } from "../src/page-fields.ts";
import { suggestFacts, acceptFacts } from "../src/fact-suggestions.ts";

test("review reusable facts against their record and evidence before an atomic, idempotent acceptance", () => {
  const s = new Store(":memory:");
  try {
    const record = s.profile.create("project");
    s.profile.write(record, "name", JSON.stringify("校园数据项目"), undefined);
    s.profile.write(record, "end_date", JSON.stringify("2025-06"), undefined);
    s.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run("t", "https://example.test/form", "ready_for_review", "{}");
    indexText(
      s,
      "实践.md",
      "校园数据项目，项目角色：组长，结束时间：2025-07。",
    );
    const fields = [
      ["role", "项目角色", "组长"],
      ["end_date", "结束时间", "2025-07"],
      ["description", "项目描述", "缺少佐证"],
      ["年薪", "期望税前年薪", "13"],
    ].map(([fieldKey, label, value]) => ({
      id: fieldKey,
      fieldKey,
      entity: record,
      label,
      type: "text",
      required: false,
      status: "filled",
      value,
      access: "editable",
    }));
    const save = () =>
      saveFieldSnapshot(s, "t", {
        url: "https://example.test/form",
        step: "form",
        sections: [{ section: "项目经历", rows: [{ index: 0, fields }] }],
      });
    save();
    const suggestions = suggestFacts(s, "t").suggestions;
    assert.deepEqual(
      suggestions.map((p) => p.status),
      ["ready", "conflict", "needs_evidence"],
    );
    const [role, month, description] = suggestions;
    assert.deepEqual(month.existingValues, ["2025-06"]);
    assert.ok(role.evidence?.passage);
    assert.deepEqual(s.profile.lookup(record, "role"), []);
    assert.throws(
      () => acceptFacts(s, "t", { ids: [role.id, month.id] }),
      /冲突/,
    );
    assert.deepEqual(s.profile.lookup(record, "role"), []);
    assert.throws(() => acceptFacts(s, "t", { ids: [description.id] }), /来源/);
    assert.deepEqual(acceptFacts(s, "t", { ids: [role.id] }).accepted, [
      role.id,
    ]);
    assert.deepEqual(acceptFacts(s, "t", { ids: [role.id] }).accepted, [
      role.id,
    ]);
    assert.deepEqual(
      s.profile
        .show(record)
        .values.find((v) => v.key === "role")
        ?.evidence.map((e) => e.kind),
      ["document"],
    );
    fields[0].value = "成员";
    save();
    assert.throws(() => acceptFacts(s, "t", { ids: [description.id] }), /快照/);
  } finally {
    s.db.close();
  }
});
