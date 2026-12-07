import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import { Store, hash } from "../src/store.ts";

const confirmed = (value: string) => ({ value, confirmation: value });

test("native inputs report matching, precision, choice and write failures separately", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    store.profile.apply({
      requestId: "work",
      records: [
        {
          kind: "employment",
          fields: {
            organization: confirmed("甲公司"),
            start_date: confirmed("2025-07"),
            role: confirmed("开发"),
            description: confirmed("设计软件"),
          },
        },
      ],
    });
    const page = await browser.newPage();
    await page.setContent(`<fieldset><legend>工作经历</legend>
      <label>公司名称<input value="甲公司"></label>
      <label>任职起始年月<input type="date"></label>
      <label>工作结束时间<input type="month"></label>
      <label>职务<select><option selected>请选择</option><option>设计</option></select></label>
      <label>工作职责<input onblur="this.value=''"></label>
      <label>本站问题一<input></label></fieldset>`);
    const { gaps } = await drive(page, store, "task");
    assert.deepEqual(
      gaps.map((g) => [g.label, g.fieldKey, g.reasonCode]),
      [
        ["任职起始年月", "start_date", "date_precision"],
        ["工作结束时间", "end_date", "value_missing"],
        ["职务", "role", "option_incompatible"],
        ["工作职责", "description", "control_rejected"],
        ["本站问题一", undefined, "field_unrecognized"],
      ],
    );
    assert.equal(await page.getByLabel("任职起始年月").inputValue(), "");
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("Phoenix uses each employer's own dates and honors answers keyed by the original picker ID", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage({ offline: true });
    const { ids } = store.profile.apply({
      requestId: "two-jobs",
      records: [
        ["甲公司", "2026-01", "2026-05"],
        ["乙公司", "2026-06", "2026-09"],
      ].map(([organization, start, end]) => ({
        kind: "employment",
        fields: {
          organization: confirmed(organization),
          start_date: confirmed(start),
          end_date: confirmed(end),
        },
      })),
    });
    const item = (label: string, control: string) =>
      '<div class="form-item"><span class="form-item__required">*</span><label class="form-item__text">' +
      label +
      "</label>" +
      control +
      "</div>";
    const picker =
      '<div class="phoenix-select" onclick="window.activeField=this;panel.hidden=false"><input class="phoenix-select__input"><span class="phoenix-select__calcEle"></span></div>';
    await page.setContent(
      '<div class="form-root"><section><h2>工作经历</h2>' +
        ["乙公司", "甲公司"]
          .map(
            (name) =>
              '<div class="ux-standard-form">' +
              item("公司名称", '<input value="' + name + '">') +
              item("任职起始时间", picker) +
              item("工作结束时间", picker) +
              "</div>",
          )
          .join("") +
        '</section></div><div id="panel" class="phoenix-calendar" hidden><b>2026年</b>' +
        Array.from({ length: 12 }, (_, i) => {
          const month = String(i + 1).padStart(2, "0");
          return `<button data-month="${month}" onclick="activeField.querySelector('span').textContent='2026-${month}';panel.hidden=true">${i + 1}月</button>`;
        }).join("") +
        "</div>",
    );
    // This task predates semantic dispatch: its first row had a plain picker.
    const prior = hash(
      JSON.stringify([
        "about:blank",
        "工作经历",
        0,
        "任职起始时间",
        "picker",
        "",
      ]),
    ).slice(0, 24);
    const id = hash(JSON.stringify([prior, ids[1]])).slice(0, 24);
    store.db
      .prepare("insert into answers values(?,?,?)")
      .run("existing", id, JSON.stringify({ value: "2026-07" }));
    const result = await drive(page, store, "existing");
    assert.deepEqual(result.requiredFields, { total: 6, remaining: 0 });
    assert.equal(result.state, "needs_review");
    const changed = result.review.fields.find(
      (field) => field.key === "start_date" && field.record === ids[1],
    );
    assert.deepEqual(
      changed.profile.map((v) => v.value),
      ["2026-06"],
    );
    assert.deepEqual(
      changed.draft.map((v) => v.value),
      ["2026-07"],
    );
    assert.ok(changed.issues.includes("profile_draft_mismatch"));
    assert.deepEqual(
      await page.locator(".phoenix-select__calcEle").allTextContents(),
      ["2026-07", "2026-09", "2026-01", "2026-05"],
    );
  } finally {
    await browser.close();
    store.db.close();
  }
});
