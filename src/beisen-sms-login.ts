import type { Locator, Page } from "playwright";
import { captchaKey, solveGeeTestIfPresent } from "./capsolver.ts";
import { SmsInboxError, withSmsCode, type SmsConfig } from "./sms-inbox.ts";

const loginPath = /\/(?:login|signin)\/?$/i;
const qrTitle = /^微信扫码登录(?:\s*\/\s*注册)?$/;
const smsMode = /^(短信验证|短信验证码登录|短信登录)$/;
const bindTitle = /^绑定微信(?:[，,]\s*登录更便捷)?$/;
const visible = { visible: true };

function ensureTenant(page: Page, origin: string) {
  if (URL.parse(page.url())?.origin !== origin)
    throw new SmsInboxError("页面已离开原招聘站点，短信登录已暂停");
}

function bindingTitle(page: Page) {
  return page.getByText(bindTitle).filter(visible);
}

export async function isBeisenLogin(page: Page): Promise<boolean> {
  if (loginPath.test(new URL(page.url()).pathname)) return true;
  if (await bindingTitle(page).count()) return true;
  const panel = page.locator('[class*="STFormWraper"],[role="dialog"]');
  return (
    (await panel
      .getByText(qrTitle)
      .or(panel.getByText(smsMode))
      .filter(visible)
      .count()) > 0
  );
}

async function loginPanel(page: Page) {
  const wrapper = page.locator('[class*="STFormWraper"]').filter(visible);
  if ((await wrapper.count()) === 1) return wrapper;
  const markers = page
    .getByText(qrTitle)
    .or(page.getByText(smsMode))
    .filter(visible);
  const dialog = page.getByRole("dialog").filter({ has: markers });
  if ((await dialog.count()) === 1) return dialog;
  if (!loginPath.test(new URL(page.url()).pathname))
    throw new SmsInboxError("无法确认短信登录面板");
  return page.locator("body");
}

async function clickUnique(locator: Locator, message: string) {
  const button = locator.filter(visible);
  if ((await button.count()) !== 1 || !(await button.isEnabled()))
    throw new SmsInboxError(message);
  await button.click({ timeout: 3500 });
}

async function selectSmsMode(panel: Locator) {
  const phone = panel
    .getByPlaceholder(/^(?:请输入)?(?:手机号码|手机号)$/)
    .filter(visible);
  const mode = panel.getByText(smsMode).filter(visible);
  const qr = panel.getByText(qrTitle).filter(visible);
  await phone.or(mode).or(qr).first().waitFor({ timeout: 5500 });
  if (!(await phone.count()) && (await qr.count())) {
    const icon = panel
      .locator('[class*="changeLoginBtn"] [class*="btnBg"] span')
      .filter(visible);
    const alternatives = panel
      .getByText(/^短信\s*\/\s*邮箱\s*\/\s*账号登录$/)
      .or(panel.getByRole("button", { name: /短信.*邮箱.*账号登录/ }));
    await clickUnique(
      (await icon.count()) ? icon : alternatives,
      "无法确认短信登录切换入口",
    );
    await mode.or(phone).first().waitFor({ timeout: 4000 });
  }
  if (!(await phone.count())) await clickUnique(mode, "无法确认短信验证选项");
  await phone.waitFor({ timeout: 4000 });
  return phone;
}

async function acceptLoginTerms(panel: Locator) {
  const terms = panel
    .locator('[class*="agreeClause"], label')
    .filter({
      hasText: /(?:我已|阅读|同意).*(?:隐私政策|隐私协议|用户协议|服务协议)/,
      hasNotText: /选填|可选|营销|推广|订阅/,
    })
    .locator("input[type=checkbox],[role=checkbox]");
  for (const box of await terms.all()) {
    if ((await box.isVisible()) && !(await box.isChecked())) {
      // Phoenix renders a styled sibling over the real input.
      const phoenix = box.locator(
        'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " phoenix-checkbox ")][1]',
      );
      if (await phoenix.count()) await phoenix.click();
      else await box.check();
      if (!(await box.isChecked()))
        throw new SmsInboxError("请核对登录页的隐私或用户协议");
    }
  }
}

