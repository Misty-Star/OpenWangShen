import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { Store } from "../src/store.ts";
import { resolveGap } from "../src/material.ts";

// Structure observed on the Beisen resume editor. Values and labels are fixture data.
const item = (name: string, control = '<input placeholder="请输入">') =>
  `<div class="form-item"><div class="form-item__title"><label class="form-item__text">${name}</label></div>
  <div class="form-item__control">${control}</div></div>`;
const record = (items: string) =>
  `<div class="ux-standard-form">${items}</div>`;

test("Beisen resume identifies labels, records and custom fields and resumes only the selected answer", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    const education = record(item("学校名称"));
    await page.setContent(`<div class="form-root"><input placeholder="搜索职位关键词">
      <div><div id="personal-info-6b8e">个人信息</div><div>${record(
        item("姓名") +
          item("微信号") +
          item(
            "性别",
            '<div class="phoenix-radio-group"><span class="phoenix-radio__radio-text">男</span></div>',
          ) +
          item(
            "出生日期",
            '<div class="phoenix-select"><input class="phoenix-select__input"></div>',
          ),
      )}</div></div>
      <div><div id="education-4c1a">教育经历</div><div>${education}${education}</div></div></div>`);
    const first = await drive(page, store, "t");
    assert.deepEqual(
      first.gaps.map((g) => [g.section, g.index, g.label]),
      [
        ["个人信息", 0, "姓名"],
        ["个人信息", 0, "微信号"],
        ["个人信息", 0, "性别"],
        ["个人信息", 0, "出生日期"],
        ["教育经历", 0, "学校名称"],
        ["教育经历", 1, "学校名称"],
      ],
    );
    assert.equal(new Set(first.gaps.map((g) => g.id)).size, 6);
    assert.equal(first.gaps[3].type, "date");
    assert.equal(first.gaps[3].fieldKey, "birth_date");
    assert.equal(first.gaps[3].reasonCode, "value_missing");
    assert.match(first.gaps[3].reason, /缺少资料/);
    store.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run("t", "https://example.test/", "needs_input", JSON.stringify(first));
    resolveGap(store, "t", first.gaps[0].id, {
      scope: "task",
      value: "李同学",
    });
    resolveGap(store, "t", first.gaps[5].id, { scope: "task", value: "乙校" });
    resolveGap(store, "t", first.gaps[3].id, {
      scope: "task",
      value: "2000-01-01",
    });
    const second = await drive(page, store, "t");
    assert.match(
      second.gaps.find((gap) => gap.id === first.gaps[3].id)?.reason ?? "",
      /弹层/,
    );
    assert.deepEqual(
      second.gaps.map((g) => g.id),
      first.gaps.slice(1, 5).map((g) => g.id),
    );
    assert.deepEqual(
      await page.locator("input").evaluateAll((es) => es.map((e) => e.value)),
      ["", "李同学", "", "", "", "乙校"],
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("indistinguishable controls never reuse the same answer or fact", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(
      "<label>姓名<input></label><label>姓名<input></label>",
    );
    store.db
      .prepare("insert into facts values(?,?,?,?)")
      .run("个人信息", "", "姓名", "甲");
    const result = await drive(page, store, "t");
    assert.equal(result.state, "needs_input");
    assert.equal(result.gaps.length, 2);
    assert.ok(
      result.gaps.every((gap) => gap.manual && /重复/.test(gap.reason)),
    );
    assert.deepEqual(
      await page.locator("input").evaluateAll((es) => es.map((e) => e.value)),
      ["", ""],
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("Moka pairs visible attachment titles with their hidden upload inputs", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(`<nav><input placeholder="搜索职位关键词"></nav>
      <main data-nav-id="block-uploadInfo">
        <div class="apply-field-1"><span class="title-a">附件简历</span><input hidden type="file"></div>
        <div class="apply-field-2"><span class="title-b">成绩单</span><input hidden type="file"></div>
      </main>`);
    const result = await drive(page, store, "t");
    assert.deepEqual(
      result.gaps.map((gap) => gap.label),
      ["附件简历", "成绩单"],
    );
    assert.notEqual(result.gaps[0].id, result.gaps[1].id);
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("resolve refuses a repeated field ID in a previously saved task", () => {
  const store = new Store(":memory:");
  try {
    const gap = {
      id: "duplicate",
      label: "请输入",
      section: "个人信息",
      entity: "",
    };
    store.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run(
        "t",
        "https://example.test/form",
        "needs_input",
        JSON.stringify({ gaps: [gap, gap] }),
      );
    assert.throws(
      () => resolveGap(store, "t", gap.id, { scope: "task", value: "甲" }),
      /重复|不唯一/,
    );
    assert.equal(
      store.db.prepare("select count(*) n from answers").get()!.n,
      0,
    );
  } finally {
    store.db.close();
  }
});

test("isolates unnamed and duplicate controls, resumes only the clearly identified field", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(`<form><fieldset><legend>个人信息</legend>
      <input aria-label="姓名"><input aria-label="备用邮箱"><input aria-label="备用邮箱">
      <input placeholder="请输入" required><input aria-label="备注"></fieldset></form>`);
    for (const [key, value] of [
      ["姓名", "甲"],
      ["备用邮箱", "wrong@example.test"],
      ["请输入", "错误"],
    ]) {
      store.db
        .prepare("insert into facts values(?,?,?,?)")
        .run("个人信息", "", key, value);
    }
    const first = await drive(page, store, "t");
    assert.equal(
      await page.getByLabel("姓名", { exact: true }).inputValue(),
      "甲",
    );
    assert.equal(first.state, "needs_input");
    assert.equal(new Set(first.gaps.map((g) => g.id)).size, 4);
    const held = first.gaps.filter((g) => g.manual);
    assert.equal(held.length, 3);
    assert.deepEqual(
      held.map((g) => g.reasonCode),
      ["field_ambiguous", "field_ambiguous", "field_unrecognized"],
    );
    assert.ok(held.every((g) => g.label && g.section === "个人信息"));
    store.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run("t", "https://example.test/", "needs_input", JSON.stringify(first));
    for (const gap of held) {
      assert.throws(
        () => resolveGap(store, "t", gap.id, { value: "错误" }),
        /人工/,
      );
    }
    const note = first.gaps.find((g) => g.label === "备注");
    resolveGap(store, "t", note.id, { value: "仅备注" });
    await page
      .locator("input")
      .last()
      .evaluate((el) => el.parentElement.prepend(el));
    const second = await drive(page, store, "t");
    assert.equal(await page.getByLabel("备注").inputValue(), "仅备注");
    assert.equal(second.gaps.length, 3);
    assert.deepEqual(
      await page
        .getByLabel("备用邮箱")
        .evaluateAll((els) => els.map((el) => el.value)),
      ["", ""],
    );
    assert.equal(await page.getByPlaceholder("请输入").inputValue(), "");
    await page.getByPlaceholder("请输入").fill("人工填写");
    assert.equal((await drive(page, store, "t")).gaps.length, 2);
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("ambiguous employment rows hold their dependent fields while a separate section is filled", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    const person = store.profile.create("person");
    store.profile.write(person, "name", JSON.stringify("甲"), undefined);
    for (const organization of ["甲公司", "乙公司"]) {
      const record = store.profile.create("employment");
      store.profile.write(
        record,
        "organization",
        JSON.stringify(organization),
        undefined,
      );
      store.profile.write(
        record,
        "role",
        JSON.stringify(organization + "职务"),
        undefined,
      );
    }
    for (const markup of [
      '<input aria-label="公司名称" value="未知公司">',
      '<input aria-label="公司名称"><input aria-label="公司名称">',
    ]) {
      await page.setContent(`<fieldset><legend>工作经历</legend>${markup}<input aria-label="职务"></fieldset>
        <fieldset><legend>个人信息</legend><input aria-label="姓名"></fieldset>`);
      const result = await drive(page, store, "t");
      assert.equal(await page.getByLabel("姓名").inputValue(), "甲");
      assert.equal(await page.getByLabel("职务").inputValue(), "");
      assert.ok(result.gaps.find((g) => g.label === "职务")?.manual);
    }
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("resume recognizes a manually selected unnamed picker without opening it", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(`<form><div class="ant-select" onclick="document.body.dataset.opened='yes'"></div>
      <input aria-label="备注"></form>`);
    assert.equal((await drive(page, store, "t")).gaps.length, 2);
    await page.locator(".ant-select").evaluate((el) => {
      el.innerHTML = '<span class="ant-select-selection-item">人工选择</span>';
    });
    const next = await drive(page, store, "t");
    assert.deepEqual(
      next.gaps.map((g) => g.label),
      ["备注"],
    );
    assert.equal(await page.locator("body").getAttribute("data-opened"), null);
  } finally {
    await browser.close();
    store.db.close();
  }
});
