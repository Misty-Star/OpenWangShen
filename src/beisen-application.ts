import type { Page } from "playwright";
import {
  isBeisenLogin,
  loginBeisen,
  skipWeChatBinding,
} from "./beisen-sms-login.ts";
import {
  isLoginPath,
  jobTarget,
  prepareApplication,
  type ApplicationSession,
} from "./beisen-navigation.ts";
import { SmsInboxError } from "./sms-inbox.ts";

export function applicationSession(
  page: Page,
  raw: string,
): ApplicationSession | null {
  const url = new URL(raw);
  if (
    !(url.protocol === "https:" && url.hostname.endsWith(".zhiye.com")) &&
    url.origin !== process.env.WANGSHEN_OTP_ORIGIN
  )
    return null;
  return { page, target: jobTarget(raw), afterLogin: isLoginPath(url) };
}

// Returning null hands the current page back to the normal form driver.
export async function enterApplication(
  session: ApplicationSession,
  origin: string,
  signal: AbortSignal,
) {
  const review = (reason: string) => ({
    state: "needs_review",
    reason,
    gaps: [],
  });
  const legacy =
    process.env.WANGSHEN_OTP_COMMAND &&
    process.env.WANGSHEN_OTP_ORIGIN === origin;
  if (!session.target)
    return legacy ? null : review("登录链接缺少可确认的原岗位地址");
  const phone = process.env.WANGSHEN_SMS_PHONE?.trim();
  const url = process.env.WANGSHEN_SMS_WEBHOOK_URL?.trim();
  const token = process.env.QUERY_TOKEN?.trim();
  let attempted = false;
  try {
    for (let step = 0; step < 5; step++) {
      const page = session.page;
      if (new URL(page.url()).origin !== origin)
        return review("页面已离开原岗位的招聘站点");
      if (await skipWeChatBinding(page, origin)) {
        session.afterLogin = true;
        continue;
      }
      if (await isBeisenLogin(page)) {
        session.afterLogin = true;
        if (attempted) return review("登录后再次返回登录页，请核对当前岗位");
        if (!phone || !url || !token) {
          if (legacy) return null;
          return {
            state: "login_required",
            reason:
              "请在浏览器中登录，或配置 WANGSHEN_SMS_PHONE、WANGSHEN_SMS_WEBHOOK_URL 和 QUERY_TOKEN",
            gaps: [],
          };
        }
        attempted = true;
        await loginBeisen(page, origin, { phone, url, token, signal });
        continue;
      }
      const reason = await prepareApplication(session);
      if (reason) return review(reason);
      if (await isBeisenLogin(session.page)) continue;
      return null;
    }
    return review("岗位与登录页反复跳转，请核对页面");
  } catch (error) {
    if (error instanceof SmsInboxError)
      return { state: "login_required", reason: error.message, gaps: [] };
    return review("未能打开原岗位申请，请核对当前页面");
  }
}
