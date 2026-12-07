import { chromium as baseChromium } from "playwright-extra";
import { createRequire } from "node:module";
import type {
  BrowserContext,
  LaunchPersistentContextOptions,
  Page,
} from "playwright";
import { geetestInitScript } from "./capsolver.ts";

const require = createRequire(import.meta.url);
const stealthFactory = require("puppeteer-extra-plugin-stealth");
baseChromium.use(stealthFactory());

export function browserOptions(
  headless = false,
): LaunchPersistentContextOptions {
  return {
    headless,
    viewport: { width: 1440, height: 900 },
    locale: process.env.WANGSHEN_LOCALE || "zh-CN",
    timezoneId: process.env.WANGSHEN_TIMEZONE || "Asia/Shanghai",
    colorScheme: "light",
    args: ["--lang=zh-CN,zh", "--remote-debugging-port=0"],
    ...(process.env.WANGSHEN_CHROMIUM
      ? { executablePath: process.env.WANGSHEN_CHROMIUM }
      : {}),
  };
}

export async function launchProfile(
  path: string,
  headless = false,
): Promise<BrowserContext> {
  const context = await baseChromium.launchPersistentContext(
    path,
    browserOptions(headless),
  );
  // GeeTest only exposes its init parameters and success callbacks to the
  // page that created it, so capture them before any page script runs.
  await context.addInitScript({ content: geetestInitScript });
  return context;
}

export async function humanPause(page: Page, min = 35, max = 105) {
  const duration = min + Math.floor(Math.random() * (max - min + 1));
  await page.waitForTimeout(duration);
}

export async function humanHover(page: Page, x: number, y: number) {
  const from = await page.evaluate(() => ({
    x: innerWidth * 0.48,
    y: innerHeight * 0.52,
  }));
  const steps = 4 + Math.floor(Math.random() * 4);
  for (let i = 1; i <= steps; i++) {
    const progress = i / steps;
    const curve = Math.sin(progress * Math.PI) * (Math.random() * 14 - 7);
    await page.mouse.move(
      from.x + (x - from.x) * progress + curve,
      from.y + (y - from.y) * progress - curve,
    );
  }
  await humanPause(page, 25, 70);
}
