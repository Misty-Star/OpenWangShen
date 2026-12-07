import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { bindRows } from "../src/record-binding.ts";
import { upgradeProfile } from "../src/profile-migration.ts";

test("section-bound date grammar, missing and ambiguous labels, and exact custom fields", () => {
  const s = new Store(":memory:");
  try {
    const work = s.profile.create("employment");
    const school = s.profile.create("education");
    const match = (name: string) =>
      s.matchField("origin", "工作经历", work, name);
    s.profile.write(work, "start_date", '"2021-03"', undefined);
    s.profile.write(work, "期望月薪", '"1万"', undefined);
    assert.equal(match("任职起始年月").valueType, "date");
    assert.deepEqual(match("任职起始年月").values, [{ value: "2021-03" }]);
    assert.equal(match("任职截止日期").reasonCode, "value_missing");
    assert.equal(match("任职起止年月").reasonCode, "field_ambiguous");
    assert.equal(match("期望月薪").values[0].value, "1万");
    for (const unknown of [
      "目前月薪",
      "期望年薪",
      "期望任职起始年月",
      "入学日期",
    ])
      assert.equal(match(unknown).reasonCode, "field_unrecognized");
    assert.equal(
      s.matchField("origin", "教育经历", school, "任职起始年月").reasonCode,
      "field_unrecognized",
    );
    assert.equal(
      s.matchField("origin", "工作经历", "", "任职起始年月").reasonCode,
      "record_unbound",
    );
  } finally {
    s.db.close();
  }
});

test("v2 date aliases migrate once with conflicting evidence and keep working after correction", () => {
  const s = new Store(":memory:");
  try {
    const work = s.profile.create("employment");
    const doc = s.profile.source("document", "fixture", "v1");
    const passage = s.profile.passage(doc, 0, "fixture", 1, "2021-03");
    s.profile.write(work, "start_date", '"2021-01"', undefined);
    s.profile.write(work, "任职截止年月", '"至今"', undefined);
    s.profile.write(work, "工作开始时间", '"2021-03"', passage);
    s.db.exec("pragma user_version=2");
    upgradeProfile(s.profile);
    upgradeProfile(s.profile);
    assert.equal(
      s.matchField("site", "工作经历", work, "任职起始年月").reasonCode,
      "value_conflict",
    );
    const migrated = s.profile.show(work);
    assert.deepEqual(migrated.fields.end_date, { ongoing: true });
    assert.deepEqual(migrated.conflicts, ["start_date"]);
    assert.equal(
      migrated.values.find((v) => v.value === "2021-03")?.evidence[0].passage,
      passage,
    );
    s.profile.apply({
      requestId: "correct",
      records: [
        {
          id: work,
          fields: {
            任职开始月份: { value: "2021-03", confirmation: "2021-03" },
          },
        },
      ],
    });
    assert.deepEqual(s.lookup("site", "工作经历", work, "工作开始日期"), [
      { value: "2021-03" },
    ]);
  } finally {
    s.db.close();
  }
});

test("a confirmed company alias can bind prefilled rows in reverse order", () => {
  const s = new Store(":memory:");
  try {
    const url = "https://company.test/apply";
    const section = "工作经历";
    const ids = ["甲", "乙"].map((company) => {
      const id = s.profile.create("employment");
      s.profile.write(id, "organization", JSON.stringify(company), undefined);
      return id;
    });
    s.db
      .prepare("insert into field_mappings values(?,?,?,?)")
      .run(new URL(url).origin, section, "所在雇主", "organization");
    const fields = ["乙", "甲"].map((option, index) => ({
      section,
      index,
      name: "所在雇主",
      option,
      type: "text",
    }));
    assert.deepEqual(bindRows(s, "task", url, section, ids, fields), [
      ids[1],
      ids[0],
    ]);
  } finally {
    s.db.close();
  }
});
