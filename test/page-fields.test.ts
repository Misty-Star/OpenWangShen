import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { drive } from "../src/browser.ts";
import {
  getFieldEditResults,
  getFieldSnapshot,
  getTaskFactSnapshots,
  queueFieldEdits,
} from "../src/page-fields.ts";
import { Store } from "../src/store.ts";

test("page snapshots retain form sections and explicit edits verify formatted readback", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  const task = "test";
  const markup = `
    <fieldset><legend>个人信息</legend>
      <label>期望税前年薪<input value="16" onblur="this.outerHTML=this.outerHTML.replace('value=&quot;16&quot;', 'value=&quot;'+Number(this.value).toFixed(2)+'&quot;')"></label>
      <label>备注<input required></label>
    </fieldset>
    <fieldset><legend>求职意向</legend>
      <label>招聘来源<input value="校招" readonly></label>
    </fieldset>`;
  try {
    const page = await browser.newPage();
    await page.setContent(markup);
    await drive(page, store, task);
    const snapshot = getFieldSnapshot(store, task)!;
    const [person, hiring] = snapshot.sections;
    const [salary, notes] = person.rows[0].fields;
    assert.equal(salary.value, "16");
    assert.equal(salary.access, "editable");
    assert.equal(notes.status, "gap");
    assert.equal(hiring.rows[0].fields[0].access, "locked");
    await drive(page, store, task);
    assert.equal(getFieldSnapshot(store, task)?.revision, snapshot.revision);
    assert.throws(() =>
      queueFieldEdits(store, task, "obsolete", [
        { id: salary.id, expectedOldValue: "16", newValue: "13" },
      ]),
    );
    queueFieldEdits(store, task, snapshot.revision, [
      { id: salary.id, expectedOldValue: "16", newValue: "13" },
    ]);
    // Closing/reopening the form gives its controls new DOM tokens.
    await page.close();
    const reopened = await browser.newPage();
    await reopened.setContent(markup);
    await drive(reopened, store, task);
    assert.equal(
      await reopened.getByLabel("期望税前年薪").inputValue(),
      "13.00",
    );
    assert.equal(getFieldEditResults(store, task)[0].status, "applied");
    const next = getFieldSnapshot(store, task)!;
    assert.notEqual(snapshot.revision, next.revision);
    assert.equal(next.sections[0].rows[0].fields[0].value, "13.00");

    queueFieldEdits(store, task, next.revision, [
      { id: salary.id, expectedOldValue: "13.00", newValue: "12" },
    ]);
    await reopened
      .getByLabel("期望税前年薪")
      .evaluate((input: HTMLInputElement) => {
        input.value = "15";
      });
    await drive(reopened, store, task);
    assert.equal(await reopened.getByLabel("期望税前年薪").inputValue(), "15");
    assert.equal(getFieldEditResults(store, task)[1].reason, "value_changed");
    assert.equal(getFieldEditResults(store, task)[1].value, "15");
    const answer = store.db
      .prepare("select payload from answers where task=? and field=?")
      .get(task, salary.id);
    assert.equal(JSON.parse(String(answer?.payload)).value, "13.00");
    await reopened.getByLabel("期望税前年薪").fill("");
    await drive(reopened, store, task);
    assert.equal(
      await reopened.getByLabel("期望税前年薪").inputValue(),
      "13.00",
    );
    await drive(reopened, store, task);
    assert.equal(getFieldEditResults(store, task).length, 2);

    await reopened.setContent(
      '<label>Password<input type="password" value="secret"></label>',
    );
    assert.equal((await drive(reopened, store, task)).state, "login_required");
    assert.doesNotMatch(
      JSON.stringify(getFieldSnapshot(store, task)),
      /secret|Password/,
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("queued edit follows its bound family record after existing DOM rows reorder", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    const rows = ["刘甲", "刘乙"].map((name) => {
      const record = store.profile.create("family");
      store.profile.write(record, "name", JSON.stringify(name), undefined);
      return `<fieldset><legend>家庭成员</legend>
        <label>成员姓名<input value="${name}"></label>
        <label>备注<input value="旧值"></label>
      </fieldset>`;
    });
    await page.setContent(rows.join(""));
    await drive(page, store, "family");
    const snapshot = getFieldSnapshot(store, "family")!;
    const field = snapshot.sections[0].rows[0].fields.find(
      (item) => item.label === "备注",
    )!;
    queueFieldEdits(store, "family", snapshot.revision, [
      { id: field.id, expectedOldValue: "旧值", newValue: "新值" },
    ]);
    await page
      .locator("fieldset")
      .first()
      .evaluate((row) => row.parentElement!.append(row));
    await drive(page, store, "family");
    assert.equal(await page.getByLabel("备注").first().inputValue(), "旧值");
    assert.equal(await page.getByLabel("备注").last().inputValue(), "新值");
    assert.equal(getFieldEditResults(store, "family")[0].status, "applied");
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("advancing archives each populated step for fact review", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <h1>第一步</h1><label>姓名<input value="张青"></label>
      <button onclick="document.body.innerHTML='<h1>第二步</h1><label>城市<input value=北京></label>'">下一步</button>
    `);
    await drive(page, store, "multi-step");
    const latest = getFieldSnapshot(store, "multi-step")!;
    assert.equal(latest.sections[0].rows[0].fields[0].value, "北京");
    assert.deepEqual(
      getTaskFactSnapshots(store, "multi-step").map(
        (step) => step.sections[0].rows[0].fields[0].value,
      ),
      ["张青", "北京"],
    );
  } finally {
    store.db.close();
    await browser.close();
  }
});