export async function skipWeChatBinding(
  page: Page,
  origin: string,
): Promise<boolean> {
  ensureTenant(page, origin);
  const heading = bindingTitle(page);
  if ((await heading.count()) === 0) return false;
  try {
    if ((await heading.count()) !== 1)
      throw new SmsInboxError("请在当前页面核对微信绑定提示");
    const skip = page.getByText(/^(跳过|暂不绑定)$/).filter(visible);
    const dialog = page.getByRole("dialog").filter({ has: heading });
    const owner =
      (await dialog.count()) === 1
        ? dialog
        : heading.locator(
            'xpath=ancestor::*[self::section or self::article or contains(@class, "STFormWraper") or contains(translate(@class,"BIND","bind"),"bind")][1]',
          );
    if (!(await owner.count()))
      throw new SmsInboxError("微信绑定页面未提供跳过操作");
    await clickUnique(owner.locator(skip), "微信绑定页面未提供唯一的跳过操作");
    await heading.waitFor({ state: "hidden", timeout: 5000 });
    ensureTenant(page, origin);
    return true;
  } catch (error) {
    if (error instanceof SmsInboxError) throw error;
    throw new SmsInboxError("未确认跳过微信绑定，请核对页面");
  }
}

// Beisen raises GeeTest right after "获取验证码" and only sends the SMS once it
// is solved, so the captcha has to be handled while the inbox is polled.
async function solveCaptchaWhileWaiting(page: Page) {
  if (!captchaKey()) return;
  try {
    await solveGeeTestIfPresent(page);
  } catch (error) {
    throw new SmsInboxError(
      error instanceof Error ? error.message : "验证码处理失败",
    );
  }
}

export async function loginBeisen(
  page: Page,
  origin: string,
  config: SmsConfig,
): Promise<void> {
  ensureTenant(page, origin);
  try {
    const panel = await loginPanel(page);
    const phone = await selectSmsMode(panel);
    const otp = panel
      .getByPlaceholder(/^(?:请输入)?(?:短信验证码|验证码)$/)
      .filter(visible);
    await otp.waitFor({ timeout: 4000 });
    await withSmsCode(
      config,
      async () => {
        ensureTenant(page, origin);
        config.signal?.throwIfAborted();
        await phone.fill(config.phone);
        await acceptLoginTerms(panel);
        ensureTenant(page, origin);
        await clickUnique(
          panel.getByText(/^(获取验证码|发送验证码)$/),
          "无法发送短信，请核对手机号及登录页提示",
        );
      },
      async (code) => {
        ensureTenant(page, origin);
        config.signal?.throwIfAborted();
        await otp.fill(code);
        const before = page.url();
        await clickUnique(
          panel.getByText(/^(登录\/注册|登录)$/),
          "无法确认短信登录按钮",
        );
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          ensureTenant(page, origin);
          if (await skipWeChatBinding(page, origin)) return;
          if (
            page.url() !== before &&
            !loginPath.test(new URL(page.url()).pathname) &&
            !(await otp.isVisible())
          )
            return;
          if (
            await panel
              .getByText(/验证码(?:无效|错误|已过期|不正确)|验证码校验失败/)
              .filter(visible)
              .count()
          )
            throw new SmsInboxError("站点拒绝了本次短信验证码，请在登录页核对");
          await page.waitForTimeout(100);
        }
        throw new SmsInboxError("未确认短信登录成功，请在浏览器中核对");
      },
      async () => {
        ensureTenant(page, origin);
        config.signal?.throwIfAborted();
        await solveCaptchaWhileWaiting(page);
      },
    );
  } catch (error) {
    if (error instanceof SmsInboxError) throw error;
    // Playwright exceptions can include the value passed to fill().
    throw new SmsInboxError("未能完成短信登录，请在浏览器中核对登录控件");
  }
}
