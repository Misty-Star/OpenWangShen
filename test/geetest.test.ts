import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, type Browser } from "playwright";
import {
  extractGeeTestTask,
  geetestInitScript,
  geetestPresent,
  injectGeeTestSolution,
  resetGeeTestState,
  solveGeeTestIfPresent,
} from "../src/capsolver.ts";
import { loginBeisen } from "../src/beisen-sms-login.ts";

const origin = "https://pensun.zhiye.com";
let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function open(markup: string, path = "/login") {
  const page = await browser.newPage();
  await page.addInitScript({ content: geetestInitScript });
  await page.route(origin + "/**", (request) =>
    request.fulfill({ contentType: "text/html;charset=utf-8", body: markup }),
  );
  await page.goto(origin + path);
  return page;
}

// Mirrors the CapSolver REST shape: one task, ready on the first poll.
async function capsolver(t: any) {
  const tasks: any[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const payload = body ? JSON.parse(body) : {};
      if (req.url === "/createTask") {
        tasks.push(payload.task);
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  process.env.CAPSOLVER_ENDPOINT = "http://127.0.0.1:" + port;
  return tasks;
}

function withKey(t: any, key = "fixture-key") {
  const previous = process.env.CAPSOLVER_API_KEY;
  process.env.CAPSOLVER_API_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.CAPSOLVER_API_KEY;
    else process.env.CAPSOLVER_API_KEY = previous;
  });
}

test("captured GeeTest parameters and callbacks solve and validate the page", async (t) => {
  withKey(t);
  const tasks = await capsolver(t);
  const page = await open(`
    <div class="geetest_captcha" style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
    <script>
      window.__validations = [];
      window.initGeetest4 = (config) => ({
        onSuccess(callback) { window.__callback = callback; },
      });
      const captcha = window.initGeetest4({ captchaId: "pass-1", product: "bind" });
      captcha.onSuccess(() => window.__validations.push(captcha.getValidate()));
    </script>`);
  t.after(() => page.close());

  assert.equal(await geetestPresent(page), true);
  assert.deepEqual(await extractGeeTestTask(page), {
    type: "GeeTestTaskProxyLess",
    websiteURL: origin + "/login",
    captchaId: "pass-1",
    riskType: undefined,
    geetestApiServerSubdomain: undefined,
  });
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), true);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].captchaId, "pass-1");
  assert.deepEqual(await page.evaluate(() => (window as any).__validations), [
    {
      captcha_id: "pass-1",
      lot_number: "1",
      captcha_output: "ok",
      pass_token: "token",
      gen_time: "1",
    },
  ]);
  // The same task is not submitted twice, even though the widget stays mounted.
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), false);
  assert.equal(tasks.length, 1);
});

test("legacy gt/challenge params are read and pages without GeeTest stay untouched", async (t) => {
  withKey(t);
  const page = await open(`
    <div class="geetest_captcha" style="width:300px;height:200px"></div>
    <script>
      window.initGeetest = () => ({ onSuccess() {} });
      window.initGeetest({ gt: "gt-fixture", challenge: "challenge-fixture" });
    </script>`);
  t.after(() => page.close());
  assert.deepEqual(await extractGeeTestTask(page), {
    type: "GeeTestTaskProxyLess",
    websiteURL: origin + "/login",
    gt: "gt-fixture",
    challenge: "challenge-fixture",
    geetestApiServerSubdomain: undefined,
  });

  const plain = await open("<p>加载中</p>");
  t.after(() => plain.close());
  assert.equal(await geetestPresent(plain), false);
  assert.equal(await extractGeeTestTask(plain), null);
  assert.equal(await solveGeeTestIfPresent(plain, { wait: true }), false);
});

test("without an API key the captcha is left alone", async (t) => {
  const previous = process.env.CAPSOLVER_API_KEY;
  delete process.env.CAPSOLVER_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.CAPSOLVER_API_KEY = previous;
  });
  const page = await open(
    '<div class="geetest_captcha" style="width:300px;height:200px"></div>',
  );
  t.after(() => page.close());
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), false);
});

