import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const phone = "13800000000",
  otp = "019753",
  token = "fixture-query-token";
const loginHtml = `
<main class="stylest__STFormContainer-editor"><h1>欢迎登录</h1>
<div class="stylest__STFormWraper-editor">
<section id="qr"><h2>微信扫码登录/注册</h2>
<button class="stylest__changeLoginBtn-editor" aria-label="短信/邮箱/账号登录"
 onclick="qr.hidden=true;modes.hidden=false">短信/邮箱/账号登录</button></section>
<section id="modes" hidden>
<button onclick="sms.hidden=false">短信验证</button><button>账号登录</button>
<div id="sms" hidden>
<input id="phone" placeholder="请输入手机号"><input id="code" placeholder="请输入验证码">
<label><input type="checkbox" id="agree">我已阅读并同意《北森隐私政策》</label>
<button onclick="sendCode()">获取验证码</button><button onclick="signIn()">登录/注册</button></div></section>
</div></main>
<script>
 async function sendCode(){ if (agree.checked && phone.value==='${phone}') await fetch('/send', {method:'POST'}); }
 async function signIn(){ if(agree.checked && code.value==='${otp}') location.href='/authenticated'; }
</script>`;

// Beisen raises GeeTest right after 「获取验证码」; the SMS is only sent once the
// widget reports a validation, which the CLI has to produce through CapSolver.
const captchaHtml = `
<div id="gt" class="geetest_captcha" hidden
 style="position:fixed;top:0;left:0;width:300px;height:200px"></div>
<script>
 window.initGeetest4 = () => ({ onSuccess(callback) { window.__captcha = callback; } });
 const sendWithoutCaptcha = window.sendCode;
 window.sendCode = () => {
   gt.hidden = false;
   const captcha = window.initGeetest4({ captchaId: "e2e-captcha" });
   captcha.onSuccess(() => {
     if (!captcha.getValidate()?.captcha_output) return;
     gt.hidden = true;
     sendWithoutCaptcha();
   });
 };
</script>`;

