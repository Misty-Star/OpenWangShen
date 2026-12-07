import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import {
  isMokaUrl,
  mokaKey,
  parseMokaJob,
  prepareMokaApplication,
  recruitingRuleScope,
} from "../src/moka-navigation.ts";
import { Applications } from "../src/applications.ts";
import { Store } from "../src/store.ts";
import { zhiwukongMokaJobs } from "../src/zhiwukong-jobs.ts";

const origin = "https://app.mokahr.com";
const jobId = "22d24d5f-c86e-4154-af16-dfa2ffd8034c";
const detail = origin + "/campus-recruitment/sohu/5682#/job/" + jobId;
const apply =
  origin + "/campus_apply/sohu/5682#/job/" + jobId + "/apply?pure=1";
const mobile =
  origin + "/m/campus_apply/sohu/5682#/job/" + jobId + "/select?pure=1";

test("Moka job identity survives route, device and tracking changes", () => {
  assert.equal(parseMokaJob(detail)?.route, "detail");
  assert.equal(parseMokaJob(apply)?.route, "apply");
  assert.equal(parseMokaJob(mobile)?.mobile, true);
  assert.ok(mokaKey(detail));
  assert.equal(mokaKey(detail), mokaKey(apply));
  assert.equal(mokaKey(detail), mokaKey(mobile));
  assert.notEqual(
    mokaKey(detail),
    mokaKey(detail.replace("/sohu/", "/other/")),
  );
  assert.equal(mokaKey(detail + "/unrelated"), null);
  assert.equal(
    isMokaUrl(detail.replace("app.mokahr.com", "app.mokahr.com.invalid")),
    false,
  );
  assert.equal(
    isMokaUrl(detail.replace("app.mokahr.com", "name@app.mokahr.com")),
    false,
  );
});

test("applied Moka postings can be excluded through any recognized route", () => {
  const store = new Store(":memory:");
  try {
    const ledger = store.applications;
    ledger.createTask("mokahr", detail);
    ledger.confirm("mokahr", "manual");
    assert.equal(ledger.existing(apply), "mokahr");
    const results = ledger.decorateJobs(
      [{ jobId: "different-upstream-id", applicationUrl: mobile }],
      true,
    );
    assert.deepEqual(results, { jobs: [], excludedAppliedCount: 1 });
    store.db
      .prepare("update task_jobs set site_key=null where task_id=?")
      .run("mokahr");
    assert.equal(new Applications(store.profile).existing(mobile), "mokahr");
  } finally {
    store.db.close();
  }
});

test("Moka jobs search filters official URLs across upstream pages", async () => {
  const results = await zhiwukongMokaJobs(
    { keyword: "研发" },
    undefined,
    2,
    async (_, init) => {
      const { pageNo } = JSON.parse(String(init?.body));
      return Response.json({
        code: 200,
        data: {
          list: [
            { jobId: "moka", jobSourceUrl: detail },
            {
              jobId: "lookalike",
              applyFormUrl: apply.replace(
                "app.mokahr.com",
                "app.mokahr.com.invalid",
              ),
            },
            ...(pageNo === 2
              ? [{ jobId: "second-page", applyFormUrl: apply }]
              : []),
          ],
          pageNo,
          pageSize: 10,
          totalCount: 100,
          isEndPage: 0,
        },
      });
    },
  );
  assert.deepEqual(
    results.jobs.map((job) => job.jobId),
    ["moka", "second-page"],
  );
  assert.equal(results.platform, "moka");
  assert.equal(results.nextPage, 3);
});

test("tracked Moka jobs accept a single valid hash with exact organization and site", () => {
  const tracked = new URL(detail);
  const hash = tracked.hash;
  tracked.searchParams.set("hash", hash);
  assert.equal(mokaKey(tracked.href), mokaKey(detail));
  tracked.hash = "";
  assert.equal(mokaKey(tracked.href), mokaKey(detail));
  tracked.hash = hash + "/apply";
  assert.equal(mokaKey(tracked.href), null);
  tracked.hash = "";
  tracked.searchParams.append("hash", hash);
  assert.equal(mokaKey(tracked.href), null);

  const withoutSite = detail.replace("/5682", "");
  assert.equal(parseMokaJob(withoutSite)?.siteId, null);
  assert.notEqual(mokaKey(withoutSite), mokaKey(detail));
  assert.notEqual(mokaKey(detail.replace("/5682", "/5678")), mokaKey(detail));
});

test("Moka enters the official apply action, pauses for login and resumes the same job", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<button id="entry">申请职位</button><main></main><script>
        document.querySelector("#entry").onclick = () => {
          document.querySelector("main").innerHTML = "<h2>请先登录</h2>";
        };
      </script>`,
      }),
    );
    await page.goto(detail);
    assert.equal(
      (await prepareMokaApplication(page, detail)).state,
      "login_required",
    );
    assert.equal(page.url(), detail);
    await page.evaluate(() => {
      document.querySelector("main")!.innerHTML =
        '<div data-nav-id="block-basicInfo">个人信息</div>';
      location.hash += "/apply";
    });
    assert.equal((await prepareMokaApplication(page, detail)).state, "form");
    assert.equal(
      (await prepareMokaApplication(page, detail.replace("/sohu/", "/other/")))
        .state,
      "blocked",
    );
  } finally {
    await browser.close();
  }
});

test("Moka site rules are reusable within one organization and isolated from other tenants", () => {
  const store = new Store(":memory:");
  try {
    const key = recruitingRuleScope(detail);
    store.db
      .prepare("insert into rules values(?,?,?,?,?,?)")
      .run(key, "申请信息", "", "可出差", "preference", "是");
    const lookup = (url: string) =>
      store.lookup(recruitingRuleScope(url), "申请信息", "", "可出差");
    assert.deepEqual(lookup(apply), [{ value: "是" }]);
    assert.deepEqual(lookup(apply.replace("/sohu/", "/other/")), []);
    assert.deepEqual(store.lookup(origin, "申请信息", "", "可出差"), []);
  } finally {
    store.db.close();
  }
});
