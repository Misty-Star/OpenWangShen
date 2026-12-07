import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { annotateBeisen, operateBeisen } from "../src/beisen.ts";

const trigger = `<div class="phoenix-select" onclick="panel.hidden=false">
  <span class="phoenix-select__placeHolder phoenix-select__placeHolder--show">请选择</span>
  <span class="phoenix-select__calcEle"></span><input class="phoenix-select__input"></div>`;
const cancel = '<button onclick="panel.hidden=true">取消</button>';
const confirm = `<button onclick="panel.hidden=true;
  if(!chosen.textContent) return;
  document.querySelector('.phoenix-select__calcEle').textContent=chosen.textContent;
  document.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show')">确定</button>`;
const radio = (name: string) =>
  `<div class="area-item-container">${name}<span class="icon-container">
  <button class="area-icon-RadioUnchecked" aria-label="选择" onclick="this.className='area-icon-RadioChecked';chosen.textContent=this.parentElement.parentElement.textContent.trim()"></button>
  </span></div>`;
const wrap = async (fn: (p: Page) => Promise<void>) => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    await fn(await browser.newPage());
  } finally {
    await browser.close();
  }
};

function cities(max: number, available = ["广州市", "深圳市"]) {
  const choices = available
    .map(
      (name) =>
        `<div class="area-item-container" hidden><span class="area-text-label">${name}</span>
       <span class="area-item-path">广东省/${name}</span>
       <span class="icon-container"><button class="area-icon-${max === 1 ? "Radio" : "Checkbox"}Unchecked">选择</button></span></div>`,
    )
    .join("");
  return (
    `<div class="form-item"><span class="form-item__text">期望工作城市</span>${trigger}</div>` +
    `<div id="panel" class="area-selector-container" hidden>
    <span class="select-data-num-limit">/${max}</span>
    <div class="area-search-input"><input></div>
    ${choices}<div class="right-container"><div class="select-data-container"></div></div>
    <button id="commit">确定</button>${cancel}</div>
    <script>
      const chosen = document.querySelector('.select-data-container');
      document.querySelector('.area-search-input input').oninput = (e) => {
        for (const row of panel.querySelectorAll('.area-item-container'))
          row.hidden = !row.querySelector('.area-text-label').textContent.includes(e.target.value);
      };
      for (const row of panel.querySelectorAll('.area-item-container')) {
        const icon = row.querySelector('button');
        icon.onclick = () => {
          icon.className = icon.className.replace('Unchecked', 'Checked');
          const item = document.createElement('span');
          item.className = 'select-area-text-label';
          item.textContent = row.querySelector('.area-text-label').textContent;
          chosen.appendChild(item);
        };
      }
      commit.onclick = () => {
        for (const item of chosen.children) {
          const tag = item.cloneNode(true);
          tag.className = 'phoenix-select__tag';
          document.querySelector('.phoenix-select').appendChild(tag);
        }
        document.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show');
        panel.hidden = true;
      };
    </script>`
  );
}

test("area multi-select separates CSV city choices from each province/city path", () =>
  wrap(async (page) => {
    for (const value of ["广东;广州；广东;深圳", "广州市；深圳市"]) {
      await page.setContent(cities(2));
      const result = await operateBeisen(
        page,
        page.locator(".phoenix-select"),
        value,
      );
      assert.equal(result?.current, "广州市；深圳市", result?.reason);
      assert.deepEqual(
        await page.locator(".phoenix-select__tag").allTextContents(),
        ["广州市", "深圳市"],
      );
      await page.goto("about:blank");
    }
  }));

test("area single-select requests a choice before changing the form", () =>
  wrap(async (page) => {
    await page.setContent(cities(1));
    const result = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "广东;广州；广东;深圳",
    );
    assert.match(result?.reason ?? "", /只能选择.*地区/);
    assert.equal(result?.reasonCode, "option_incompatible");
    assert.equal(
      await page
        .locator(".select-area-text-label,.phoenix-select__tag")
        .count(),
      0,
    );
    assert.equal(await page.locator("#panel").isVisible(), false);
  }));

test("single-address fields still accept either CSV path separator", () =>
  wrap(async (page) => {
    await page.setContent(cities(1).replace("期望工作城市", "籍贯"));
    const result = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "广东；广州",
    );
    assert.equal(result?.current, "广州市", result?.reason);
  }));

test("area multi-select cancels without committing a partial set of cities", () =>
  wrap(async (page) => {
    await page.setContent(cities(2, ["广州市"]));
    const result = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "广州市；深圳市",
    );
    assert.equal(result?.current, "");
    assert.match(result?.reason ?? "", /未找到/);
    assert.equal(await page.locator(".phoenix-select__tag").count(), 0);
    assert.equal(await page.locator("#panel").isVisible(), false);
  }));

