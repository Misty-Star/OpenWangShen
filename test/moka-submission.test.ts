import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { Store } from "../src/store.ts";
import { readFields } from "../src/browser.ts";
import { monitorSubmission } from "../src/submission-monitor.ts";
import {
  captureLiveSubmissionReview,
  captureSubmissionPreview,
  submissionReview,
} from "../src/submission-review.ts";
import { reconcileHistory } from "../src/application-history.ts";

const id = "eb870649-ee9c-4d9d-a83b-0dd44ddc1dcc";
const root = "https://app.mokahr.com/campus_apply/example/65934";
const form = root + "#/job/" + id + "/apply?pure=1";
const resultPath = "#/job/" + id + "/campus_apply/thanks";
const resume =
  '<section class="apply-form-preview">' +
  "<div><div>教育背景</div><div><div>" +
  "<div><div>示例大学</div><div>2023-09 - 2027-06</div></div>" +
  "<div><div>学历</div><div>本科</div></div>" +
  "</div></div></div>" +
  '<button class="btn-cancel">返回修改</button>' +
  '<button class="btn-ok">确认提交</button></section>';
const result =
  '<div class="apply-thanks-test"><div class="title-test">成功</div>' +
  '<div class="text-test">已成功提交申请，请静待佳音！</div></div>';

test("Moka review reads the visible editor and then the official preview for the same posting", async () => {
  const browser = await chromium.launch();
  const s = new Store(":memory:");
  try {
    const page = await browser.newPage();
    s.applications.createTask("t", root + "#/job/" + id, undefined);
    s.profile.apply({
      requestId: "edu",
      records: [
        {
          kind: "education",
          fields: {
            school: { value: "示例大学", confirmation: "本人确认 示例大学" },
            end_date: {
              value: "2027-06-30",
              confirmation: "本人确认 2027-06-30",
            },
          },
        },
      ],
    });
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          '<div class="apply-blocks-fixture"><div data-nav-id="block-basicInfo">' +
          '<div class="blockTitle-fixture"><span class="text-fixture">个人信息</span></div>' +
          '<div class="apply-fields-fixture"><div class="apply-field-fixture">' +
          '<div class="title-fixture">毕业时间</div><div class="ctrl-fixture"><input value="2027-06"></div>' +
          "</div></div></div></div>" +
          "<button>预览并提交</button>",
      }),
    );
    await page.goto(form + "&sourceToken=private");
    assert.equal(await captureSubmissionPreview(page, s, "t"), null);
    const live = await captureLiveSubmissionReview(page, s, "t", readFields);
    assert.equal(live?.previewSource, "website_form");
    assert.equal(live?.previewUrl, root + "#/job/" + id + "/apply");
    assert.equal(submissionReview(s, "t").previewSource, null);
    const history = await reconcileHistory(s, "t", page.context());
    assert.equal(history.state, "unconfirmed");
    assert.match(history.reason ?? "", /Moka/);

    await page.locator("body").evaluate((el, html) => {
      el.innerHTML = html;
    }, resume);
    const preview = await captureSubmissionPreview(page, s, "t");
    assert.equal(preview?.previewSource, "website");
    const graduation = preview?.fields.find(
      (f) => f.key === "graduation_date" && f.recordName === "示例大学",
    );
    assert.equal(graduation?.preview[0].value, "2027-06");
    assert.ok(graduation?.issues.includes("date_precision_preview"));
    assert.ok(!graduation?.issues.includes("profile_preview_mismatch"));
    assert.deepEqual(submissionReview(s, "t"), preview);
    await page.goto(form.replace("example", "other"));
    assert.equal(
      await captureLiveSubmissionReview(page, s, "t", readFields),
      null,
    );
    assert.throws(
      () =>
        submissionReview(s, "t", {
          url: page.url(),
          sections: [],
        }),
      /不匹配/,
    );
  } finally {
    s.db.close();
    await browser.close();
  }
});

test("Moka receipt belongs to the observed final click and matching result route", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: "<button>预览并提交</button><main></main>",
      }),
    );
    const applied: string[] = [];
    const quota: string[] = [];
    const monitor = await monitorSubmission(
      page,
      form,
      (e) => applied.push(e.kind),
      (e) => quota.push(e.summary),
    );
    const render = (html: string) =>
      page.locator("main").evaluate((el, value) => {
        el.innerHTML = value;
      }, html);
    const success = () => render(result);
    const final = () => page.locator(".apply-form-preview .btn-ok").click();
    await page.goto(form);
    await page.getByRole("button", { name: "预览并提交" }).click();
    await page.evaluate((hash) => {
      location.hash = hash;
    }, resultPath);
    await success();
    assert.deepEqual(applied, []);
    await page.goto(form);
    await render(resume);
    await final();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div role="status">申请成功</div><div role="alert">最多投递三个岗位</div>',
      );
    });
    assert.deepEqual(applied, []);
    assert.deepEqual(quota, []);

    await page.evaluate(
      (hash) => {
        location.hash = hash;
      },
      resultPath.replace("eb870649", "eb870640"),
    );
    await success();
    assert.deepEqual(applied, []);
    await page.goto(form);
    await render(resume);
    await final();
    await render(
      '<div class="sd-Modal-modal-sample"><button>获取验证码</button>' +
        "<button>验证并提交</button></div>",
    );
    await page.getByRole("button", { name: "获取验证码" }).click();
    await page.getByRole("button", { name: "验证并提交" }).click();
    await page.evaluate((hash) => {
      location.hash = hash;
    }, resultPath);
    await success();
    await page.waitForFunction(
      () => document.querySelector(".apply-thanks-test") !== null,
    );
    assert.deepEqual(applied, ["site_receipt"]);
    await monitor.stop();
  } finally {
    await browser.close();
  }
});

test("Moka records a new limit dialog only after the final confirmation", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: "<main>" + resume + "</main>",
      }),
    );
    const quotas: string[] = [];
    const monitor = await monitorSubmission(
      page,
      form,
      () => {
        assert.fail("limit cannot certify submission");
      },
      (e) => quotas.push(e.summary),
    );
    await page.goto(form);
    const dialog = () =>
      page.locator("main").evaluate((el) => {
        el.insertAdjacentHTML(
          "beforeend",
          '<div class="sd-Modal-modal-sample"><h2>已达到投递限制</h2><p>本次申请未提交</p></div>',
        );
      });
    await dialog();
    assert.deepEqual(quotas, []);
    await page.locator(".sd-Modal-modal-sample").evaluate((el) => el.remove());
    await page.locator(".btn-ok").click();
    await dialog();
    await page.waitForFunction(
      () => document.querySelector(".sd-Modal-modal-sample") !== null,
    );
    assert.deepEqual(quotas, ["已达到投递限制"]);
    await monitor.stop();
  } finally {
    await browser.close();
  }
});