test("the SMS login solves GeeTest raised by 获取验证码 before the code arrives", async (t) => {
  withKey(t);
  const tasks = await capsolver(t);
  let sentAt = 0;
  let sends = 0;
  const inbox = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        sentAt
          ? [
              {
                from: "Beisen",
                code: "012345",
                received_at: new Date(sentAt).toISOString(),
                expires_at: new Date(sentAt + 300000).toISOString(),
              },
            ]
          : [],
      ),
    );
  });
  await new Promise<void>((resolve) => inbox.listen(0, "127.0.0.1", resolve));
  t.after(() => inbox.close());
  const page = await open(`
    <div class="stylest__STFormWraper">
      <h2>微信扫码登录/注册</h2><div>短信验证</div>
      <div id="sms">
        <input id="phone" placeholder="请输入手机号">
        <span onclick="requestCode()">获取验证码</span>
        <input id="code" placeholder="请输入验证码">
        <div onclick="if(code.value==='012345'){sms.hidden=true;history.pushState({},'', '/jobs')}">登录/注册</div>
      </div>
      <div id="gt" class="geetest_captcha" hidden style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
    </div>
    <script>
      window.initGeetest4 = () => ({ onSuccess(callback) { window.__callback = callback; } });
      window.requestCode = () => {
        document.getElementById("gt").hidden = false;
        const captcha = window.initGeetest4({ captchaId: "login-1", product: "bind" });
        captcha.onSuccess(() => {
          const validation = captcha.getValidate();
          if (!validation || !validation.captcha_output) return;
          document.getElementById("gt").hidden = true;
          sendSms();
        });
      };
    </script>`);
  t.after(() => page.close());
  await page.exposeFunction("sendSms", () => {
    sentAt = Date.now();
    sends++;
  });
  await loginBeisen(page, origin, {
    phone: "15500000000",
    url:
      "http://127.0.0.1:" +
      (inbox.address() as { port: number }).port +
      "/api/codes",
    token: "fixture",
  });
  assert.equal(sends, 1);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].captchaId, "login-1");
  assert.equal(page.url(), origin + "/jobs");
});

test("initGeetest4(config, callback) async callback and reused widget instance solve and validate", async (t) => {
  withKey(t);
  let solveCount = 0;
  const tasks: any[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const payload = body ? JSON.parse(body) : {};
      if (req.url === "/createTask") {
        tasks.push(payload.task);
        return res.end(
          JSON.stringify({ errorId: 0, taskId: `task-${++solveCount}` }),
        );
      }
      res.end(
        JSON.stringify({
          errorId: 0,
          status: "ready",
          solution: {
            lot_number: String(solveCount),
            captcha_output: `ok-${solveCount}`,
            pass_token: `token-${solveCount}`,
            gen_time: String(solveCount),
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previousEndpoint = process.env.CAPSOLVER_ENDPOINT;
  t.after(() => {
    server.close();
    if (previousEndpoint === undefined) delete process.env.CAPSOLVER_ENDPOINT;
    else process.env.CAPSOLVER_ENDPOINT = previousEndpoint;
  });
  process.env.CAPSOLVER_ENDPOINT =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;

  const page = await open(`
    <div id="gt" class="geetest_captcha" hidden style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
    <script>
      window.__validations = [];
      window.initGeetest4 = (config, callback) => {
        setTimeout(() => {
          let currentValidation;
          const captchaObj = {
            onReady(fn) { fn(); return this; },
            onSuccess(fn) { window.__callback = fn; return this; },
            showCaptcha() { document.getElementById("gt").hidden = false; return this; },
            getValidate() { return currentValidation; },
            getResult() { return currentValidation; },
            reset() { currentValidation = undefined; },
          };
          callback(captchaObj);
        }, 25);
      };
      window.initGeetest4({ captchaId: "async-v4", product: "bind" }, (captcha) => {
        window.__captcha = captcha;
        const { getValidate, getResult } = captcha;
        window.__destructuredGetValidate = getValidate;
        window.__destructuredGetResult = getResult;
        captcha
          .onReady(() => captcha.showCaptcha())
          .onSuccess(() => {
            window.__validations.push({
              method: captcha.getValidate(),
              result: captcha.getResult(),
              destructuredValidate: getValidate(),
              destructuredResult: getResult(),
            });
          });
      });
    </script>`);
  t.after(() => page.close());

  await page.waitForFunction(() => Boolean((window as any).__callback));
  assert.equal(await geetestPresent(page), true);
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), true);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].captchaId, "async-v4");

  const expectedFirst = {
    captcha_id: "async-v4",
    lot_number: "1",
    captcha_output: "ok-1",
    pass_token: "token-1",
    gen_time: "1",
  };
  assert.deepEqual(await page.evaluate(() => (window as any).__validations), [
    {
      method: expectedFirst,
      result: expectedFirst,
      destructuredValidate: expectedFirst,
      destructuredResult: expectedFirst,
    },
  ]);

  // Resetting the reused widget clears stale validations and allows solving again.
  await page.evaluate(() => (window as any).__captcha.reset());
  assert.equal(
    await page.evaluate(() => (window as any).__destructuredGetValidate()),
    undefined,
  );
  assert.equal(
    await page.evaluate(() => (window as any).__destructuredGetResult()),
    undefined,
  );

  resetGeeTestState(page);
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), true);
  assert.equal(tasks.length, 2);
  const expectedSecond = {
    captcha_id: "async-v4",
    lot_number: "2",
    captcha_output: "ok-2",
    pass_token: "token-2",
    gen_time: "2",
  };
  assert.deepEqual(
    await page.evaluate(() => (window as any).__validations[1]),
    {
      method: expectedSecond,
      result: expectedSecond,
      destructuredValidate: expectedSecond,
      destructuredResult: expectedSecond,
    },
  );
});