type Mode = "sms" | "manual" | "existing" | "captcha";
async function fixture(custom: boolean, mode: Mode) {
  const cwd = await mkdtemp(join(tmpdir(), "wangshen-login-e2e-"));
  const events: string[] = [];
  const job = custom
    ? "/custom/zwxq?jobAdId=cgb&jc=2&hideMenu=1"
    : "/campus/detail?jobAdId=pensun";
  const login = "/login?goto=" + encodeURIComponent(job.slice(1));
  let authenticated = mode === "existing";
  let issued = 0;
  const captchaTasks: any[] = [];
  const capsolver =
    mode === "captcha"
      ? createServer((req, res) => {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            res.setHeader("content-type", "application/json");
            if (req.url === "/createTask") {
              captchaTasks.push(JSON.parse(body).task);
              return res.end(JSON.stringify({ errorId: 0, taskId: "t1" }));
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
        })
      : undefined;
  if (capsolver)
    await new Promise<void>((r) => capsolver.listen(0, "127.0.0.1", r));
  const server = createServer((req, res) => {
    const path = req.url;
    events.push(path!);
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (path === job) {
      return res.end(
        `<h1>AI 应用研发</h1><a href="${authenticated ? "/form?jobAdId=" + (custom ? "cgb" : "pensun") : login}">立即投递</a>`,
      );
    }
    if (path === login) {
      const manual =
        mode === "manual"
          ? "<script>const tick=setInterval(async()=>{if(await (await fetch('/manual')).text()==='yes'){clearInterval(tick);location.href='/jobs'}},100)</script>"
          : "";
      return res.end(
        loginHtml + (mode === "captcha" ? captchaHtml : "") + manual,
      );
    }
    if (path === "/send" && req.method === "POST") {
      issued = Date.now();
      return res.end("ok");
    }
    if (path === "/api/codes") {
      if (req.headers.authorization !== "Bearer " + token) {
        res.statusCode = 401;
        return res.end("{}");
      }
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify(
          issued
            ? [
                {
                  from: "106900",
                  code: otp,
                  forwarded_at: new Date(issued),
                  received_at: new Date(issued),
                  expires_at: new Date(issued + 600000),
                },
              ]
            : [],
        ),
      );
    }
    if (path === "/manual") return res.end(authenticated ? "yes" : "no");
    if (path === "/authenticated") {
      authenticated = true;
      res.writeHead(302, { location: custom ? "/jobs" : "/bind" });
      return res.end();
    }
    if (path === "/bind")
      return res.end(
        '<section role="dialog"><h2>绑定微信，登录更便捷</h2><a href="/jobs">跳过</a></section>',
      );
    if (path === "/jobs")
      return res.end('<h1>招聘岗位列表</h1><a href="/wrong">立即投递</a>');
    if (path?.startsWith("/form?"))
      return res.end(
        '<label>项目名称<input value="测试项目"></label><button onclick="location.href=\'/preview\'">预览</button>',
      );
    if (path === "/preview")
      return res.end(
        "<h1>申请预览</h1><p>测试项目</p><button onclick=\"location.href='/submitted'\">提交申请</button>",
      );
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const env = {
    ...process.env,
    WANGSHEN_HOME: join(cwd, "profile"),
    WANGSHEN_HEADLESS: "1",
    WANGSHEN_OTP_ORIGIN: origin,
    ...(capsolver
      ? {
          CAPSOLVER_ENDPOINT:
            "http://127.0.0.1:" +
            (capsolver.address() as { port: number }).port,
        }
      : {}),
  };
  for (const key of [
    "WANGSHEN_SMS_PHONE",
    "WANGSHEN_SMS_WEBHOOK_URL",
    "QUERY_TOKEN",
    "WANGSHEN_OTP_COMMAND",
    "CAPSOLVER_API_KEY",
  ])
    delete env[key];
  if (mode === "sms" || mode === "captcha")
    await writeFile(
      join(cwd, ".env"),
      `WANGSHEN_SMS_PHONE=${phone}\nWANGSHEN_SMS_WEBHOOK_URL=${origin}/api/codes\nQUERY_TOKEN=${token}\n` +
        (mode === "captcha" ? "CAPSOLVER_API_KEY=fixture-capsolver-key\n" : ""),
      { mode: 0o600 },
    );
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, ...args], {
          cwd,
          env,
          timeout: 45000,
        })
      ).stdout,
    );
  let id: string | undefined;
  try {
    const first = await run("fill", origin + (custom ? login : job));
    id = first.id;
    let result = first;
    if (mode === "manual") {
      assert.equal(first.state, "login_required", JSON.stringify(first));
      authenticated = true;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          clearInterval(poll);
          reject(Error("manual login did not reach the jobs list"));
        }, 5000);
        const poll = setInterval(() => {
          if (events.includes("/jobs")) {
            clearInterval(poll);
            clearTimeout(timeout);
            resolve();
          }
        }, 100);
      });
      result = await run("resume", id!);
    }
    assert.equal(
      result.state,
      "ready_for_review",
      JSON.stringify({ result, events }),
    );
    if (mode === "sms" || mode === "captcha") {
      assert.equal(events.filter((path) => path === "/send").length, 1);
      assert.ok(events.filter((path) => path === "/api/codes").length >= 2);
      if (!custom) assert.ok(events.includes("/bind"));
    } else assert.ok(!events.includes("/send"));
    if (mode === "captcha") {
      assert.ok(captchaTasks.length >= 1, JSON.stringify({ result, events }));
      assert.equal(captchaTasks[0].captchaId, "e2e-captcha");
    } else assert.equal(captchaTasks.length, 0);
    if (mode !== "existing")
      assert.ok(events.lastIndexOf(job) > events.indexOf("/jobs"));
    assert.ok(events.includes("/preview"));
    assert.ok(!events.includes("/wrong"));
    assert.ok(!events.includes("/submitted"));
  } finally {
    try {
      if (id) await run("close", id);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      capsolver?.closeAllConnections();
      capsolver?.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
test("Pensun SMS login skips binding and returns to the requested application", () =>
  fixture(false, "sms"));
test("GeeTest raised during SMS login is solved with the key from .env", () =>
  fixture(false, "captcha"));
test("CGB recovers a saved login link with its custom job parameters", () =>
  fixture(true, "sms"));
test("resume after manual login restores the selected CGB job", () =>
  fixture(true, "manual"));
test("authenticated applicants enter the original form without requesting a code", () =>
  fixture(false, "existing"));
