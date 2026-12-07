import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { Store } from "../src/store.ts";
import { resolveGap } from "../src/material.ts";
import { drive, readFields } from "../src/browser.ts";

// Transcribed from the visible sections, labels and required markers in Aoto's
// resume editor on 2026-11-24. Each section in this capture has one record.
const expected: Record<string, [string, string, boolean][]> = {
  个人信息: [
    ["姓名", "text", true],
    ["性别", "radio-group", true],
    ["手机号码", "text", true],
    ["微信号", "text", true],
    ["QQ邮箱", "text", true],
    ["出生日期", "date", true],
    ["民族", "picker", true],
    ["出生城市", "text", true],
    ["籍贯", "picker", true],
    ["身高(厘米)", "text", true],
    ["最高学历", "picker", false],
    ["学习形式", "picker", false],
    ["已获得offer数", "picker", true],
    ["英语等级", "picker", false],
    ["自我评价", "textarea", false],
  ],
  求职意向: [
    ["期望薪资", "text", true],
    ["第一期望工作城市", "text", true],
    ["第二期望工作城市", "text", true],
  ],
  教育经历: [
    ["学校名称", "text", true],
    ["开始时间", "date", true],
    ["结束时间", "date", true],
    ["学历", "picker", true],
    ["学位", "picker", true],
    ["专业名称", "text", true],
    ["专业描述", "textarea", false],
  ],
  语言能力: [
    ["语言类型", "picker", false],
    ["掌握程度", "picker", false],
  ],
  工作经历: [
    ["公司名称", "text", true],
    ["开始时间", "date", true],
    ["结束时间", "date", true],
    ["职位名称", "text", true],
    ["工作地点", "picker", false],
    ["单位类型", "picker", false],
    ["工作职责", "textarea", true],
  ],
  实习经历: [
    ["单位名称", "text", true],
    ["开始时间", "date", true],
    ["结束时间", "date", true],
    ["证明人", "text", false],
    ["实习内容", "textarea", false],
  ],
  项目经历: [
    ["项目名称", "text", true],
    ["开始时间", "date", true],
    ["结束时间", "date", true],
    ["项目描述", "textarea", false],
    ["项目中职责", "textarea", false],
    ["项目成果", "textarea", false],
  ],
  附加信息: [
    ["兴趣爱好", "textarea", false],
    ["特长", "textarea", false],
    ["社会活动", "textarea", false],
  ],
  获奖情况: [
    ["获奖项", "text", true],
    ["获奖级别", "picker", false],
    ["获奖描述", "textarea", false],
    ["获奖时间", "date", true],
  ],
};

test("recognizes the complete Aoto Beisen resume form offline", async () => {
  const html = await readFile(
    new URL("./fixtures/aoto-beisen-resume.html", import.meta.url),
    "utf8",
  );
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(html);
    const fields = await readFields(page);
    const expectedFields = Object.entries(expected).flatMap(([section, rows]) =>
      rows.map(([name, type, required]) => ({
        section,
        index: 0,
        name,
        type,
        required,
      })),
    );
    assert.deepEqual(
      fields.map(({ section, index, name, type, required }) => ({
        section,
        index,
        name,
        type,
        required,
      })),
      expectedFields,
    );
    assert.equal(fields.filter((field) => field.beisen).length, 24);
  } finally {
    await browser.close();
  }
});