test("initGeetest(config, callback) v3 async callback receives injected solution", async (t) => {
  withKey(t);
  const tasks: any[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const payload = body ? JSON.parse(body) : {};
      if (req.url === "/createTask") {
        tasks.push(payload.task);
        return res.end(JSON.stringify({ errorId: 0, taskId: "task-v3" }));
      }
      res.end(
        JSON.stringify({
          errorId: 0,
          status: "ready",
          solution: {
            challenge: "c-out",
            validate: "v-out",
            seccode: "s-out|jordan",
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previousEndpoint = process.env.CAPSOLVER_ENDPOINT;
  t.after(() => {
    server.close();
    if (previousEndpoint === undefined) delete process.env.CAPSOLVER_ENDPOINT;
    else process.env.CAPSOLVER_ENDPOINT = previousEndpoint;
  });
  process.env.CAPSOLVER_ENDPOINT =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;

  const page = await open(`
    <div id="gt" class="geetest_captcha" hidden style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
    <script>
      window.__v3Validations = [];
      window.initGeetest = (config, callback) => {
        setTimeout(() => {
          const captchaObj = {
            onReady(fn) { fn(); return this; },
            onSuccess(fn) { window.__v3cb = fn; return this; },
            verify() { document.getElementById("gt").hidden = false; },
            getValidate() { return undefined; },
          };
          callback(captchaObj);
        }, 20);
      };
      window.initGeetest({ gt: "gt-async", challenge: "ch-async", product: "bind" }, (captcha) => {
        captcha
          .onReady(() => captcha.verify())
          .onSuccess(() => window.__v3Validations.push(captcha.getValidate()));
      });
    </script>`);
  t.after(() => page.close());

  await page.waitForFunction(() => Boolean((window as any).__v3cb));
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), true);
  assert.equal(tasks[0].gt, "gt-async");
  assert.equal(tasks[0].challenge, "ch-async");
  assert.deepEqual(await page.evaluate(() => (window as any).__v3Validations), [
    {
      geetest_challenge: "c-out",
      geetest_validate: "v-out",
      geetest_seccode: "s-out|jordan",
    },
  ]);
});

test("injectGeeTestSolution returns false when undeliverable and avoids duplicate solves", async (t) => {
  withKey(t);
  const tasks = await capsolver(t);
  const page = await open(
    '<div class="geetest_captcha" data-captcha-id="no-hook" style="position:fixed;top:0;left:0;width:300px;height:200px"></div>',
  );
  t.after(() => page.close());

  assert.equal(
    await injectGeeTestSolution(page, { captcha_output: "ok" }),
    false,
  );
  await assert.rejects(
    () => solveGeeTestIfPresent(page, { wait: true }),
    /验证码已求解但未能注入页面/,
  );
  assert.equal(tasks.length, 1);
  // Without resetGeeTestState or a new widget init, the same failed signature is not re-solved.
  assert.equal(await solveGeeTestIfPresent(page, { wait: true }), false);
  assert.equal(tasks.length, 1);
});
