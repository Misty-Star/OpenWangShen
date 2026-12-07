import {
  getFieldSnapshot,
  queueFieldEdits,
  getFieldEditResults,
} from "../src/page-fields.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import {
  queueAddRows,
  recordCandidates,
  reconcileRecords,
  saveBinding,
  skipRows,
} from "../src/repeatable-records.ts";
import { Store } from "../src/store.ts";

function familyStore() {
  const store = new Store(":memory:");
  store.import(
    [
      "平台,来源,模块,条目序号,字段,内容",
      "通用材料,基础材料,家庭成员,1,姓名,家人甲",
      "通用材料,基础材料,家庭成员,1,关系,母亲",
      "通用材料,基础材料,家庭成员,2,姓名,家人乙",
      "通用材料,基础材料,家庭成员,2,关系,父亲",
      "北森,平台补充,家庭情况,,与本人关系,父亲",
      "北森,平台补充,家庭情况,,职务,职员",
      "Mokahr,平台补充,家庭情况,1,姓名,其他人",
    ].join("\n"),
    "test",
  );
  return store;
}

test("Beisen family supplement belongs to the numbered father and other platform data stays out", () => {
  const store = familyStore();
  try {
    const ids = recordCandidates(store, "家庭情况", true);
    assert.equal(ids.length, 2);
    assert.deepEqual(
      store.matchField("https://example.test", "家庭情况", ids[1], "职务", true)
        .values,
      [{ value: "职员" }],
    );
    assert.deepEqual(
      store.matchField("https://example.test", "家庭情况", ids[1], "职务")
        .values,
      [],
    );
  } finally {
    store.db.close();
  }
});

test("repeatable additions bind a locked existing row first, create one requested row and tolerate retries", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = familyStore();
  try {
    const page = await browser.newPage();
    await page.route("https://example.test/**", async (route) =>
      route.fulfill({
        body: `
      <main>
        <label>期望税前年薪<input value="16"></label>
        <fieldset><legend>家庭情况</legend>
          <label>称谓<input readonly value="爸爸"></label>
          <label>姓名<input></label>
        </fieldset>
        <fieldset><legend>家庭情况</legend>
          <button type=button onclick="this.closest('fieldset').insertAdjacentHTML('beforebegin', '<fieldset><legend>家庭情况</legend><label>称谓<input></label><label>姓名<input></label></fieldset>')">添加</button>
        </fieldset>
      </main>`,
        contentType: "text/html; charset=utf-8",
      }),
    );
    await page.goto("https://example.test/");
    const first = await drive(page, store, "task");
    assert.equal(first.state, "needs_input");
    assert.equal(first.gaps.length, 0, JSON.stringify(first));
    const [diff] = first.recordDifferences!;
    assert.equal(diff.rows[0].status, "matched");
    const [{ recordId }] = diff.candidates.filter(
      (candidate) => candidate.status === "missing",
    );
    const requests = [{ section: "家庭情况", recordId }];
    const snapshot = getFieldSnapshot(store, "task")!;
    const salary = snapshot.sections
      .flatMap(({ rows }) => rows.flatMap(({ fields }) => fields))
      .find(({ label }) => label === "期望税前年薪")!;
    queueFieldEdits(store, "task", snapshot.revision, [
      { id: salary.id, expectedOldValue: "16", newValue: "13" },
    ]);
    queueAddRows(store, "task", requests, first.recordDifferences);
    const second = await drive(page, store, "task");
    assert.deepEqual(
      await page
        .locator("input")
        .evaluateAll((entries: HTMLInputElement[]) =>
          entries.map((entry) => entry.value),
        ),
      ["13", "爸爸", "家人乙", "母亲", "家人甲"],
    );
    assert.equal(getFieldEditResults(store, "task")[0].status, "applied");
    queueAddRows(store, "task", requests, second.recordDifferences);
    await drive(page, store, "task");
    assert.equal(await page.locator("input").count(), 5);
  } finally {
    await browser.close();
    store.db.close();
  }
});

test("a blank binding follows its original control when rows reorder", () => {
  const store = familyStore();
  try {
    const url = "https://example.test/";
    const section = "家庭成员";
    const ids = recordCandidates(store, section, false);
    reconcileRecords(store, "task", url, section, ids, [], true);
    saveBinding(store, "task", url, section, ids[0], ["original"]);
    const diff = reconcileRecords(
      store,
      "task",
      url,
      section,
      ids,
      [
        { token: "inserted", index: 0, name: "姓名", value: null },
        { token: "original", index: 1, name: "姓名", value: null },
        { token: "other", index: 2, name: "姓名", value: null },
      ],
      true,
    );
    assert.deepEqual(
      diff.rows.map(({ index, recordId }) => [index, recordId]),
      [
        [0, undefined],
        [1, ids[0]],
        [2, undefined],
      ],
    );
  } finally {
    store.db.close();
  }
});

test("overlapping campus records remain uncertain and list their canonical facts", () => {
  const store = new Store(":memory:");
  try {
    const section = "学生会/社团活动";
    store.import(
      [
        "平台,来源,模块,条目序号,字段,内容",
        "通用材料,基础材料,学生会/社团活动,1,组织/团体名称,棋社",
        "通用材料,基础材料,学生会/社团活动,1,担任职务,社长",
        "北森,补充,在校经历,1,组织/团队名称,棋社",
        "北森,补充,在校经历,1,职务,社长",
        "北森,补充,在校经历,1,开始时间,2020-01",
      ].join("\n"),
      "test",
    );
    const ids = recordCandidates(store, section, true);
    const diff = reconcileRecords(
      store,
      "task",
      "https://example.test",
      section,
      ids,
      [],
      true,
      true,
    );
    assert.deepEqual(
      diff.candidates.map((candidate) => candidate.status),
      ["uncertain", "uncertain"],
    );
    assert.deepEqual(diff.candidates[0].conflictingRecordIds, [ids[1]]);
    assert.deepEqual(diff.candidates[1].fields, [
      { fieldKey: "organization", values: ["棋社"] },
      { fieldKey: "role", values: ["社长"] },
      { fieldKey: "start_date", values: ["2020-01"] },
    ]);
  } finally {
    store.db.close();
  }
});

test("skipping optional records lets a generic application advance", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = familyStore();
  try {
    const page = await browser.newPage();
    await page.setContent(`<fieldset><legend>家庭成员</legend>
      <label>关系<input readonly value="父亲"></label>
      <label>姓名<input value="家人乙"></label>
      </fieldset>
      <button onclick="document.body.innerHTML='<h1>申请预览</h1><p>家人乙</p>'">下一步</button>`);
    const first = await drive(page, store, "task");
    assert.equal(first.state, "needs_input");
    const [diff] = first.recordDifferences!;
    assert.equal(diff.canAdd, false);
    const [{ recordId }] = diff.candidates.filter(
      ({ status }) => status === "missing",
    );
    skipRows(
      store,
      "task",
      [{ section: diff.section, recordId }],
      first.recordDifferences,
    );
    const second = await drive(page, store, "task");
    assert.equal(second.state, "ready_for_review");
  } finally {
    await browser.close();
    store.db.close();
  }
});
