import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { resolveGap } from "../src/material.ts";
test("employment date labels resolve both dates on each bound work record", () => {
  const s = new Store(":memory:");
  try {
    s.import(
      [
        "平台,来源,模块,条目序号,字段,内容",
        "通用材料,简历,工作经历,1,开始时间,2025-07",
        "通用材料,简历,工作经历,1,结束时间,2025-09",
        "通用材料,简历,工作经历,2,开始时间,2026-01",
        "通用材料,简历,工作经历,2,结束时间,至今",
      ].join("\n"),
      "sample",
    );
    const values = s
      .records("工作经历", true)
      .records.map((record) =>
        ["工作开始时间", "工作结束时间"].map((name) =>
          s
            .lookup("https://example.test", "工作经历", record, name)
            .map((v) => v.value),
        ),
      );
    assert.deepEqual(values, [
      [["2025-07"], ["2025-09"]],
      [["2026-01"], ["至今"]],
    ]);
  } finally {
    s.db.close();
  }
});
test("education study mode comes from the bound education record's education type", () => {
  const s = new Store(":memory:");
  try {
    s.import(
      [
        "平台,来源,模块,条目序号,字段,内容",
        "北森,简历,个人信息,,受教育类型,非全日制",
        "北森,简历,教育经历,1,受教育类型,全日制统分统招",
      ].join("\n"),
      "sample",
    );
    const [education] = s.records("教育经历", true).records;
    assert.deepEqual(
      s.lookup("https://example.test", "教育经历", education, "学习形式"),
      [{ value: "全日制统分统招" }],
    );
  } finally {
    s.db.close();
  }
});
test("widget source labels preserve conflicts and stay within the same record", () => {
  const s = new Store(":memory:");
  try {
    const add = s.db.prepare("insert into facts values(?,?,?,?)");
    add.run("语言能力", "1", "语言类型(语种)", "英语");
    add.run("语言能力", "1", "语言类型", "日语");
    add.run("语言能力", "2", "语言类型(语种)", "法语");
    const matches = s.lookup(
      "https://example.test",
      "语言能力",
      "1",
      "语言类型",
    );
    assert.deepEqual(matches.map((r) => r.value).sort(), ["日语", "英语"]);
  } finally {
    s.db.close();
  }
});
test("confirmed site-specific field mapping and preference can be reused", () => {
  const s = new Store(":memory:");
  s.db
    .prepare("insert into facts values(?,?,?,?)")
    .run("个人信息", "", "邮箱", "example@example.test");
  s.db.prepare("insert into tasks values(?,?,?,?)").run(
    "t",
    "https://example.test/apply",
    "needs_input",
    JSON.stringify({
      gaps: [{ id: "1", section: "个人信息", entity: "", label: "联系信箱" }],
    }),
  );
  resolveGap(s, "t", "1", { scope: "mapping", factId: 1 });
  assert.equal(
    s.lookup("https://example.test", "个人信息", "", "联系信箱")[0].value,
    "example@example.test",
  );
  assert.equal(
    s.lookup("https://other.test", "个人信息", "", "联系信箱").length,
    0,
  );
  resolveGap(s, "t", "1", {
    scope: "preference",
    confirmed: true,
    value: "偏好",
  });
  assert.equal(
    s.lookup("https://example.test", "个人信息", "", "联系信箱")[0].value,
    "偏好",
  );
});

test("a newly confirmed mapping reads each row's value and preserves existing row-specific rules", () => {
  const s = new Store(":memory:");
  try {
    const origin = "https://one.example.test";
    const section = "工作经历";
    const label = "单位内称谓";
    const records = ["研发", "设计", "策划"].map((role) => {
      const id = s.profile.create("employment");
      s.profile.write(id, "role", JSON.stringify(role), undefined);
      return id;
    });
    const [first, second, third] = records;
    const saveOld = s.db.prepare("insert into rules values(?,?,?,?,?,?)");
    saveOld.run(origin, section, first, label, "mapping", "organization");
    saveOld.run(origin, section, third, label, "preference", "项目主管");
    s.db.prepare("insert into tasks values(?,?,?,?)").run(
      "task",
      origin + "/apply",
      "needs_input",
      JSON.stringify({
        gaps: [
          { id: "first", label, section, entity: first },
          { id: "second", label, section, entity: second },
        ],
      }),
    );
    const role = s.profile.show(first).values.find((v) => v.key === "role")!;
    resolveGap(s, "task", "first", {
      scope: "mapping",
      factId: -Number(role.id),
    });
    const lookup = (entity: string) => s.lookup(origin, section, entity, label);
    assert.deepEqual(lookup(first), [{ value: "研发" }]);
    assert.deepEqual(lookup(second), [{ value: "设计" }]);
    assert.deepEqual(lookup(third), [{ value: "项目主管" }]);
    assert.deepEqual(
      s.lookup("https://two.example.test", section, second, label),
      [],
    );
    assert.deepEqual(s.lookup(origin, "实习经历", second, label), []);
    resolveGap(s, "task", "second", {
      scope: "fact",
      value: "美术设计",
      confirmation: "这份工作的职位为美术设计。",
    });
    assert.deepEqual(s.profile.show(second).fields, { role: "美术设计" });
    assert.deepEqual(lookup(second), [{ value: "美术设计" }]);
    assert.deepEqual(lookup(first), [{ value: "研发" }]);
  } finally {
    s.db.close();
  }
});