test("city search keeps the visible leaf name separate from its path", () =>
  wrap(async (page) => {
    await page.setContent(
      trigger +
        `<div id="panel" class="area-selector-container" hidden>
      <div class="area-search-input"><input oninput="hits.hidden=!this.value"></div>
      <div id="hits" hidden><div class="area-item-container">
        <div class="area-item-name"><span class="icon-container" onclick="chosen.textContent='杭州市';this.firstChild.setAttribute('class','area-icon-RadioChecked')"><svg class="area-icon-RadioUnchecked"></svg></span><span class="area-text-label">杭州市</span></div><div class="area-item-path">浙江省/杭州市</div>
      </div></div><span id="chosen"></span>${confirm}${cancel}</div>`,
    );
    const result = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "杭州市",
    );
    assert.equal(result?.current, "杭州市", result?.reason);
  }));

test("Beisen area search disambiguates district names using their submitted path", () =>
  wrap(async (page) => {
    await page.setContent(
      trigger +
        `<div class="area-selector-container" style="display:block"><div class="area-item-container">干扰地区</div></div>
    <div id="panel" class="area-selector-container" hidden>
    <div class="area-search-input"><input oninput="setTimeout(()=>hits.hidden=!this.value,70)"></div>
    <div id="hits" hidden>${radio("福建省 / 福州市 / 鼓楼区")}${radio("江苏省 / 南京市 / 鼓楼区")}</div>
    <div class="right-container"><span class="select-data-container" id="chosen"></span></div>${confirm}${cancel}</div>`,
    );
    const root = page.locator(".phoenix-select");
    const ambiguous = await operateBeisen(page, root, "鼓楼区");
    assert.match(ambiguous?.reason ?? "", /不唯一/);
    assert.equal(await page.locator("#panel").isVisible(), false);
    const result = await operateBeisen(page, root, "江苏省南京市鼓楼区");
    assert.equal(result?.current, "江苏省 / 南京市 / 鼓楼区");
    assert.equal(await page.locator("#panel").isVisible(), false);
    assert.equal(
      (await operateBeisen(page, root, "福建省福州市鼓楼区"))?.current,
      result.current,
    );
  }));

test("Beisen area falls back to drilling through province/city and verifies only confirmed selections", () =>
  wrap(async (page) => {
    await page.setContent(
      trigger +
        `<div id="panel" class="area-selector-container" hidden>
    <div class="area-item-container" onclick="this.hidden=true;city.hidden=false">浙江省</div>
    <div id="city" hidden>${radio("杭州市")}</div>
    <div class="right-container"><span id="chosen" class="select-data-container"></span></div>
    ${confirm}${cancel}</div>`,
    );
    const root = page.locator(".phoenix-select");
    const regions = await operateBeisen(page, root);
    assert.deepEqual(regions?.options, ["浙江省"]);
    assert.equal(regions?.optionsStatus, "partial");
    assert.equal(
      (await operateBeisen(page, root, "浙江;杭州"))?.current,
      "杭州市",
    );
    await page.locator(".phoenix-select__calcEle").evaluate((el) => {
      el.textContent = "";
    });
    await page
      .locator("#panel button")
      .filter({ hasText: "确定" })
      .evaluate((el) => {
        el.onclick = () => {
          el.closest<HTMLElement>("#panel")!.hidden = true;
        };
      });
    const rejected = await operateBeisen(page, root, "杭州市");
    assert.equal(rejected?.current, "");
    assert.match(rejected?.reason ?? "", /确认/);
  }));

test("Phoenix dispatches from the owned popup and opens ordinary city dropdowns once", () =>
  wrap(async (page) => {
    await page.setContent(`<div class="form-item">
      <span class="form-item__text">出生城市</span>
      <div class="phoenix-select" onclick="window.opens++;menu.hidden=!menu.hidden">
        <input class="phoenix-select__input" aria-controls="menu">
        <span class="phoenix-select__placeHolder phoenix-select__placeHolder--show">请选择</span>
        <span class="phoenix-select__calcEle"></span>
      </div></div>
      <div class="area-selector-container">其他字段的地区</div>
      <div class="phoenix-selectList" id="menu" hidden>
        <div class="phoenix-selectList__listItem" onclick="selectCity(this)">杭州市</div>
      </div>
      <script>
        window.opens = 0;
        function selectCity(option) {
          document.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show');
          document.querySelector('.phoenix-select__calcEle').textContent = option.textContent;
          menu.hidden = true;
        }
      </script>`);
    await page.evaluate(annotateBeisen);
    const result = await operateBeisen(
      page,
      page.locator(".phoenix-select"),
      "杭州市",
    );
    assert.equal(result.current, "杭州市", result.reason);
    assert.equal(await page.evaluate(() => (window as any).opens), 1);
  }));

test("Phoenix opens a multi-area popup once even when the label is unfamiliar", () =>
  wrap(async (page) => {
    await page.setContent(
      cities(2)
        .replace("期望工作城市", "意向区域")
        .replace(
          "panel.hidden=false",
          "this.dataset.opens = Number(this.dataset.opens || 0) + 1;panel.hidden=false",
        ),
    );
    await page.evaluate(annotateBeisen);
    const root = page.locator(".phoenix-select");
    const result = await operateBeisen(page, root, "广州市；深圳市");
    assert.equal(result.current, "广州市；深圳市", result.reason);
    assert.equal(await root.getAttribute("data-opens"), "1");
  }));
