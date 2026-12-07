import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { launchProfile } from "../src/runtime.ts";

test("persistent browser profile exposes a desktop locale, hides webdriver, and writes DevToolsActivePort for CDP attach", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wangshen-profile-"));
  const context = await launchProfile(dir, true);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.setContent("<title>cdp-ready</title>");
    const result = await page.evaluate(() => ({
      webdriver: navigator.webdriver,
      language: navigator.language,
      languages: navigator.languages,
      width: innerWidth,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      userAgent: navigator.userAgent,
    }));
    assert.equal(result.webdriver, false);
    assert.equal(result.language, "zh-CN");
    assert.ok(result.width >= 1280);
    assert.equal(result.timezone, "Asia/Shanghai");
    assert.match(result.userAgent, /Chrome/);

    const [port] = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split(
      "\n",
    );
    assert.match(port, /^\d+$/);
    const attached = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    const attachedTitle = await attached.contexts()[0].pages()[0].title();
    assert.equal(attachedTitle, "cdp-ready");
    await attached.close();
    assert.equal(await page.title(), "cdp-ready");
  } finally {
    await context.close();
  }
});
