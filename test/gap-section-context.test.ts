import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { Store } from "../src/store.ts";

test("a Phoenix review includes the complete award section even when only an optional field needs input", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage({ offline: true });
    const item = (label: string, input: string, required = false) =>
      `<div class="form-item"><div class="form-item__title"><span class="form-item__text">${label}</span>${required ? '<b class="form-item__required">*</b>' : ""}</div>${input}</div>`;
    const award = (title: string, description: string) =>
      `<div class="ux-standard-form">${item("奖项", `<input value="${title}">`)}${item("获奖描述", `<textarea>${description}</textarea>`, true)}</div>`;
    await page.setContent(`<div class="form-root">
      <section><h2>获奖情况</h2>${award("", "算法挑战赛一等奖")}${award("优秀学生", "年度综合评选")}</section>
      <section><h2>家庭情况</h2><div class="ux-standard-form">${item("关系", '<input value="父亲">')}</div></section>
    </div>`);
    const result = await drive(page, store, "award-review");
    assert.equal(result.state, "ready_for_review");
    assert.deepEqual(result.requiredFields, { total: 2, remaining: 0 });
    assert.equal(result.gaps.length, 1);
    assert.deepEqual(
      result.sectionContexts?.map((section) => section.section),
      ["获奖情况"],
    );
    const [first, second] = result.sectionContexts[0].rows;
    assert.deepEqual([first.index, second.index], [0, 1]);
    assert.equal(first.fields[0].id, result.gaps[0].id);
    assert.equal(first.fields[0].status, "gap");
    assert.deepEqual(
      first.fields.map((field) => field.label),
      ["奖项", "获奖描述"],
    );
    assert.equal(first.fields[1].value, "算法挑战赛一等奖");
    assert.deepEqual(
      second.fields.map((field) => field.value),
      ["优秀学生", "年度综合评选"],
    );
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("a missing family name includes visible locked values in its own row", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(`<fieldset><legend>家庭情况</legend>
      <label>关系<input readonly value="父亲"></label><label>姓名<input></label>
      <label>居住地<select disabled><option selected>深圳</option></select></label>
      <label hidden>隐藏字段<input readonly value="隐藏内容"></label></fieldset>`);
    const result = await drive(page, store, "family");
    assert.deepEqual(
      result.gaps.map((field) => field.label),
      ["姓名"],
    );
    const [row] = result.sectionContexts[0].rows;
    assert.equal(row.index, 0);
    assert.deepEqual(
      row.fields.map((field) => [field.label, field.value]),
      [
        ["关系", "父亲"],
        ["姓名", null],
        ["居住地", "深圳"],
      ],
    );
    assert.equal(row.fields[1].id, result.gaps[0].id);
  } finally {
    await browser.close();
    store.db.close();
  }
});