test("fills the complete offline form from an updated profile and reports remaining required fields", async () => {
  const html = await readFile(
    new URL("./fixtures/aoto-beisen-resume.html", import.meta.url),
    "utf8",
  );
  const store = new Store(":memory:");
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const confirmed = (value: string) => ({ value, confirmation: value });
    const record = (kind: string, values: Record<string, string>) => ({
      kind,
      fields: Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, confirmed(v)]),
      ),
    });
    const {
      ids: [person, employment],
    } = store.profile.apply({
      requestId: "initial",
      records: [
        record("person", {
          name: "旧姓名",
          phone: "13800000000",
          微信号: "fixture-wechat",
          QQ邮箱: "fixture@example.test",
          出生城市: "广州",
          "身高(厘米)": "170",
          自我评价: "离线整页测试",
        }),
        record("employment", {
          organization: "示例单位",
          employment_type: "实习",
          role: "开发实习生",
          description: "旧经历描述",
          证明人: "示例证明人",
        }),
        record("education", {
          school: "示例大学",
          major: "计算机科学",
          专业描述: "软件工程方向",
        }),
        record("project", {
          name: "离线项目",
          description: "项目描述示例",
          项目中职责: "测试",
          项目成果: "完成交付",
        }),
        record("求职意向", {
          期望薪资: "8000",
          第一期望工作城市: "广州",
          第二期望工作城市: "深圳",
        }),
        record("附加信息", {
          兴趣爱好: "阅读",
          特长: "写作",
          社会活动: "志愿服务",
        }),
        record("award", { name: "示例奖项", 获奖描述: "优秀项目" }),
      ],
    });
    store.profile.apply({
      requestId: "correction",
      records: [
        { id: person, fields: { name: confirmed("新姓名") } },
        {
          id: employment,
          fields: { description: confirmed("更新后的经历描述") },
        },
      ],
    });
    const page = await browser.newPage({ offline: true });
    await page.setContent(html);
    const result = await drive(page, store, "offline-aoto");
    const fields = await readFields(page);
    const actual: Record<string, string[]> = {};
    for (const field of fields.filter((f) =>
      ["text", "textarea"].includes(f.type),
    )) {
      (actual[field.section] ??= []).push(
        await page.locator('[data-wangshen="' + field.token + '"]').inputValue(),
      );
    }
    assert.deepEqual(actual, {
      个人信息: [
        "新姓名",
        "13800000000",
        "fixture-wechat",
        "fixture@example.test",
        "广州",
        "170",
        "离线整页测试",
      ],
      求职意向: ["8000", "广州", "深圳"],
      教育经历: ["示例大学", "计算机科学", "软件工程方向"],
      工作经历: ["示例单位", "开发实习生", "更新后的经历描述"],
      实习经历: ["示例单位", "示例证明人", "更新后的经历描述"],
      项目经历: ["离线项目", "项目描述示例", "测试", "完成交付"],
      附加信息: ["阅读", "写作", "志愿服务"],
      获奖情况: ["示例奖项", "优秀项目"],
    });
    assert.equal(result.state, "needs_input", JSON.stringify(result));
    const expectedGaps = Object.entries(expected).flatMap(([section, rows]) =>
      rows
        .filter(([, type]) => !["text", "textarea"].includes(type))
        .map(([name, , required]) => [section, name, required]),
    );
    assert.deepEqual(
      result.gaps.map((g) => [g.section, g.label, g.required]),
      expectedGaps,
    );
    assert.deepEqual(result.requiredFields, {
      total: Object.values(expected)
        .flat()
        .filter(([, , required]) => required).length,
      remaining: expectedGaps.filter(([, , required]) => required).length,
    });
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("reports required Phoenix attachments alongside normal gaps and counts invalid controls once", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage({ offline: true });
    const field = (name: string, control: string) =>
      `<div class="form-item"><div class="form-item__title"><span class="form-item__required">*</span><span class="form-item__text">${name}</span></div>${control}</div>`;
    const attachment = field(
      "附件",
      '<input type="file" hidden><button>上传附件</button>',
    );
    store.profile.create("education");
    const secondSchool = store.profile.create("education");
    store.profile.apply({
      requestId: "second-school-gpa",
      records: [
        {
          id: secondSchool,
          fields: {
            绩点: { value: "3.8/4.0", confirmation: "该校累计绩点为 3.8/4.0" },
          },
        },
      ],
    });
    await page.setContent(`<div class="form-root"><section><h2>教育经历</h2>
      <div class="ux-standard-form">${field("成绩(GPA)", "<input>")}${attachment}</div>
      <div class="ux-standard-form">${field("成绩(GPA)", '<input id="second-gpa">')}${field("专业排名", '<input aria-invalid="true">')}${attachment}</div>
    </section></div>`);
    const first = await drive(page, store, "attachments");
    assert.equal(first.state, "needs_input");
    assert.equal(await page.locator("#second-gpa").inputValue(), "3.8/4.0");
    assert.deepEqual(first.requiredFields, { total: 5, remaining: 4 });
    assert.deepEqual(
      first.gaps.map((g) => [g.section, g.index, g.label, !!g.manual]),
      [
        ["教育经历", 0, "成绩(GPA)", false],
        ["教育经历", 1, "专业排名", true],
        ["教育经历", 0, "附件", true],
        ["教育经历", 1, "附件", true],
      ],
    );
    assert.equal(new Set(first.gaps.map((g) => g.id)).size, 4);
    store.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run(
        "attachments",
        "https://example.test/form",
        first.state,
        JSON.stringify(first),
      );
    const answer = { scope: "task", value: "3.5" };
    assert.throws(
      () => resolveGap(store, "attachments", first.gaps[2].id, answer),
      /人工/,
    );
    resolveGap(store, "attachments", first.gaps[0].id, answer);
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "sample.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("fixture"),
      });
    const second = await drive(page, store, "attachments");
    assert.equal(await page.locator("input").first().inputValue(), "3.5");
    assert.deepEqual(second.requiredFields, { total: 5, remaining: 2 });
    assert.deepEqual(
      second.gaps.map((g) => g.id),
      [first.gaps[1].id, first.gaps[3].id],
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});
