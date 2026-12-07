import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { annotateBeisen, operateBeisen } from "../src/beisen.ts";

test("民族 waits for the SVG radio and modal footer to commit a searched ethnicity", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div class="form-item"><label class="form-item__text">民族</label>
      <div class="phoenix-select" onclick="modal.hidden=false"><input class="phoenix-select__input">
      <span class="phoenix-select__calcEle"></span></div></div>
      <div class="constant-main-selector-container" id="modal" hidden><div class="content-search"><input oninput="row.hidden=false"></div>
      <div class="list-data-container list-data-container-nobreadcrump"><div id="row" class="list-item-container" hidden>
      <div class="icon-container" onclick="setTimeout(()=>{this.firstChild.setAttribute('class','RadioChecked');ok.disabled=false},80)"><svg class="RadioUnchecked" width="12" height="12"></svg></div>
      <div class="item-text-label">回族</div></div></div>
      <div class="selector-footer-button"><button onclick="modal.hidden=true">取消</button>
      <button disabled id="ok" onclick="document.querySelector('.phoenix-select__calcEle').textContent='回族';modal.hidden=true">确定</button></div></div>`);
    await page.evaluate(annotateBeisen);
    const r = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "回族",
    );
    assert.equal(r.current, "回族", r.reason);
    assert.equal(await page.locator("#modal").isVisible(), false);
  } finally {
    await browser.close();
  }
});
