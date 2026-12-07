import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, type Browser } from "playwright";
import {
  loginBeisen,
  isBeisenLogin,
  skipWeChatBinding,
} from "../src/beisen-sms-login.ts";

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
  await page.route(origin + "/**", (request) =>
    request.fulfill({ contentType: "text/html;charset=utf-8", body: markup }),
  );
  await page.goto(origin + path);
  return page;
}

test("icon-only QR login switches to SMS, accepts only login terms, then skips optional binding", async (t) => {
  const config = { phone: "15500000000", url: "", token: "local-fixture" };
  let sentAt = 0;
  let sends = 0;
  const inbox = createServer((_req, res) => {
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
  config.url = "http://127.0.0.1:" + inbox.address().port + "/api/codes";
  const page = await open(`
    <label><input type="checkbox" id="other">订阅提醒</label>
    <div class="stylest__STFormWraper">
      <div class="changeLoginBtn"><div class="btnBg"><span style="display:block;width:24px;height:24px" onclick="qr.hidden=true;sms.hidden=false;this.remove()"></span></div></div>
      <div id="qr">微信扫码登录/注册</div>
      <div id="sms" hidden><div>短信验证</div><input id="phone" placeholder="请输入手机号">
        <span onclick="if (terms.checked && phone.value==='15500000000') sendSms()">获取验证码</span>
        <input id="code" placeholder="请输入验证码">
        <div onclick="if(code.value==='012345'){sms.hidden=true;setTimeout(()=>binding.hidden=false,120)}">登录/注册</div>
      </div>
      <label><input id="optional" type="checkbox">我已阅读并同意《营销服务协议》（选填）</label>
      <div class="stylest__agreeClause"><input id="terms" type="checkbox"><span>我已阅读并同意《北森隐私政策》</span></div>
      <div role="dialog" id="binding" hidden><h2>绑定微信，登录更便捷</h2><button onclick="binding.hidden=true;history.pushState({},'', '/jobs')">跳过</button></div>
    </div>`);
  t.after(() => page.close());
  await page.exposeFunction("sendSms", () => {
    sentAt = Date.now();
    sends++;
  });
  assert.equal(await isBeisenLogin(page), true);
  await loginBeisen(page, origin, config);
  assert.equal(sends, 1);
  assert.equal(await page.locator("#other").isChecked(), false);
  assert.equal(await page.locator("#optional").isChecked(), false);
  if (page.url().endsWith("/login"))
    assert.equal(await skipWeChatBinding(page, origin), true);
  assert.equal(page.url(), origin + "/jobs");
});

test("mandatory binding leaves the panel open and never clicks an unrelated skip", async (t) => {
  const page = await open(
    '<button onclick="this.remove()">跳过</button><section role="dialog"><h2>绑定微信，登录更便捷</h2><p>请扫码绑定微信</p></section>',
  );
  t.after(() => page.close());
  assert.equal(await isBeisenLogin(page), true);
  await assert.rejects(skipWeChatBinding(page, origin), /绑定/);
  assert.equal(await page.getByText("跳过", { exact: true }).isVisible(), true);
});

test("refuses an unexpected origin and ignores an application consent checkbox", async (t) => {
  const page = await open(
    '<label><input type="checkbox">我已阅读并同意隐私政策</label><label>手机号码<input></label>',
    "/form",
  );
  t.after(() => page.close());
  assert.equal(await isBeisenLogin(page), false);
  assert.equal(await skipWeChatBinding(page, origin), false);
  await assert.rejects(
    loginBeisen(page, "https://chinalife.zhiye.com", {
      phone: "15500000000",
      url: "http://localhost",
      token: "fixture",
    }),
    /站点/,
  );
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

test("non-modal binding cannot use skip controls in a neighboring panel", async (t) => {
  const page = await open(
    "<main><header><button onclick=\"document.body.innerHTML='dismissed'\">跳过</button></header><section><h2>绑定微信，登录更便捷</h2><p>请扫码绑定微信</p></section></main>",
  );
  t.after(() => page.close());
  await assert.rejects(skipWeChatBinding(page, origin), /绑定/);
  assert.equal(await page.getByRole("heading").isVisible(), true);
});
