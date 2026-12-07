import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { chromium, type BrowserContext, type Page } from "playwright";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import qrcode from "qrcode-generator";
import type { ZhiwukongJobSession } from "./zhiwukong-jobs.ts";

const loginUrl = "https://zhiwukong.zhaopin.com/login?heroMotion=static";
const jobOrigin = "https://cgate.zhaopin.com/";
const loginTimeout = 180_000;

export class ZhiwukongLoginError extends Error {}

export function readZhiwukongSession(
  path: string,
): ZhiwukongJobSession | undefined {
  try {
    const session = JSON.parse(readFileSync(path, "utf8"));
    if (typeof session?.at === "string" && session.at) return session;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
  }
  throw new ZhiwukongLoginError("职悟空本地会话无法读取，请重新扫码登录");
}

function saveSession(path: string, session: ZhiwukongJobSession) {
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(session), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function readPassportCookies(context: BrowserContext) {
  const cookies = await context.cookies([
    jobOrigin,
    loginUrl,
    "https://passport.zhaopin.com/",
  ]);
  const cookie = (name: string) =>
    cookies.find((item) => item.name === name)?.value;
  const at = cookie("zp-auth-at") || cookie("at");
  if (!at) return;
  const uid = Number(cookie("uid"));
  return {
    at,
    rt: cookie("zp-auth-rt") || cookie("rt"),
    userId: Number.isSafeInteger(uid) && uid > 0 ? uid : undefined,
  };
}

export function renderLoginQr(png: Buffer) {
  const { data, width, height } = PNG.sync.read(png);
  const qr = jsQR(new Uint8ClampedArray(data), width, height, {
    inversionAttempts: "dontInvert",
  });
  if (!qr) throw new ZhiwukongLoginError("无法识别职悟空登录二维码，请重试");

  const matrix = qrcode(0, "M");
  matrix.addData(qr.data);
  matrix.make();
  const padding = 4;
  const size = matrix.getModuleCount() + padding * 2;
  const dark = (x: number, y: number) =>
    x >= padding &&
    x < size - padding &&
    y >= padding &&
    y < size - padding &&
    matrix.isDark(y - padding, x - padding);
  const rows = [];
  for (let y = 0; y < size; y += 2) {
    let line = "";
    for (let x = 0; x < size; x++) {
      line += dark(x, y)
        ? dark(x, y + 1)
          ? "█"
          : "▀"
        : dark(x, y + 1)
          ? "▄"
          : " ";
    }
    rows.push("\x1b[30;107m" + line + "\x1b[0m");
  }
  return rows.join("\n");
}

async function printTerminalQr(page: Page) {
  const qr = page.getByAltText("qrcode", { exact: true });
  await qr.waitFor({ timeout: 30_000 });
  const source = await qr.evaluate((element) => {
    const img = element as HTMLImageElement;
    return img.currentSrc || img.src;
  });
  const imageUrl = new URL(source);
  if (
    imageUrl.origin !== "https://mp.weixin.qq.com" ||
    imageUrl.pathname !== "/cgi-bin/showqrcode"
  ) {
    throw new ZhiwukongLoginError("职悟空登录页返回了未知的二维码来源");
  }
  // The image is loaded in its own document without the login widget's logo overlay.
  const imagePage = await page.context().newPage();
  await imagePage.goto(imageUrl.href, { waitUntil: "load", timeout: 25_000 });
  const image = await imagePage.locator("img").screenshot({ timeout: 10_000 });
  await imagePage.close();
  process.stderr.write(
    "请用微信扫一扫，按手机提示完成职悟空登录。\n" +
      renderLoginQr(image) +
      "\n",
  );
}

export async function loginZhiwukong(path: string) {
  const headless = process.env.WANGSHEN_HEADLESS === "1";
  const browser = await chromium
    .launch({
      headless,
      executablePath: process.env.WANGSHEN_CHROMIUM || undefined,
    })
    .catch(() => {
      throw new ZhiwukongLoginError(
        "无法启动扫码浏览器，请检查显示环境及 Chromium 安装（npx playwright install chromium）",
      );
    });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(loginUrl, { waitUntil: "commit", timeout: 30_000 });
    if (headless) await printTerminalQr(page);
    else process.stderr.write("请在打开的职悟空网页中用微信扫码登录。\n");
    const deadline = Date.now() + loginTimeout;
    while (Date.now() < deadline) {
      const session = await readPassportCookies(context);
      if (session?.userId) {
        saveSession(path, session);
        return;
      }
      await wait(1_000);
    }
    throw new ZhiwukongLoginError(
      "等待微信扫码登录超时，请重新运行 wangshen jobs login",
    );
  } catch (error) {
    if (error instanceof ZhiwukongLoginError) throw error;
    throw new ZhiwukongLoginError("无法完成职悟空扫码登录，请检查网络后重试");
  } finally {
    await browser.close();
  }
}
