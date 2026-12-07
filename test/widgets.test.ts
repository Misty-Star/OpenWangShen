import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { annotateWidgets, operateWidget } from "../src/widgets.ts";

test("generic searchable picker uses its portal and verifies the committed selection", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div role="listbox"><div role="option" onclick="window.wrong=true">本科</div></div>
      <div class="ant-select" aria-label="最高学历"><span class="ant-select-selection-item"></span>
      <input role="combobox" aria-controls="mine" onclick="mine.hidden=false"
      oninput="setTimeout(()=>mine.firstElementChild.hidden=false,100)"></div>
      <div id="mine" role="listbox" hidden><div role="option" hidden onclick="mine.hidden=true;document.querySelector('span').textContent=this.textContent">本科</div></div>`);
    await page.evaluate(annotateWidgets);
    const picker = page.locator("[data-fj-kind=picker]");
    assert.equal(await picker.count(), 1);
    assert.equal((await operateWidget(page, picker, "本科")).current, "本科");
    assert.equal(await page.evaluate(() => window.wrong), undefined);
    assert.equal((await operateWidget(page, picker, "硕士")).current, "本科");
    await page.locator("span").evaluate((el) => (el.textContent = ""));
    await page
      .getByRole("option", { includeHidden: true })
      .last()
      .evaluate((el) => (el.onclick = () => {}));
    assert.equal(
      (await operateWidget(page, picker, "本科")).reasonCode,
      "control_rejected",
    );
  } finally {
    await browser.close();
  }
});

test("generic annotations and operations support radio groups, toggles, dates and labelled inputs", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div class="el-radio-group" aria-label="学历"><label class="el-radio"><input type="radio" name="r">本科</label>
      <label class="el-radio"><input type="radio" name="r">硕士</label></div>
      <button role="switch" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">可调剂</button>
      <div class="ivu-date-picker"><input type="date"></div><div class="el-form-item"><label>姓名</label><div class="el-input"><input></div></div>`);
    await page.evaluate(annotateWidgets);
    const field = (kind: string) => page.locator(`[data-fj-kind="${kind}"]`);
    assert.deepEqual(
      (await operateWidget(page, field("radio-group"))).options,
      ["本科", "硕士"],
    );
    assert.equal(
      (await operateWidget(page, field("radio-group"), "硕士")).current,
      "硕士",
    );
    assert.equal(
      (await operateWidget(page, field("switch"), "是")).current,
      "是",
    );
    assert.equal(
      (await operateWidget(page, field("date"), "2025-04")).reasonCode,
      "date_precision",
    );
    assert.equal(
      (await operateWidget(page, field("date"), "2025-04-02")).current,
      "2025-04-02",
    );
    assert.equal(await field("text").getAttribute("data-fj-label"), "姓名");
  } finally {
    await browser.close();
  }
});

test("readonly date picks from its own calendar and month inputs accept ISO dates", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div class="ant-picker"><input readonly aria-controls="dates" onclick="dates.hidden=false"></div>
      <div id="dates" class="ant-picker-panel" hidden><td></td><button title="2025-01-15" onclick="document.querySelector('input').value=this.title;dates.hidden=true">15</button></div>
      <div class="el-date-editor"><input placeholder="YYYY-MM" /></div>`);
    await page.evaluate(annotateWidgets);
    const fields = page.locator("[data-fj-kind=date]");
    assert.equal(
      (await operateWidget(page, fields.nth(0), "2025-01-15")).current,
      "2025-01-15",
    );
    assert.equal(
      (await operateWidget(page, fields.nth(1), "2025-01-15")).current,
      "2025-01",
    );
  } finally {
    await browser.close();
  }
});

test("Ant's virtual list and Element's selected placeholder are resolved within the owning picker", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div class="ant-select"><input aria-controls="virtual" onclick="popup.hidden=false"><span class="ant-select-selection-item"></span></div>
    <div id="popup" class="ant-select-dropdown" hidden><div id="virtual" role="listbox" style="height:0;overflow:hidden"></div>
    <div class="ant-select-item-option" onclick="document.querySelector('span').textContent=this.textContent;popup.hidden=true">甲</div></div>
    <div class="el-select"><span class="el-select__selected-item el-select__placeholder">乙</span></div>`);
    await page.evaluate(annotateWidgets);
    const fields = page.locator("[data-fj-kind=picker]");
    assert.equal(
      (await operateWidget(page, fields.nth(0), "甲")).current,
      "甲",
    );
    assert.equal((await operateWidget(page, fields.nth(1))).current, "乙");
    await fields
      .nth(1)
      .locator("span")
      .evaluate((el) => {
        el.textContent = "请选择";
      });
    assert.equal((await operateWidget(page, fields.nth(1))).current, "");
  } finally {
    await browser.close();
  }
});

test("mapped calendar combobox uses its linked day grid and asks for missing precision", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<input role="combobox" aria-haspopup="grid" aria-controls="days" onclick="days.hidden=false" onkeydown="if(event.key==='Escape')days.hidden=true">
      <div role="grid" id="days" hidden><button title="2025-01-15" onclick="document.querySelector('input').value=this.title;days.hidden=true">15</button></div>`);
    await page.evaluate(annotateWidgets);
    const box = page.getByRole("combobox");
    assert.equal(await box.getAttribute("data-fj-kind"), "picker");
    assert.equal(
      (await operateWidget(page, box, "2025-01", "date")).reasonCode,
      "date_precision",
    );
    assert.equal(await box.inputValue(), "");
    assert.equal(
      (await operateWidget(page, box, "2025-01-15", "date")).current,
      "2025-01-15",
    );
  } finally {
    await browser.close();
  }
});

test("plain controls find adjacent labels without crossing field rows", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<form><div><span>最高学历</span><div><input placeholder="请输入"></div></div>
      <div><span>意向岗位</span><select><option>请选择</option></select></div>
      <div><textarea placeholder="请输入"></textarea></div></form>`);
    await page.evaluate(annotateWidgets);
    assert.deepEqual(
      await page
        .locator("input,select,textarea")
        .evaluateAll((controls) =>
          controls.map((c) => c.getAttribute("data-fj-label")),
        ),
      ["最高学历", "意向岗位", null],
    );
  } finally {
    await browser.close();
  }
});

test("sd picker selects the specified year and month and reads the committed month", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div class="sd-picker-input-1"><input readonly aria-controls="calendar" onclick="calendar.hidden=false"></div>
    <div id="calendar" hidden><button class="sd-basic-selector-year-x" onclick="items.innerHTML='<button class=sd-basic-year-item-a>2025</button>'">选择年份</button>
    <div id="items" class="sd-basic-year-container-x" onclick="if(event.target.textContent==='2025'){this.innerHTML=Array.from({length:12},(_,i)=>'<button class=sd-basic-year-item-m>'+String(i+1)+'月</button>').join('')}else if(event.target.textContent==='4月'){document.querySelector('input').value='2025-04';calendar.hidden=true}"></div></div>`);
    await page.evaluate(annotateWidgets);
    assert.equal(
      (
        await operateWidget(
          page,
          page.locator("[data-fj-kind=date]"),
          "2025-04",
        )
      ).current,
      "2025-04",
    );
  } finally {
    await browser.close();
  }
});
