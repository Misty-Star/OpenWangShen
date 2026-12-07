import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { annotateBeisen, operateBeisen } from "../src/beisen.ts";

const trigger = (name: string) =>
  `<div class="form-item"><label class="form-item__text">${name}</label>
  <div class="phoenix-select" onclick="panel.hidden=!panel.hidden">
  <div class="phoenix-select__placeHolder phoenix-select__placeHolder--show">请选择</div>
  <input class="phoenix-select__input"><span class="phoenix-select__calcEle"></span></div></div>`;
const commit = `document.querySelector('.phoenix-select__calcEle').textContent=this.textContent;
  document.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show');panel.hidden=true`;

test("Phoenix reads its own portaled choices and preserves a committed degree on retry", async () => {
  const b = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await b.newPage();
    await page.setContent(
      trigger("最高学历") +
        `<div class="phoenix-selectList"><div class="phoenix-selectList__listItem" onclick="throw Error('wrong list')">硕士</div></div>
      <div id="panel" hidden class="phoenix-selectList">
      <div class="phoenix-selectList__listItem" aria-disabled="true">博士</div>
      <div class="phoenix-selectList__listItem">请选择</div>
      <div class="phoenix-selectList__listItem" onclick="${commit}">本科</div>
      <div class="phoenix-selectList__listItem" onclick="${commit}">硕士</div></div>`,
    );
    await page.evaluate(annotateBeisen);
    const widget = page.locator("[data-fj-beisen]");
    assert.equal(await widget.getAttribute("data-fj-kind"), "picker");
    const available = await operateBeisen(page, widget);
    assert.deepEqual(available.options, ["本科", "硕士"]);
    assert.equal(available.optionsStatus, "complete");
    assert.equal(await page.locator("#panel").isVisible(), false);
    assert.equal((await operateBeisen(page, widget, "硕士")).current, "硕士");
    assert.equal((await operateBeisen(page, widget, "本科")).current, "硕士");
  } finally {
    await b.close();
  }
});

test("Phoenix waits for portal search results and rejects uncommitted or ambiguous choices", async () => {
  const b = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await b.newPage();
    await page.setContent(
      trigger("院校") +
        `<div id="panel" class="phoenix-selectList" hidden>
    <input oninput="setTimeout(()=>document.querySelector('#answers').hidden=false,100)">
    <div id="answers" hidden><div class="phoenix-selectList__listItem" onclick="${commit}">某大学</div></div></div>`,
    );
    await page.evaluate(annotateBeisen);
    const widget = page.locator("[data-fj-beisen]");
    assert.equal(
      (await operateBeisen(page, widget, "某大学")).current,
      "某大学",
    );
    await page.setContent(
      trigger("最高学历") +
        `<div id="panel" class="phoenix-selectList" hidden>
    <div class="phoenix-selectList__listItem" onclick="panel.hidden=true;document.querySelector('.phoenix-select__input').value='硕士'">硕士</div>
    <div class="phoenix-selectList__listItem">本科</div><div class="phoenix-selectList__listItem">本科</div></div>`,
    );
    await page.evaluate(annotateBeisen);
    assert.match(
      (await operateBeisen(page, widget, "本科")).reason ?? "",
      /多个|不唯一|重复/,
    );
    const rejected = await operateBeisen(page, widget, "硕士");
    assert.equal(rejected.current, "");
    assert.ok(rejected.reason);
  } finally {
    await b.close();
  }
});

test("Phoenix selected radio and calendar date are read back from the field", async () => {
  const b = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await b.newPage();
    await page.setContent(
      trigger("出生日期") +
        `<div id="panel" hidden class="phoenix-calendar">
    <span class="phoenix-calendar-year-select">2025年</span><span class="phoenix-calendar-month-select">9月</span>
    <button class="phoenix-calendar-prev-year-btn" onclick="document.querySelector('.phoenix-calendar-year-select').textContent='2024年'">前一年</button>
    <table><tr><td class="phoenix-calendar-cell"><span aria-disabled="false" class="phoenix-calendar-date"
    onclick="panel.hidden=true;document.querySelector('.phoenix-select__input').value='2024-09-03';document.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show')">3</span></td></tr></table></div>
    <div class="phoenix-radio-group"><div class="phoenix-radio-group__radioItem" onclick="this.setAttribute('aria-checked','true')"><span class="phoenix-radio">是</span></div></div>`,
    );
    await page.evaluate(annotateBeisen);
    const radios = page.locator('[data-fj-kind="radio-group"]');
    assert.deepEqual((await operateBeisen(page, radios)).options, ["是"]);
    assert.equal((await operateBeisen(page, radios, "是")).current, "是");
    const date = page.locator('[data-fj-kind="date"]');
    assert.equal(
      (await operateBeisen(page, date, "2024-09-03")).current,
      "2024-09-03",
    );
  } finally {
    await b.close();
  }
});

test("Phoenix opens mouse-down triggers and finds degree aliases in a virtualized list", async () => {
  const b = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await b.newPage();
    await page.setContent(
      trigger("最高学历").replace("onclick=", "onmousedown=") +
        `<div id="panel" class="phoenix-selectList" hidden>
      <div class="phoenix-selectList__virtualList-holder" style="height:40px;overflow:auto" onscroll="if(this.scrollTop>0) this.querySelector('.phoenix-selectList__listItem').textContent='硕士研究生'">
      <div class="phoenix-selectList__virtualList-holder-inner" style="height:200px"><div class="phoenix-selectList__listItem" onclick="${commit}">本科</div></div></div></div>`,
    );
    await page.evaluate(annotateBeisen);
    const result = await operateBeisen(
      page,
      page.locator("[data-fj-beisen]"),
      "硕士",
    );
    assert.equal(result.current, "硕士研究生");
  } finally {
    await b.close();
  }
});
