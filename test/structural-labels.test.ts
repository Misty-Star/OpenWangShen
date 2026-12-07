import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { readFields } from "../src/browser.ts";

test("structured labels stay paired with their control on rescans", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<main>
      <label for="name"><span>姓名</span></label><input id="name">
      <label>紧急联系人<span>姓名</span><input></label>
      <label><span>学历</span><select><option>本科</option></select></label>
      <table><tr><th scope="row"><span>邮箱</span></th>
        <td><div><input placeholder="请输入"></div></td></tr></table>
      <dl><dt>电话</dt><dd><input></dd><dt>备注</dt><dd><textarea></textarea></dd></dl>
    </main>`);
    const names = async () => (await readFields(page)).map((f) => f.name);
    assert.deepEqual(await names(), [
      "姓名",
      "紧急联系人姓名",
      "学历",
      "邮箱",
      "电话",
      "备注",
    ]);

    await page.locator("th").evaluate((th) => {
      th.textContent = "备用邮箱";
    });
    await page
      .locator("dd")
      .first()
      .evaluate((dd) => dd.append(document.createElement("input")));
    assert.deepEqual(await names(), [
      "姓名",
      "紧急联系人姓名",
      "学历",
      "备用邮箱",
      "",
      "",
      "备注",
    ]);
  } finally {
    await browser.close();
  }
});

test("ambiguous rows and terms supply no inferred field label", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const cases: Array<[string, string[]]> = [
      ["<tr><th>姓名</th><td><input><input></td></tr>", ["", ""]],
      ["<tr><th>姓名</th><td><input></td><td><input></td></tr>", ["", ""]],
      [
        '<tr><th rowspan="2">姓名</th><td><input></td></tr><tr><td><input></td></tr>',
        ["", ""],
      ],
      ['<tr><th scope="col">电话</th><td><input></td></tr>', [""]],
      ['<tr><th>电话</th><td headers="other"><input></td></tr>', [""]],
      [
        '<tr><th><label for="elsewhere">电话</label></th><td><input></td></tr>',
        [""],
      ],
      [
        '<tr><th>电话</th><td><input aria-label="紧急联系人电话"></td></tr>',
        ["紧急联系人电话"],
      ],
      [
        '<tr><th>电话</th><td><input placeholder="紧急联系人电话"></td></tr>',
        ["紧急联系人电话"],
      ],
      [
        "<tr><th>联系人</th><th>邮箱</th></tr><tr><th>父亲</th><td><input></td></tr>",
        [""],
      ],
      [
        '<tr><th>邮箱</th><td><input name="紧急联系人邮箱"></td></tr>',
        ["紧急联系人邮箱"],
      ],
      [
        '<tr><th>邮箱</th><td><input aria-labelledby="pending"></td></tr>',
        [""],
      ],
      ["<dt>姓名</dt><dt>电话</dt><dd><input></dd>", [""]],
      ["<dt>姓名</dt><dd><input></dd><dd><input></dd>", ["", ""]],
      ["<dt>姓名</dt><dd><input><textarea></textarea></dd>", ["", ""]],
    ];
    await page.setContent(
      "<table><caption>紧急联系人</caption><tr><th>姓名</th><td><input></td></tr></table>",
    );
    const [contact] = await readFields(page);
    assert.ok(!contact.name || contact.section === "紧急联系人");
    for (const [markup, expected] of cases) {
      const container = markup.startsWith("<tr>") ? "table" : "dl";
      await page.setContent(
        `<main><${container}>${markup}</${container}></main>`,
      );
      assert.deepEqual(
        (await readFields(page)).map((f) => f.name),
        expected,
        markup,
      );
    }
  } finally {
    await browser.close();
  }
});

test("resume removes inferred labels when a reused DOM node changes purpose", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<main><div><span>姓名</span><input></div><div class="ant-form-item"><label>邮箱</label><div class="ant-select"></div></div></main>',
    );
    assert.deepEqual(
      (await readFields(page)).map((f) => f.name),
      ["姓名", "邮箱"],
    );
    await page.locator("main").evaluate((el) => {
      el.querySelector("span").remove();
      el.querySelector("label").textContent = "备用邮箱";
    });
    assert.deepEqual(
      (await readFields(page)).map((f) => f.name),
      ["", "备用邮箱"],
    );
  } finally {
    await browser.close();
  }
});
