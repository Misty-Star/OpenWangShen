import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { annotateBeisen, operateBeisen } from "../src/beisen.ts";

const field = (name: string, id: string) =>
  `<div class="form-item"><label class="form-item__text">${name}</label>
    <div class="phoenix-select" id="${id}" onclick="document.querySelector('.phoenix-calendar').hidden=false">
      <input class="phoenix-select__input"><span class="phoenix-select__calcEle"></span>
    </div></div>`;

test("Phoenix rereads the visible month panel after a year change replaces the popup", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      field("获奖时间", "award") +
        `
      <div class="phoenix-calendar" hidden>
        <b>2025年</b>
        <button data-calendar-previous onclick="const p=this.parentElement.cloneNode(true);p.querySelector('b').textContent='2024年';this.parentElement.replaceWith(p)">前一年</button>
        ${Array.from({ length: 12 }, (_, i) => `<button onclick="award.querySelector('span').textContent='2024-' + this.dataset.month; this.parentElement.hidden=true" data-month="${String(i + 1).padStart(2, "0")}">${i + 1}月</button>`).join("")}
      </div>`,
    );
    await page.evaluate(annotateBeisen);
    const root = page.locator("#award");
    assert.equal(await root.getAttribute("data-fj-kind"), "date");
    assert.equal(
      (await operateBeisen(page, root, "2024-09")).current,
      "2024-09",
    );
    assert.equal(await page.locator(".phoenix-calendar").isVisible(), false);
  } finally {
    await browser.close();
  }
});

test("an open-ended date checks only the ending record's present checkbox", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const check =
      '<label class="phoenix-checkbox"><input type="checkbox">至今</label>';
    await page.setContent(`<div class="ux-standard-form">${field("工作开始时间", "start")}${field("工作结束时间", "end")}${check}</div>
      <div class="ux-standard-form">${field("结束时间", "other")}${check}</div>`);
    await page.evaluate(annotateBeisen);
    assert.equal(
      await page.locator("#start").getAttribute("data-fj-kind"),
      "date",
    );
    assert.equal(
      await page.locator("#end").getAttribute("data-fj-kind"),
      "date",
    );
    assert.equal(
      (await operateBeisen(page, page.locator("#end"), "现在")).current,
      "至今",
    );
    assert.equal(
      (await operateBeisen(page, page.locator("#end"))).current,
      "至今",
    );
    assert.equal(
      (await operateBeisen(page, page.locator("#start"))).current,
      "",
    );
    assert.equal(
      await page.locator("input[type=checkbox]").last().isChecked(),
      false,
    );
  } finally {
    await browser.close();
  }
});

test("a month-only answer to a full-date picker asks for day precision", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      field("入学时间", "start") +
        `<div class="phoenix-calendar" hidden>
      <span class="phoenix-calendar-year-select">2024年</span>
      <span class="phoenix-calendar-month-select">9月</span>
      <div class="phoenix-calendar-cell"><button class="phoenix-calendar-date" onclick="window.picked=true">1</button></div>
      </div>`,
    );
    await page.evaluate(annotateBeisen);
    const result = await operateBeisen(page, page.locator("#start"), "2024-09");
    assert.match(result.reason ?? "", /具体日期|具体日/);
    assert.equal(result.reasonCode, "date_precision");
    assert.equal(await page.evaluate(() => window.picked), undefined);
  } finally {
    await browser.close();
  }
});

test("a resolved end date handles the current row's present checkbox without changing the scanned field type", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const check =
      '<label class="phoenix-checkbox"><input type="checkbox">至今</label>';
    await page.setContent(
      '<div class="ux-standard-form">' +
        field("任职终点", "end") +
        check +
        "</div>" +
        '<div class="ux-standard-form">' +
        field("任职终点", "other") +
        check +
        "</div>",
    );
    await page.evaluate(annotateBeisen);
    const end = page.locator("#end");
    assert.equal(await end.getAttribute("data-fj-kind"), "picker");
    assert.equal(
      (await operateBeisen(page, end, "至今", "date", "end_date")).current,
      "至今",
    );
    assert.equal(await end.getAttribute("data-fj-kind"), "picker");
    assert.equal(
      await page.locator("input[type=checkbox]").last().isChecked(),
      false,
    );
  } finally {
    await browser.close();
  }
});
