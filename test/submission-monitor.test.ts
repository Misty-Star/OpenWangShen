import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { Store } from "../src/store.ts";
import { chromium } from "playwright";
import { geetestInitScript } from "../src/capsolver.ts";
import {
  monitorSubmission,
  type SubmissionEvidence,
} from "../src/submission-monitor.ts";

test("manual submit must produce a new visible application receipt in its own tab", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const target = "https://jobs.example.test/form?jobId=42";
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await context.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<button>提交申请</button><h1>已投递</h1><p role="status">申请成功</p><main></main>`,
      }),
    );
    await page.goto(target);
    const unrelated = await context.newPage();
    await unrelated.goto(target);
    await unrelated.getByRole("button").click();
    await unrelated.locator("main").evaluate((el) => {
      el.innerHTML = "<h2>投递成功</h2>";
    });
    await page.getByRole("button").click();
    await page.locator("main").evaluate((el) => {
      el.innerHTML = "<h2>简历保存成功</h2><h2 hidden>投递成功</h2>";
    });
    await page.waitForTimeout(50);
    assert.deepEqual(confirmed, []);
    await page.locator("main").evaluate((el) => {
      el.innerHTML =
        '<section role="status">投递成功<br>申请编号：SAMPLE-42</section>';
    });
    await page.waitForTimeout(100);
    assert.deepEqual(
      confirmed.map((e) => [e.kind, e.applicationNumber]),
      [["site_receipt", "SAMPLE-42"]],
    );
    await monitor.stop();
  } finally {
    await browser.close();
  }
});

test("Beisen confirms only the final Save response for the submitted job", async () => {
  const endpoint = "/api/Submission/Save";
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const target = "https://example.zhiye.com/form?jobAdId=J42";
    const accepted = { Code: 200, Data: { IsSuccess: true } };
    let payload: object = accepted;
    let releaseResponse: (() => void) | undefined;
    let responseDelay = Promise.resolve();
    await page.route("**/*", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === endpoint || path === "/api/submission/save") {
        await responseDelay;
        return route.fulfill({ json: payload });
      }
      if (
        new URL(route.request().url()).pathname ===
        "/api/Submission/SaveConfirm"
      ) {
        return route.fulfill({ json: { Code: 200, Data: { IsShow: true } } });
      }
      return route.fulfill({
        contentType: "text/html",
        body: "<button>Submit application</button>",
      });
    });
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await page.goto(target);
    const save = async (id: string, path = endpoint, bodyOnly = false) =>
      page.evaluate(
        async ({ jobAdId, endpoint, bodyOnly }) => {
          const reply = await fetch(
            bodyOnly ? endpoint : endpoint + "?jobAdId=" + jobAdId,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(bodyOnly ? { jobAdId } : { saveDatas: [] }),
            },
          );
          return reply.json();
        },
        { jobAdId: id, endpoint: path, bodyOnly },
      );
    await save("J42");
    await page.getByRole("button").click();
    await page.goto("https://example.zhiye.com/form/friendly");
    assert.deepEqual(confirmed, []);
    await page.goto(target);
    await page.getByRole("button").click();
    await save("J42", "/api/Submission/SaveConfirm");
    await page.getByRole("button").click();
    await save("J42", "/api/submission/save");
    await save("J42", endpoint, true);
    for (const rejectedPayload of [
      { Code: 200, Data: { IsSuccess: false } },
      { Code: 200 },
      { code: 200, data: { isSuccess: true } },
    ]) {
      payload = rejectedPayload;
      await save("J42");
      await page.getByRole("button").click();
    }
    assert.deepEqual(confirmed, []);
    payload = { Code: 401, Data: { IsSuccess: true } };
    responseDelay = new Promise<void>((release) => {
      releaseResponse = release;
    });
    const started = page.waitForRequest(
      (request) => new URL(request.url()).pathname === endpoint,
    );
    const rejected = save("J42");
    await started;
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", "<h1>申请成功</h1>");
    });
    await page.waitForTimeout(300);
    assert.deepEqual(confirmed, []);
    releaseResponse!();
    await rejected;
    payload = accepted;
    await page.getByRole("button").click();
    await save("WRONG");
    await page.goto("https://another.zhiye.com/form?jobAdId=J42");
    await page.getByRole("button").click();
    await save("J42");
    await page.goto(target);
    assert.deepEqual(confirmed, []);
    await page.getByRole("button").press("Enter");
    await save("J42", "/api/Submission/SaveConfirm");
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        "beforeend",
        '<button>继续投递</button><div class="geetest_panel"><button>验证</button></div>',
      ),
    );
    await page.getByRole("button", { name: "继续投递" }).click();
    await page.getByRole("button", { name: "验证" }).click();
    assert.deepEqual(confirmed, []);
    await save("J42");
    await save("J42");
    await monitor.stop();
    assert.deepEqual(
      confirmed.map((e) => e.kind),
      ["beisen_api"],
    );
  } finally {
    await browser.close();
  }
});

test("open result popup inherits only the active submit action", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const target = "https://ats.example.test/apply";
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await page.context().route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          route.request().url() === target
            ? "<button onclick=\"window.open('/receipt')\">提交申请</button>"
            : "<h1>申请成功</h1>",
      }),
    );
    await page.goto(target);
    const opened = page.waitForEvent("popup");
    await page.getByRole("button").click();
    const receipt = await opened;
    await receipt.waitForLoadState();
    await receipt.waitForTimeout(100);
    assert.deepEqual(
      confirmed.map((e) => e.kind),
      ["site_receipt"],
    );
    await monitor.stop();
  } finally {
    await browser.close();
  }
});

test("a plain-text receipt on a self-closing result page registers the task before close", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const store = new Store(":memory:");
  try {
    const context = await browser.newContext();
    const opener = await context.newPage();
    const target = "https://jobs.example.test/form?jobId=42";
    await context.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          route.request().url() === target
            ? `<button onclick="location.href='/receipt'">确认投递</button>`
            : "<div><span>投递成功</span></div><div>5 秒后页面自动关闭</div><script>setTimeout(() => window.close(), 5000)</script>",
      }),
    );
    const opened = opener.waitForEvent("popup");
    await opener.evaluate(() => {
      window.open("about:blank");
    });
    const form = await opened;
    store.applications.createTask("task", target);
    const monitor = await monitorSubmission(form, target, (e) => {
      assert.equal(form.isClosed(), false);
      store.applications.confirm("task", "website", e.applicationNumber);
    });
    await form.goto(target);
    const closed = form.waitForEvent("close", { timeout: 10000 });
    await form.getByRole("button").click();
    await closed;
    assert.equal(store.applications.get("task")?.source, "website");
    await monitor.stop();
  } finally {
    store.db.close();
    await browser.close();
  }
});

test("GeeTest raised between SaveConfirm and the final Save is solved", async () => {
  const tasks: any[] = [];
  const solver = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/createTask") {
        tasks.push(JSON.parse(body).task);
        return res.end(JSON.stringify({ errorId: 0, taskId: "task-1" }));
      }
      res.end(
        JSON.stringify({
          errorId: 0,
          status: "ready",
          solution: {
            lot_number: "1",
            captcha_output: "ok",
            pass_token: "token",
            gen_time: "1",
          },
        }),
      );
    });
  });
  await new Promise<void>((done) => solver.listen(0, "127.0.0.1", done));
  const endpoint = process.env.CAPSOLVER_ENDPOINT;
  const key = process.env.CAPSOLVER_API_KEY;
  process.env.CAPSOLVER_API_KEY = "fixture-key";
  process.env.CAPSOLVER_ENDPOINT =
    "http://127.0.0.1:" + (solver.address() as { port: number }).port;
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const context = await browser.newContext();
    await context.addInitScript({ content: geetestInitScript });
    const page = await context.newPage();
    const target = "https://example.zhiye.com/form?jobAdId=J42";
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/Submission/SaveConfirm")
        return route.fulfill({ json: { Code: 200, Data: { IsShow: true } } });
      if (path === "/api/Submission/Save")
        return route.fulfill({
          json: { Code: 200, Data: { IsSuccess: true } },
        });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `
          <button id="confirm">确认投递</button>
          <button id="cont" hidden>继续投递</button>
          <div id="gt" class="geetest_captcha" hidden
            style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
          <script>
            window.initGeetest4 = () => ({
              onSuccess(callback) { window.__callback = callback; },
            });
            const save = async () => {
              await fetch("/api/Submission/Save?jobAdId=J42", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              window.__saved = true;
            };
            document.getElementById("confirm").onclick = async () => {
              const reply = await (await fetch("/api/Submission/SaveConfirm?jobAdId=J42", {
                method: "POST",
                body: "{}",
              })).json();
              if (reply.Data?.IsShow) document.getElementById("cont").hidden = false;
              else await save();
            };
            document.getElementById("cont").onclick = () => {
              const box = document.getElementById("gt");
              box.hidden = false;
              const captcha = window.initGeetest4({ captchaId: "submit-captcha" });
              captcha.onSuccess(async () => {
                const validation = captcha.getValidate();
                if (!validation || !validation.captcha_output) return;
                box.hidden = true;
                await save();
              });
            };
          </script>`,
      });
    });
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await page.goto(target);
    await page.getByRole("button", { name: "确认投递" }).click();
    await page.getByRole("button", { name: "继续投递" }).click();
    await page.waitForFunction(
      () => (window as unknown as { __saved?: boolean }).__saved === true,
      undefined,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(300);
    assert.deepEqual(
      confirmed.map((e) => e.kind),
      ["beisen_api"],
    );
    assert.deepEqual(
      tasks.map((task) => task.captchaId),
      ["submit-captcha"],
    );
    await monitor.stop();
  } finally {
    await browser.close();
    solver.close();
    if (endpoint === undefined) delete process.env.CAPSOLVER_ENDPOINT;
    else process.env.CAPSOLVER_ENDPOINT = endpoint;
    if (key === undefined) delete process.env.CAPSOLVER_API_KEY;
    else process.env.CAPSOLVER_API_KEY = key;
  }
});

test("a matched quota precheck or visible site limit records a reason, never a receipt", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    const target = "https://tenant.zhiye.com/form?jobAdId=J10789";
    const reason = "校园招聘已达 3 个岗位上限";
    const quotas: { kind: string; summary: string }[] = [],
      receipts: SubmissionEvidence[] = [];
    await page.route("**/*", (route) =>
      new URL(route.request().url()).pathname === "/api/Submission/SaveConfirm"
        ? route.fulfill({
            json: { Code: 200, Data: { IsShow: true, Content: reason } },
          })
        : route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: "<button>确认投递</button><div role='dialog'></div>",
          }),
    );
    const monitor = await monitorSubmission(
      page,
      target,
      (e) => receipts.push(e),
      (e) => quotas.push(e),
    );
    await page.goto(target);
    await page.getByRole("button").click();
    await page.evaluate(() =>
      fetch("/api/Submission/SaveConfirm?jobAdId=J10789", {
        method: "POST",
      }).then((r) => r.json()),
    );
    await page.getByRole("dialog").evaluate((el, text) => {
      el.textContent = text;
    }, reason);
    await page.waitForTimeout(300);
    assert.deepEqual(quotas.map((q) => q.kind).sort(), [
      "beisen_quota",
      "site_quota",
    ]);
    assert.ok(quotas.every((q) => q.summary === reason));
    await monitor.stop();
    assert.deepEqual(receipts, []);
  } finally {
    await browser.close();
  }
});

test("GeeTest v4 async callback raised between SaveConfirm and the final Save is solved", async () => {
  const tasks: any[] = [];
  const solver = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/createTask") {
        tasks.push(JSON.parse(body).task);
        return res.end(JSON.stringify({ errorId: 0, taskId: "task-async" }));
      }
      res.end(
        JSON.stringify({
          errorId: 0,
          status: "ready",
          solution: {
            lot_number: "1",
            captcha_output: "ok",
            pass_token: "token",
            gen_time: "1",
          },
        }),
      );
    });
  });
  await new Promise<void>((done) => solver.listen(0, "127.0.0.1", done));
  const endpoint = process.env.CAPSOLVER_ENDPOINT;
  const key = process.env.CAPSOLVER_API_KEY;
  process.env.CAPSOLVER_API_KEY = "fixture-key";
  process.env.CAPSOLVER_ENDPOINT =
    "http://127.0.0.1:" + (solver.address() as { port: number }).port;
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const context = await browser.newContext();
    await context.addInitScript({ content: geetestInitScript });
    const page = await context.newPage();
    const target = "https://example.zhiye.com/form?jobAdId=J43";
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/Submission/SaveConfirm")
        return route.fulfill({ json: { Code: 200, Data: { IsShow: true } } });
      if (path === "/api/Submission/Save")
        return route.fulfill({
          json: { Code: 200, Data: { IsSuccess: true } },
        });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `
          <button id="confirm">确认投递</button>
          <button id="cont" hidden>继续投递</button>
          <div id="gt" class="geetest_captcha" hidden
            style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
          <script>
            window.initGeetest4 = (config, callback) => {
              setTimeout(() => {
                callback({
                  onReady(fn) { fn(); return this; },
                  onSuccess(fn) { window.__callback = fn; return this; },
                  showCaptcha() { document.getElementById("gt").hidden = false; },
                  getValidate() { return undefined; },
                });
              }, 20);
            };
            const save = async () => {
              await fetch("/api/Submission/Save?jobAdId=J43", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              window.__saved = true;
            };
            document.getElementById("confirm").onclick = async () => {
              const reply = await (await fetch("/api/Submission/SaveConfirm?jobAdId=J43", {
                method: "POST",
                body: "{}",
              })).json();
              if (reply.Data?.IsShow) document.getElementById("cont").hidden = false;
              else await save();
            };
            document.getElementById("cont").onclick = () => {
              window.initGeetest4({ captchaId: "submit-async-v4", product: "bind" }, (captcha) => {
                captcha
                  .onReady(() => captcha.showCaptcha())
                  .onSuccess(async () => {
                    const validation = captcha.getValidate();
                    if (!validation || !validation.captcha_output) return;
                    document.getElementById("gt").hidden = true;
                    await save();
                  });
              });
            };
          </script>`,
      });
    });
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await page.goto(target);
    await page.getByRole("button", { name: "确认投递" }).click();
    await page.getByRole("button", { name: "继续投递" }).click();
    await page.waitForFunction(
      () => (window as unknown as { __saved?: boolean }).__saved === true,
      undefined,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(300);
    assert.deepEqual(
      confirmed.map((e) => e.kind),
      ["beisen_api"],
    );
    assert.deepEqual(
      tasks.map((task) => task.captchaId),
      ["submit-async-v4"],
    );
    await monitor.stop();
  } finally {
    await browser.close();
    solver.close();
    if (endpoint === undefined) delete process.env.CAPSOLVER_ENDPOINT;
    else process.env.CAPSOLVER_ENDPOINT = endpoint;
    if (key === undefined) delete process.env.CAPSOLVER_API_KEY;
    else process.env.CAPSOLVER_API_KEY = key;
  }
});

test("submission monitor logs injection failure once without retrying the failed captcha, preserving manual submit", async (t) => {
  const tasks: any[] = [];
  const solver = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/createTask") {
        tasks.push(JSON.parse(body).task);
        return res.end(JSON.stringify({ errorId: 0, taskId: "task-fail" }));
      }
      res.end(
        JSON.stringify({
          errorId: 0,
          status: "ready",
          solution: {
            lot_number: "1",
            captcha_output: "ok",
            pass_token: "token",
            gen_time: "1",
          },
        }),
      );
    });
  });
  await new Promise<void>((done) => solver.listen(0, "127.0.0.1", done));
  const endpoint = process.env.CAPSOLVER_ENDPOINT;
  const key = process.env.CAPSOLVER_API_KEY;
  process.env.CAPSOLVER_API_KEY = "fixture-key";
  process.env.CAPSOLVER_ENDPOINT =
    "http://127.0.0.1:" + (solver.address() as { port: number }).port;
  const logged: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const context = await browser.newContext();
    await context.addInitScript({ content: geetestInitScript });
    const page = await context.newPage();
    const target = "https://example.zhiye.com/form?jobAdId=J44";
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/Submission/Save")
        return route.fulfill({
          json: { Code: 200, Data: { IsSuccess: true } },
        });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `
          <button id="confirm">确认投递</button>
          <div id="gt" class="geetest_captcha" hidden data-captcha-id="broken-captcha"
            style="position:fixed;top:0;left:0;width:300px;height:200px">
            <button id="manual-verify">手动完成验证</button>
          </div>
          <script>
            document.getElementById("confirm").onclick = () => {
              document.getElementById("gt").hidden = false;
            };
            document.getElementById("manual-verify").onclick = () => {
              fetch("/api/Submission/Save?jobAdId=J44", { method: "POST", body: "{}" });
            };
          </script>`,
      });
    });
    const confirmed: SubmissionEvidence[] = [];
    const monitor = await monitorSubmission(page, target, (e) =>
      confirmed.push(e),
    );
    await page.goto(target);
    await page.getByRole("button", { name: "确认投递" }).click();
    const deadline = Date.now() + 10_000;
    while (!logged.length && Date.now() < deadline) {
      await page.waitForTimeout(100);
    }
    // Wait across another 1,500ms interval to ensure the failed captcha is not retried.
    await page.waitForTimeout(2_000);
    assert.equal(tasks.length, 1);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /验证码已求解但未能注入页面/);
    // Manual completion inside .geetest_ still finishes the tracked submission.
    await page.getByRole("button", { name: "手动完成验证" }).click();
    await page.waitForTimeout(300);
    assert.deepEqual(
      confirmed.map((e) => e.kind),
      ["beisen_api"],
    );
    await monitor.stop();
  } finally {
    await browser.close();
    solver.close();
    if (endpoint === undefined) delete process.env.CAPSOLVER_ENDPOINT;
    else process.env.CAPSOLVER_ENDPOINT = endpoint;
    if (key === undefined) delete process.env.CAPSOLVER_API_KEY;
    else process.env.CAPSOLVER_API_KEY = key;
  }
});
