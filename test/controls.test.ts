import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { Store } from "../src/store.ts";
import { drive } from "../src/browser.ts";
import { fileURLToPath } from "node:url";
test("fills a searchable option and local attachment, including an empty placeholder option", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const s = new Store(":memory:");
    const path = fileURLToPath(import.meta.url);
    s.db.prepare("insert into files values(?)").run(path);
    for (const [key, value] of [
      ["学校", "样例大学"],
      ["学历", "硕士"],
      ["简历", path],
    ])
      s.db
        .prepare("insert into facts values(?,?,?,?)")
        .run("个人信息", "", key, value);
    await page.setContent(`<label>学校<input role=combobox oninput="setTimeout(()=>document.querySelector('[role=option]').hidden=false,50)"></label>
 <div role=option hidden onclick="this.setAttribute('aria-selected','true');this.hidden=true;window.selected=true">样例大学</div>
 <label>学历<select><option selected>请选择</option><optgroup disabled><option value="wrong">硕士</option></optgroup><option>硕士</option></select></label>
 <label>简历<input type=file></label>`);
    assert.equal((await drive(page, s, "t")).state, "needs_review");
    assert.equal(await page.getByLabel("学历").inputValue(), "硕士");
    assert.equal(await page.evaluate(() => window.selected), true);
    assert.equal(
      await page.getByLabel("简历").evaluate((el) => el.files.length),
      1,
    );
  } finally {
    await browser.close();
  }
});

test("native radio groups follow form ownership, and each checkbox retains its own answer", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(`<form id="first"><fieldset><legend>意向城市</legend>
      <input type="radio" name="city" value="gz" id="gz"><label for="gz"><b>广州</b></label>
      <label><input type="radio" name="city" disabled>不可选</label>
      <div hidden><input type="radio" name="city" aria-label="隐藏"></div>
    </fieldset></form>
    <label><input form="first" type="radio" name="city" value="sz" required>深圳</label>
    <form id="second"><fieldset><legend>意向城市</legend>
      <label><input type="radio" name="city" value="wh">武汉</label>
      <label><input type="radio" name="city" value="wh2">武汉</label>
    </fieldset></form>
    <label><input type="checkbox" name="notice"><span>接收通知</span></label>`);
    const first = await drive(page, store, "t");
    assert.deepEqual(
      first.gaps.map((g) => [g.label, g.options, g.optionsStatus]),
      [
        ["意向城市", ["广州", "深圳"], "complete"],
        ["意向城市", ["武汉", "武汉"], "complete"],
        ["接收通知", ["是", "否"], "complete"],
      ],
    );
    assert.equal(first.gaps[0].required, true);
    assert.notEqual(first.gaps[0].id, first.gaps[1].id);
    for (const [i, value] of ["深圳", "武汉", "否"].entries()) {
      store.db
        .prepare("insert into answers values(?,?,?)")
        .run("t", first.gaps[i].id, JSON.stringify({ value }));
    }
    const second = await drive(page, store, "t");
    assert.equal(await page.getByLabel("深圳").isChecked(), true);
    assert.equal(await page.getByLabel("接收通知").isChecked(), false);
    assert.deepEqual(
      second.gaps.map((g) => g.id),
      [first.gaps[1].id],
    );
    assert.match(second.gaps[0].reason, /不唯一/);
    assert.equal(await page.locator("#second :checked").count(), 0);
  } finally {
    store.db.close();
    await browser.close();
  }
});
