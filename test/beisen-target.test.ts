import test from "node:test";
import assert from "node:assert/strict";
import { jobTarget, sameJobDetail } from "../src/beisen-navigation.ts";

const origin = "https://chinalife.zhiye.com";
const full = origin + "/custom/zwxq?jobAdId=abc&jc=2&hideMenu=1";
test("restores only a same-tenant job destination from a saved login link", () => {
  assert.equal(jobTarget(full), full);
  for (const target of [
    full,
    full.slice(origin.length),
    full.slice(origin.length + 1),
  ]) {
    assert.equal(
      jobTarget(origin + "/login?goto=" + encodeURIComponent(target)),
      full,
    );
  }
  for (const target of [
    "//other.zhiye.com/form",
    "https://evil.test/",
    "/login",
    "/",
    "/jobs",
    "/job/list",
    "/custom/zwxq",
  ]) {
    assert.equal(
      jobTarget(origin + "/login?goto=" + encodeURIComponent(target)),
      null,
    );
  }
  assert.equal(jobTarget(origin + "/login"), null);
  assert.equal(
    jobTarget(
      origin +
        "/Portal/Account/Login?returnUrl=" +
        encodeURIComponent(origin + "/zpdetail/151242751"),
    ),
    origin + "/zpdetail/151242751",
  );
});
test("matches a tenant's custom detail redirect by job ID, never a form or different job", () => {
  const job = origin + "/campus/detail?jobAdId=abc";
  assert.equal(sameJobDetail(job, full), true);
  assert.equal(sameJobDetail(job, full.replace("abc", "xyz")), false);
  assert.equal(sameJobDetail(job, full.replace("chinalife", "pensun")), false);
  assert.equal(
    sameJobDetail(job, origin + "/form?fromPage=job&jobAdId=abc"),
    false,
  );
  assert.equal(sameJobDetail(job, origin + "/job/list"), false);
  assert.equal(
    sameJobDetail(
      origin + "/zpdetail/151242751",
      origin + "/zpdetail/151242751",
    ),
    true,
  );
});

test("a detail-to-form transition follows a popup and leaves a final-submit control untouched", async () => {
  const { prepareApplication } = await import("../src/beisen-navigation.ts");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const job = origin + "/campus/detail?jobAdId=abc";
    const page = await context.newPage();
    await context.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html;charset=utf-8",
        body:
          route.request().url() === job
            ? '<a target="_blank" href="/form?jobAdId=abc">立即投递</a>'
            : "<h1>申请预览</h1><button onclick=\"location.href='/submitted'\">提交申请</button>",
      }),
    );
    await page.goto(job);
    const session = { page, target: job, afterLogin: false };
    assert.equal(await prepareApplication(session), null);
    assert.equal(session.page.url(), origin + "/form?jobAdId=abc");
  } finally {
    await browser.close();
  }
});

test("a detail that redirects to another job while rendering cannot open its application", async () => {
  const { prepareApplication } = await import("../src/beisen-navigation.ts");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const job = origin + "/campus/detail?jobAdId=abc";
    await page.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html;charset=utf-8",
        body: `<a href="/form?jobAdId=other" hidden>立即投递</a><script>
      setTimeout(()=>{history.replaceState({}, "", "/campus/detail?jobAdId=other"); document.querySelector("a").hidden=false;}, 450);
      </script>`,
      }),
    );
    await page.goto(job);
    assert.match(
      await prepareApplication({ page, target: job, afterLogin: false }),
      /岗位/,
    );
    assert.equal(new URL(page.url()).pathname, "/campus/detail");
  } finally {
    await browser.close();
  }
});

test("a redirected entry cannot send a different job's form to the fill driver", async () => {
  const { prepareApplication } = await import("../src/beisen-navigation.ts");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const job = origin + "/campus/detail?jobAdId=abc";
    await page.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html;charset=utf-8",
        body:
          route.request().url() === job
            ? '<a href="/form?jobAdId=another">立即投递</a>'
            : "<label>姓名<input></label>",
      }),
    );
    await page.goto(job);
    assert.match(
      await prepareApplication({ page, target: job, afterLogin: false }),
      /岗位/,
    );
  } finally {
    await browser.close();
  }
});
