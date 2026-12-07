import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.ts";
import { upgradeProfile } from "../src/profile-migration.ts";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { indexText, resolveGap } from "../src/material.ts";

const confirmed = (value: string) => ({
  value,
  confirmation: "用户确认：" + value,
});
test("education GPA aliases preserve provenance, conflicts and record boundaries on upgrade", () => {
  const s = new Store(":memory:");
  try {
    const education = s.profile.create("education");
    const other = s.profile.create("education");
    const person = s.profile.create("person");
    const source = indexText(
      s,
      "scores.txt",
      "3.70/4.00\n\nGPA 3.70/4.00\n\n3.60/4.00",
    );
    const [p1, p2, p3] = s.profile.passages(source.id);
    s.profile.write(education, "gpa", '"3.70/4.00"', String(p1.id));
    s.profile.write(education, "成绩（ GPA ）", '"3.70/4.00"', String(p2.id));
    s.profile.write(education, "绩点", '"3.60/4.00"', String(p3.id));
    s.profile.write(person, "绩点", '"3.60/4.00"', String(p3.id));
    s.db.exec("pragma user_version = 1");
    upgradeProfile(s.profile);
    upgradeProfile(s.profile);

    const upgraded = s.profile.show(education);
    assert.deepEqual(upgraded.conflicts, ["gpa"]);
    assert.equal(
      upgraded.values.find((v) => v.value === "3.70/4.00")?.evidence.length,
      2,
    );
    assert.deepEqual(s.lookup("site", "教育经历", other, "成绩(GPA)"), []);
    assert.equal(s.profile.show(person).fields["绩点"], "3.60/4.00");
    assert.deepEqual(s.lookup("site", "教育经历", education, "成绩分位"), []);
    assert.equal(
      s.lookup("site", "教育经历", education, "成绩(GPA)").length,
      2,
    );

    s.profile.apply({
      requestId: "confirmed-score",
      records: [
        { id: education, fields: { 平均学分绩点: confirmed("3.60/4.00") } },
      ],
    });
    assert.deepEqual(s.lookup("site", "教育经历", education, "成绩(GPA)"), [
      { value: "3.60/4.00" },
    ]);
    assert.deepEqual(s.profile.show(education).fields, { gpa: "3.60/4.00" });
  } finally {
    s.db.close();
  }
});
test("Agent builds, cites, corrects and deletes records from the CLI without a task", () => {
  const dir = mkdtempSync(join(tmpdir(), "wangshen-profile-"));
  const run = (args: string[], payload?: unknown) =>
    JSON.parse(
      execFileSync(process.execPath, ["src/cli.ts", ...args], {
        env: { ...process.env, WANGSHEN_HOME: dir },
        input: JSON.stringify(payload),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
  const apply = (requestId: string, records: unknown[]) =>
    run(["records", "apply", "--stdin"], { requestId, records });
  try {
    assert.deepEqual(run(["records", "list"]), []);
    assert.ok(run(["records", "schema"]).employment);
    const path = join(dir, "cv.md");
    writeFileSync(path, "甲公司 2021-01 实习\n\n乙公司 2020-01 实习");
    const source = run(["material", "add", path]);
    const [one, two] = run(["material", "show", source.id]);
    const batch = [one, two].map((p, i) => ({
      kind: "employment",
      fields: {
        organization: { value: i ? "乙公司" : "甲公司", passage: p.id },
        employment_type: { value: "实习", passage: p.id },
      },
    }));
    const { ids } = apply("create", batch);
    assert.equal(ids.length, 2);
    assert.deepEqual(apply("create", batch).ids, ids);
    assert.throws(() => apply("create", [batch[0]]));
    assert.throws(() =>
      apply("typo", [
        { id: "missing", fields: { organization: confirmed("丙公司") } },
      ]),
    );
    assert.throws(() =>
      apply("bad", [
        batch[0],
        {
          kind: "employment",
          fields: { organization: { value: "丙", passage: one.id } },
        },
      ]),
    );
    assert.equal(run(["records", "list", "employment"]).length, 2);
    assert.equal(
      run(["records", "show", ids[0]]).fields.organization,
      "甲公司",
    );
    apply("conflict", [
      {
        id: ids[0],
        fields: { organization: { value: "乙公司", passage: two.id } },
      },
    ]);
    let row = run(["records", "show", ids[0]]);
    assert.deepEqual(row.conflicts, ["organization"]);
    assert.equal(
      row.values.find((v) => v.value === "甲公司").evidence[0].passage,
      one.id,
    );
    apply("correction", [
      { id: ids[0], fields: { organization: confirmed("乙公司") } },
    ]);
    row = run(["records", "show", ids[0]]);
    assert.equal(row.fields.organization, "乙公司");
    assert.deepEqual(row.conflicts, []);
    apply("old-source", [
      {
        id: ids[0],
        fields: { organization: { value: "甲公司", passage: one.id } },
      },
    ]);
    assert.deepEqual(run(["records", "show", ids[0]]).conflicts, []);
    assert.equal(
      run(["facts", "search", "公司名称"]).filter((r) => r.entity === ids[0])
        .length,
      1,
    );
    assert.equal(run(["records", "delete", ids[0]]).deleted, ids[0]);
    assert.equal(run(["records", "list"]).length, 1);
    assert.throws(() => run(["records", "show", ids[0]]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("legacy employment and internship migrate together with conflicting dates and provenance", () => {
  const dir = mkdtempSync(join(tmpdir(), "wangshen-upgrade-"));
  try {
    const path = join(dir, "db");
    const old = new DatabaseSync(path);
    old.exec(
      "create table facts(section text,entity text,label text,value text,unique(section,entity,label,value)); create table origins(source text,digest text,rownum integer,metadata text,fact integer,unique(source,digest,rownum))",
    );
    for (const [section, org, end] of [
      ["工作经历", "公司名称", "至今"],
      ["实习经历", "单位名称", "2021-10"],
    ]) {
      for (const [key, value] of [
        [org, "甲"],
        ["开始时间", "2021-01"],
        ["工作类型", "实习"],
        ["结束时间", end],
      ]) {
        const entity = JSON.stringify([
          section === "实习经历" ? "北森" : "通用材料",
          "材料",
          section,
          "1",
        ]);
        const row = old
          .prepare("insert into facts values(?,?,?,?)")
          .run(section, entity, key, value);
        old
          .prepare("insert into origins values('seed.csv','v1',?,'{}',?)")
          .run(row.lastInsertRowid, row.lastInsertRowid);
      }
    }
    old.close();
    for (let retry = 0; retry < 2; retry++) {
      const s = new Store(path);
      try {
        const [row] = s.profile.list("employment");
        assert.equal(s.profile.list("employment").length, 1);
        const record = s.profile.show(row.id);
        assert.equal(record.fields.organization, "甲");
        assert.deepEqual(record.conflicts, ["end_date"]);
        assert.equal(
          record.values.find((v) => v.key === "organization").evidence.length,
          2,
        );
        assert.deepEqual(s.records("实习经历", true).records, [row.id]);
      } finally {
        s.db.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("prefilled repeated rows bind by company before filling dates", async () => {
  const s = new Store(":memory:");
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    s.profile.apply({
      requestId: "seed",
      records: ["甲", "乙"].map((org, i) => ({
        kind: "employment",
        fields: {
          employment_type: confirmed("实习"),
          organization: confirmed(org),
          start_date: confirmed(i ? "2022-01" : "2021-01"),
        },
      })),
    });
    const page = await browser.newPage();
    await page.setContent(
      ["乙", "甲"]
        .map(
          (org) =>
            '<fieldset><legend>实习经历</legend><label>单位名称<input value="' +
            org +
            '"></label><label>开始时间<input></label></fieldset>',
        )
        .join(""),
    );
    await drive(page, s, "t");
    assert.deepEqual(
      await page
        .getByLabel("开始时间")
        .evaluateAll((es) => es.map((e) => e.value)),
      ["2022-01", "2021-01"],
    );
  } finally {
    await browser.close();
    s.db.close();
  }
});

test("a fact resolved for an empty or legacy form enters the editable profile", () => {
  const s = new Store(":memory:");
  try {
    const doc = indexText(s, "resume.txt", "示例学校");
    const [passage] = s.profile.passages(doc.id);
    const gap = {
      id: "old-field",
      section: "教育经历",
      entity: "legacy-school",
      label: "学校",
    };
    s.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run(
        "task",
        "https://example.test",
        "needs_input",
        JSON.stringify({ gaps: [gap] }),
      );
    resolveGap(s, "task", gap.id, {
      scope: "fact",
      source: passage.id,
      value: "示例学校",
    });
    const [record] = s.profile.list("education");
    assert.equal(s.profile.show(String(record.id)).fields.school, "示例学校");
    assert.equal(
      s.profile.show(String(record.id)).values[0].evidence[0].passage,
      passage.id,
    );
    assert.equal(
      s.lookup("", gap.section, gap.entity, gap.label)[0].value,
      "示例学校",
    );
  } finally {
    s.db.close();
  }
});
test("conflicts are excluded from usable fields; retry and normalized labels preserve record identity", () => {
  const s = new Store(":memory:");
  try {
    const material = indexText(s, "cv.txt", "实习 2021-02 至今");
    const [p] = s.profile.passages(material.id);
    const create = {
      kind: "employment",
      fields: {
        employment_type: { value: "实习", passage: p.id },
        end_date: { value: { ongoing: true }, passage: p.id },
      },
    };
    const {
      ids: [id],
    } = s.profile.apply({ requestId: "1", records: [create] });
    const second = s.profile.apply({ requestId: "2", records: [create] });
    assert.deepEqual(second.ids, [id]);
    s.profile.apply({
      requestId: "3",
      records: [
        { id, fields: { end_date: { value: "2021-02", passage: p.id } } },
      ],
    });
    assert.equal(s.profile.show(id).fields.end_date, undefined);
    s.profile.apply({
      requestId: "4",
      records: [{ id, fields: { end_date: confirmed("2021-02") } }],
    });
    assert.equal(s.profile.show(id).fields.end_date, "2021-02");
    const {
      ids: [person],
    } = s.profile.apply({
      requestId: "5",
      records: [{ kind: "个人信息", fields: { 姓名: confirmed("甲") } }],
    });
    assert.deepEqual(s.records("个人信息", false).records, [person]);
    assert.throws(() =>
      s.profile.apply({
        requestId: "invalid",
        records: [{ id: person, fields: { name: { value: "乙" } } }],
      }),
    );
    assert.throws(() =>
      s.profile.apply({
        requestId: "sort",
        records: [
          { id: person, sort_order: -1, fields: { name: confirmed("甲") } },
        ],
      }),
    );
  } finally {
    s.db.close();
  }
});

test("archiving a migrated singleton also withdraws its site-specific preferences", () => {
  const s = new Store(":memory:");
  try {
    s.import(
      "平台,来源,模块,条目序号,字段,内容\nA,X,个人信息,,姓名,甲",
      "seed",
    );
    const [record] = s.profile.list("person");
    s.db
      .prepare("insert into rules values(?,?,?,?,?,?)")
      .run("site", "个人信息", record.id, "姓名", "preference", "旧姓名");
    s.profile.delete(String(record.id));
    assert.deepEqual(s.records("个人信息", false).records, []);
    assert.deepEqual(s.lookup("site", "个人信息", "", "姓名"), []);
  } finally {
    s.db.close();
  }
});
