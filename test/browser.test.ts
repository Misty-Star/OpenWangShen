import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { Store } from "../src/store.ts";
import { drive } from "../src/browser.ts";
test("Phoenix project rows expand once, using the applicable CSV records", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    for (const [platform, index, name] of [
      ["通用材料", "1", "甲项目"],
      ["通用材料", "2", "乙项目"],
      ["Mokahr", "1", "甲项目"],
    ]) {
      store.db
        .prepare("insert into facts values(?,?,?,?)")
        .run(
          "项目经验",
          JSON.stringify([platform, "材料", "项目经验", index]),
          "项目名称",
          name,
        );
    }
    await page.setContent(`<div class="form-root"><section><h2>项目经历</h2>
      <div class="ux-standard-form"><div class="form-item"><div class="form-item__title">
      <span class="form-item__required">*</span><label class="form-item__text">项目名称</label></div>
      <input></div><div class="form-item"><div class="form-item__title"><label class="form-item__text">说明</label></div><textarea></textarea></div></div>
      <span onclick="setTimeout(()=>this.before(document.querySelector('.ux-standard-form').cloneNode(true)),100)">添加项目经历</span>
      </section></div>`);
    for (let pass = 0; pass < 2; pass++) {
      const result = await drive(page, store, "task");
      assert.deepEqual(
        await page
          .locator("input")
          .evaluateAll((inputs) => inputs.map((i) => i.value)),
        ["甲项目", "乙项目"],
      );
      assert.deepEqual(
        result.gaps.map((g) => [g.label, g.index, g.required]),
        [
          ["说明", 0, false],
          ["说明", 1, false],
        ],
      );
    }
  } finally {
    store.db.close();
    await browser.close();
  }
});
test("fill two education records, preserve edits, resolve gap and stop at preview", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const s = new Store(":memory:");
    for (const [id, school] of [
      ["1", "甲校"],
      ["2", "乙校"],
    ])
      s.db
        .prepare("insert into facts values(?,?,?,?)")
        .run("教育经历", id, "学校", school);
    await page.setContent(
      `<fieldset><legend>教育经历</legend><label>学校<input></label></fieldset><button type=button onclick="this.before(document.querySelector('fieldset').cloneNode(true));this.previousSibling.querySelector('input').value=''">添加教育经历</button><label>备注<input></label><button onclick="document.body.innerHTML='<h1>申请预览</h1><button onclick=window.submitted=true>提交申请</button><output>'+Array.from(document.querySelectorAll('input'),e=>e.value).join('/')+'</output>'">预览</button>`,
    );
    let r = await drive(page, s, "t");
    assert.equal(r.state, "needs_input");
    assert.deepEqual(
      await page.getByLabel("学校").evaluateAll((es) => es.map((e) => e.value)),
      ["甲校", "乙校"],
    );
    s.db
      .prepare("insert into answers values(?,?,?)")
      .run("t", r.gaps[0].id, JSON.stringify({ value: "补充" }));
    await page.getByLabel("学校").first().fill("人工修改");
    r = await drive(page, s, "t");
    assert.equal(r.state, "ready_for_review");
    assert.equal(
      await page.locator("output").innerText(),
      "人工修改/乙校/补充",
    );
    assert.equal(await page.evaluate(() => window.submitted), undefined);
  } finally {
    await browser.close();
  }
});
