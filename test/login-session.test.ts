import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import qrcode from "qrcode-generator";
import {
  loginZhiwukong,
  readZhiwukongSession,
} from "../src/zhiwukong-login.ts";

test("offline QR login persists a private job session and rejects a corrupt session", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wangshen-qr-"));
  const path = join(dir, "session.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readZhiwukongSession(path), undefined);
  writeFileSync(path, "broken");
  assert.throws(() => readZhiwukongSession(path), /重新扫码/);
  const qr = qrcode(0, "M");
  qr.addData("fixture-qr");
  qr.make();
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const imageUrl = "https://mp.weixin.qq.com/cgi-bin/showqrcode";
  await context.route("**/*", (route) =>
    route.request().url() === imageUrl
      ? route.fulfill({
          contentType: "image/gif",
          body: Buffer.from(qr.createDataURL(6).split(",")[1], "base64"),
        })
      : route.fulfill({
          contentType: "text/html",
          body: '<img alt="qrcode" src="' + imageUrl + '">',
        }),
  );
  await context.addCookies([
    { url: "https://cgate.zhaopin.com/", name: "at", value: "fixture" },
    { url: "https://cgate.zhaopin.com/", name: "uid", value: "9" },
  ]);
  t.mock.method(browser, "newContext", async () => context);
  t.mock.method(chromium, "launch", async () => browser);
  const previous = process.env.WANGSHEN_HEADLESS;
  process.env.WANGSHEN_HEADLESS = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.WANGSHEN_HEADLESS;
    else process.env.WANGSHEN_HEADLESS = previous;
  });
  await loginZhiwukong(path);
  assert.deepEqual(readZhiwukongSession(path), { at: "fixture", userId: 9 });
  assert.equal(statSync(path).mode & 0o777, 0o600);
});
