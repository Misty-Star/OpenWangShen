import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { resolveGap } from "../src/material.ts";
import { Store } from "../src/store.ts";

test("degree pickers use their own sections and resume with a committed option", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    const degree = (section: string, label: string, id: string) => `
      <section><h2>${section}</h2><div class="ant-select" aria-label="${label}">
        <input role="combobox" aria-controls="${id}" onclick="document.getElementById('${id}').hidden=false">
        <span class="ant-select-selection-item"></span>
      </div></section>
      <div role="listbox" id="${id}" hidden>${["本科", "硕士"]
        .map(
          (name) =>
            `<div role="option" onclick="this.parentElement.previousElementSibling.querySelector('.ant-select-selection-item').textContent=this.textContent;this.parentElement.hidden=true">${name}</div>`,
        )
        .join("")}</div>`;
    await page.setContent(
      degree("个人信息", "最高学历", "highest") +
        degree("教育经历", "学历", "degree1") +
        degree("教育经历", "学历", "degree2"),
    );
    const add = store.db.prepare("insert into facts values(?,?,?,?)");
    add.run("个人信息", "", "最高学历", "硕士");
    add.run("教育经历", "e1", "学历", "本科");
    add.run("教育经历", "e2", "学校", "乙校");
    const result = await drive(page, store, "t");
    const selections = () =>
      page.locator(".ant-select-selection-item").allTextContents();
    assert.deepEqual(await selections(), ["硕士", "本科", ""]);
    assert.deepEqual(
      result.gaps.map((g) => [g.section, g.index, g.options]),
      [["教育经历", 1, ["本科", "硕士"]]],
    );
    store.db
      .prepare("insert into tasks values(?,?,?,?)")
      .run("t", "https://example.test/", result.state, JSON.stringify(result));
    resolveGap(store, "t", result.gaps[0].id, { scope: "task", value: "硕士" });
    assert.equal((await drive(page, store, "t")).gaps.length, 0);
    assert.deepEqual(await selections(), ["硕士", "本科", "硕士"]);
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("a late-mounted form and a field revealed by a selection are scanned before review", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent("<main></main>");
    await page.evaluate(() =>
      setTimeout(() => {
        document.querySelector("main")!.innerHTML =
          `<button role="switch" aria-label="正在就读" aria-checked="false"
        onclick="this.setAttribute('aria-checked','true');document.querySelector('label').hidden=false"></button>
        <label hidden>院系名称<input></label>`;
      }, 300),
    );
    store.db
      .prepare("insert into facts values(?,?,?,?)")
      .run("个人信息", "", "正在就读", "是");
    const result = await drive(page, store, "t");
    assert.equal(result.state, "needs_input");
    assert.deepEqual(
      result.gaps.map((g) => g.label),
      ["院系名称"],
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});
