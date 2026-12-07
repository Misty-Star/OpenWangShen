import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { annotateBeisen, operateBeisen } from "../src/beisen.ts";

test("Phoenix matches a qualification to a single equivalent certificate and retains candidate labels after searching", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    async function choose(
      value: string,
      choices: string[],
      label = "英语等级",
      fieldKey?: string,
    ) {
      await page.setContent(`<div class="form-item"><label class="form-item__text">${label}</label>
        <div class="phoenix-select" onclick="panel.hidden=!panel.hidden">
          <span class="phoenix-select__value"></span>
        </div></div><div id="panel" hidden class="phoenix-selectList">
        <input placeholder="搜索" oninput="for(const item of this.parentNode.querySelectorAll('button'))item.hidden=!item.textContent.includes(this.value)">
        ${choices.map((choice) => `<button class="phoenix-selectList__listItem" onclick="document.querySelector('.phoenix-select__value').textContent=this.textContent;panel.hidden=true">${choice}</button>`).join("")}</div>`);
      await page.evaluate(annotateBeisen);
      return operateBeisen(
        page,
        page.locator("[data-fj-beisen]"),
        value,
        "text",
        fieldKey,
      );
    }
    const choices = ["大学英语四级", "大学英语六级（CET-6）", "英语专业四级"];
    assert.equal((await choose("CET-6", choices)).current, choices[1]);
    assert.equal((await choose("TEM4", choices)).current, choices[2]);
    const ambiguous = await choose("英语四级", ["CET-4", "大学英语四级"]);
    assert.equal(ambiguous.current, "");
    assert.match(ambiguous.reason ?? "", /不唯一/);
    const tiers = [
      "大学英语六级600分以上",
      "未通过大学英语六级",
      "专业英语四级",
    ];
    const gap = await choose("CET-6", tiers);
    assert.equal(gap.current, "");
    assert.deepEqual(gap.options, tiers);
    assert.equal(
      (await choose("8", ["4个offer", "5个以上offer"], "已获得offer数"))
        .current,
      "5个以上offer",
    );
    assert.equal(
      (await choose("8", ["4个offer", "5个offer"], "已获得offer数")).current,
      "",
    );
    assert.equal(
      (
        await choose(
          "全日制统分统招",
          ["全国普通高等院校全日制", "全国普通高等院校非全日制"],
          "受教育类型",
          "学习形式",
        )
      ).current,
      "全国普通高等院校全日制",
    );
  } finally {
    await browser.close();
  }
});
