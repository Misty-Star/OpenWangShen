import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { readFields } from "../src/browser.ts";
import { readFieldValues } from "../src/field-readback.ts";

test("reads current displayed choices and award details without interacting with the form", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(`<fieldset><legend>获奖情况</legend>
      <label>奖项<input></label><label>获奖描述<textarea>旧描述</textarea></label>
      <label>级别<select><option value="">请选择</option><option value="national">国家级</option></select></label>
      <label>类别<select multiple><option selected value="a">专业类</option><option selected value="b">竞赛类</option></select></label>
      <label><input name="issuer" type="radio" value="1">学院</label>
      <label><input name="issuer" type="radio" value="2">学校</label>
      <label>证明材料<input type="file"></label>
      <div role="combobox" aria-label="获奖年份" onclick="throw Error('只读采集不能打开下拉框')"><input value="检索关键词"></div>
      <label>已移除字段<input></label>
    </fieldset>`);
    const fields = await readFields(page);
    await page.getByLabel("获奖描述").fill("算法赛\n一等奖");
    await page.getByLabel("级别").selectOption("national");
    await page.getByLabel("学校").check();
    await page.getByLabel("证明材料").setInputFiles({
      name: "奖状.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("fixture"),
    });
    await page.getByLabel("已移除字段").evaluate((el) => el.remove());
    assert.deepEqual(await readFieldValues(page, fields), [
      { status: "empty", value: null },
      { status: "filled", value: "算法赛\n一等奖" },
      { status: "filled", value: "国家级" },
      { status: "filled", value: ["专业类", "竞赛类"] },
      { status: "filled", value: "学校" },
      { status: "filled", value: ["奖状.pdf"] },
      { status: "empty", value: null },
      { status: "unreadable", value: null },
    ]);
  } finally {
    await browser.close();
  }
});

test("Phoenix presents confirmed attachment names after its file input resets", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    const card = (filename: string, state = "") =>
      `<div data-status="${state}"><i class="file-card-type"></i><span>${filename}</span></div>`;
    const uploader = (cards: string) => `<div class="form-item">
      <div class="form-item__title"><label class="form-item__text">获奖证明</label></div>
      <div class="file-uploader__wrapper"><div class="file-uploader__button">上传</div>
      <input type="file" multiple hidden><div class="file-uploader__list-view">${cards}</div></div></div>`;
    await page.setContent(`<div class="form-root"><section><h2>获奖情况</h2><div class="ux-standard-form">
      ${uploader(card("证书.pdf") + card("附页.jpg"))}
      ${uploader(card("仍在上传.pdf", "uploading"))}${uploader("")}
    </div></section></div>`);
    const fields = await readFields(page);
    assert.deepEqual(await readFieldValues(page, fields), [
      { status: "filled", value: ["证书.pdf", "附页.jpg"] },
      { status: "unreadable", value: null },
      { status: "empty", value: null },
    ]);
  } finally {
    await browser.close();
  }
});

test("reads off and mixed toggle states without changing the form", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(
      '<button role="switch" aria-label="异地工作" aria-checked="false">异地工作</button><label>资料齐全<input type="checkbox"></label><button role="checkbox" aria-checked="mixed">多选</button>',
    );
    await page.getByLabel("资料齐全").evaluate((el) => {
      el.indeterminate = true;
    });
    const fields = await readFields(page);
    assert.deepEqual(await readFieldValues(page, fields), [
      { status: "filled", value: "否" },
      { status: "unreadable", value: null },
      { status: "unreadable", value: null },
    ]);
  } finally {
    await browser.close();
  }
});
