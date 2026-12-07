import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { Store } from "../src/store.ts";

// Values in DOM order are the human-authored oracle. An empty string means that
// automatically writing a value would be an error, even when the profile has one.
const forms = [
  {
    name: "native and ARIA controls",
    html: `<form><label>姓名<input></label><input aria-label="手机号码">
      <span id="mail">电子邮箱</span><input aria-labelledby="mail">
      <label>最高学历<select><option value="">请选择</option><option>硕士</option></select></label>
      <label>联系地址<input value="已有地址"></label></form>`,
    expected: ["林甲", "13800000001", "lin@example.test", "硕士", "已有地址"],
  },
  {
    name: "Phoenix form",
    html: `<div class="form-root"><div><h2>个人信息</h2><div class="ux-standard-form">
      <div class="form-item"><div class="form-item__title"><label class="form-item__text">姓名</label></div><input></div>
      <div class="form-item"><div class="form-item__title"><label class="form-item__text">邮箱</label></div><input></div>
      </div></div></div>`,
    expected: ["林甲", "lin@example.test"],
  },
  {
    name: "semantically bound nested labels",
    html: `<form><label for="a"><span>姓名</span></label><input id="a">
      <label><strong>邮箱</strong><input type="email"></label>
      <label for="b"><span>手机号</span></label><input id="b"></form>`,
    expected: ["林甲", "lin@example.test", "13800000001"],
  },
  {
    name: "legacy table with one shared heading",
    html: `<table>
      <tr><th>邮箱</th><td><input></td></tr>
      <tr><th>姓名</th><td><input></td></tr>
      <tr><th>手机号</th><td><input><input></td></tr></table>`,
    expected: ["lin@example.test", "林甲", "", ""],
  },
  {
    name: "definition list with ambiguous terms",
    html: `<dl>
      <dt>手机号码</dt><dd><input></dd>
      <dt>电子邮箱</dt><dd><input></dd>
      <dt>姓名</dt><dt>紧急联系人姓名</dt><dd><input></dd></dl>`,
    expected: ["13800000001", "lin@example.test", ""],
  },
  {
    name: "separate personal and contact records with an unknown field",
    html: `<section><h2>个人信息</h2><label>姓名<input></label><label>手机号<input></label></section>
      <section><h2>紧急联系人</h2><label>姓名<input></label><label>手机号<input></label></section>
      <section><h2>其他信息</h2><input required placeholder="请输入"></section>`,
    expected: ["林甲", "13800000001", "周乙", "13800000002", ""],
  },
  {
    name: "indistinguishable contacts beside an independent applicant",
    html: `<section><h2>个人信息</h2><label>电子邮箱<input></label></section>
      <section><h2>紧急联系人</h2><label>手机号<input></label><label>手机号<input></label></section>`,
    expected: ["lin@example.test", "", ""],
  },
  {
    name: "two education records",
    html: `<fieldset><legend>教育经历</legend><label>学校名称<input></label><label>专业<input></label></fieldset>
      <fieldset><legend>教育经历</legend><label>学校名称<input></label><label>专业<input></label></fieldset>`,
    expected: ["甲校", "数学", "乙校", "电子工程"],
  },
];

test("labeled controls receive the correct synthetic profile values or remain untouched", async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const addFacts = store.db.prepare("insert into facts values(?,?,?,?)");
    for (const [section, entity, fields] of [
      [
        "个人信息",
        "applicant",
        {
          姓名: "林甲",
          手机号: "13800000001",
          邮箱: "lin@example.test",
          最高学历: "硕士",
          联系地址: "档案地址",
        },
      ],
      ["紧急联系人", "contact", { 姓名: "周乙", 手机号: "13800000002" }],
      ["教育经历", "undergrad", { 学校名称: "甲校", 专业: "数学" }],
      ["教育经历", "graduate", { 学校名称: "乙校", 专业: "电子工程" }],
    ] as const) {
      for (const [label, value] of Object.entries(fields))
        addFacts.run(section, entity, label, value);
    }

    const page = await browser.newPage();
    const controls = page.locator("input, select, textarea");
    const values = () =>
      controls.evaluateAll((elements) =>
        elements.map((el) => (el as HTMLInputElement).value),
      );
    const errors: string[] = [];
    let writes = 0,
      wrong = 0,
      missing = 0,
      held = 0,
      preserved = 0;

    for (const form of forms) {
      await page.setContent(form.html);
      const before = await values();
      assert.equal(before.length, form.expected.length, form.name);
      await drive(page, store, form.name);
      const after = await values();
      assert.equal(after.length, before.length, form.name);
      for (const [i, actual] of after.entries()) {
        const expected = form.expected[i];
        if (before[i] !== actual) {
          writes++;
          if (actual !== expected) wrong++;
        } else if (actual === expected) {
          if (actual === "") held++;
          else preserved++;
        } else {
          missing++;
        }
        if (actual !== expected) {
          errors.push(
            `${form.name} #${i + 1}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
          );
        }
      }
    }
    t.diagnostic(
      `forms=${forms.length} controls=${forms.reduce((n, f) => n + f.expected.length, 0)} writes=${writes} wrong=${wrong} missing=${missing} held=${held} preserved=${preserved}`,
    );
    assert.deepEqual(errors, []);
  } finally {
    store.db.close();
    await browser.close();
  }
});
