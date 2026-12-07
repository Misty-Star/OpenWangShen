import type { Page } from "playwright";

function officialUrl(raw?: string | null) {
  if (!raw) return null;
  const url = URL.parse(raw.startsWith("//") ? "https:" + raw : raw);
  return url?.origin === "https://app.mokahr.com" &&
    !url.username &&
    !url.password
    ? url
    : null;
}

export function isMokaUrl(raw?: string | null) {
  return officialUrl(raw) !== null;
}

function mokaSite(url: URL) {
  return /^\/(m\/)?(campus-recruitment|social-recruitment|campus_apply|apply)\/([\w-]+)(?:\/(\d+))?\/?$/i.exec(
    url.pathname,
  );
}

export function recruitingRuleScope(raw: string): string {
  const url = new URL(raw);
  if (!isMokaUrl(raw)) return url.origin;
  const organization = mokaSite(url)?.[3];
  return organization
    ? url.origin + "/" + organization.toLowerCase()
    : url.origin + "/#unscoped" + url.pathname;
}

export function platformRuleScope(scopeOrUrl: string): string | null {
  if (
    scopeOrUrl.startsWith("https://app.mokahr.com/") &&
    scopeOrUrl !== "https://app.mokahr.com/*" &&
    !scopeOrUrl.startsWith("https://app.mokahr.com/#unscoped")
  ) {
    return "https://app.mokahr.com/*";
  }
  const url = URL.parse(scopeOrUrl);
  if (
    url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.hostname.endsWith(".zhiye.com") &&
    url.hostname !== "*.zhiye.com"
  ) {
    return "https://*.zhiye.com";
  }
  return null;
}

export function parseMokaJob(raw?: string | null) {
  const url = officialUrl(raw);
  if (!url) return null;
  const site = mokaSite(url);
  const fallback = url.searchParams.getAll("hash");
  if (fallback.length > 1) return null;
  const hash = fallback[0] && "#" + fallback[0].replace(/^#/, "");
  if (hash && url.hash && hash !== url.hash) return null;
  const fragment = url.hash || hash || "";
  const job =
    /^#\/job\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(apply|select|(?:campus_apply|apply)\/thanks))?\/?(?:\?([^#]*))?$/i.exec(
      fragment,
    );
  if (!site || !job || (fallback.length && !hash)) return null;
  const [, mobile, platform, organization, siteId] = site;
  const formsPath = /campus/i.test(platform) ? "campus_apply" : "apply";
  const action = job[2]?.toLowerCase();
  const route =
    action === "apply" || action === "select"
      ? action
      : action?.endsWith("/thanks")
        ? "thanks"
        : "detail";
  return {
    url,
    organization,
    siteId: siteId ?? null,
    hashParams: new URLSearchParams(job[3]),
    jobId: job[1].toLowerCase(),
    mobile: Boolean(mobile),
    route,
    formsPath,
  };
}

export function mokaKey(raw?: string | null) {
  const job = parseMokaJob(raw);
  return job
    ? JSON.stringify([
        "moka",
        job.organization.toLowerCase(),
        job.siteId,
        job.jobId,
      ])
    : null;
}

type MokaEntry = { page: Page } & (
  { state: "form" } | { state: "login_required" | "blocked"; reason: string }
);

const stopped =
  /当前职位已停止招聘|该职位已下线|该职位已停止招聘|职位已关闭|职位不存在/;
const login = /^(请先登录|邮箱登录|手机号登录|微信登录)$/;
const entryLabel = /^(申请职位|立即申请|立即投递|投递简历)$/;

export async function prepareMokaApplication(
  page: Page,
  target: string,
): Promise<MokaEntry> {
  const job = parseMokaJob(target);
  const blocked = (reason: string): MokaEntry => ({
    page,
    state: "blocked",
    reason,
  });
  if (!job) return blocked("Moka 链接缺少可确认的岗位");
  const identity = mokaKey(target);
  let current = parseMokaJob(page.url());
  if (!current || mokaKey(page.url()) !== identity) {
    return blocked("当前页面与原 Moka 岗位不匹配");
  }

  if (current.route === "thanks") return blocked("页面已进入 Moka 投递结果");
  if (current.mobile) {
    const destination = new URL(current.url.href);
    destination.pathname =
      current.hashParams.get("pure") === "1"
        ? "/" +
          [current.formsPath, current.organization, current.siteId]
            .filter(Boolean)
            .join("/")
        : destination.pathname.replace(/^\/m\//, "/");
    const action = current.hashParams.get("pure") === "1" ? "/apply" : "";
    destination.searchParams.delete("hash");
    destination.hash =
      "/job/" +
      current.jobId +
      action +
      (current.hashParams.size ? "?" + current.hashParams.toString() : "");
    await page.goto(destination.href, { waitUntil: "domcontentloaded" });
  } else if (!current.url.hash) {
    const destination = new URL(current.url.href);
    destination.hash = destination.searchParams.get("hash")!;
    destination.searchParams.delete("hash");
    await page.goto(destination.href, { waitUntil: "domcontentloaded" });
  }

  current = parseMokaJob(page.url());
  if (!current || mokaKey(page.url()) !== identity) {
    return blocked("申请入口已离开原 Moka 岗位");
  }
  const form = () =>
    page
      .locator(
        '[data-nav-id="block-basicInfo"], [data-nav-id="block-uploadInfo"]',
      )
      .filter({ visible: true })
      .first();
  const loginPrompt = () =>
    page.getByText(login, { exact: true }).filter({ visible: true }).first();
  const unavailable = () =>
    page.getByText(stopped).filter({ visible: true }).first();
  const entry = page
    .getByText(entryLabel, { exact: true })
    .filter({ visible: true })
    .first();

  if (current.route === "detail") {
    await entry
      .or(loginPrompt())
      .or(unavailable())
      .or(form())
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {});
    if (
      (await entry.isVisible()) &&
      !(await loginPrompt().isVisible()) &&
      !(await unavailable().isVisible()) &&
      !(await form().isVisible()) &&
      parseMokaJob(page.url())?.route === "detail" &&
      mokaKey(page.url()) === identity
    ) {
      // Moka puts the same application action above and below the job description.
      const detail = page;
      let popup: Page | undefined;
      const opened = (candidate: Page) => {
        popup = candidate;
      };
      detail.on("popup", opened);
      try {
        await entry.click({ timeout: 8000 });
        const deadline = Date.now() + 8000;
        while (
          !popup &&
          Date.now() < deadline &&
          !detail.isClosed() &&
          parseMokaJob(detail.url())?.route === "detail" &&
          !(await loginPrompt().isVisible()) &&
          !(await form().isVisible()) &&
          !(await unavailable().isVisible())
        ) {
          await detail.waitForTimeout(100);
        }
        if (popup) {
          await popup.waitForLoadState("domcontentloaded");
          page = popup;
        }
      } finally {
        detail.off("popup", opened);
      }
    }
  }

  await form()
    .or(loginPrompt())
    .or(unavailable())
    .first()
    .waitFor({ timeout: 4000 })
    .catch(() => {});
  if (mokaKey(page.url()) !== identity)
    return blocked("申请入口已离开原 Moka 岗位");
  if (await unavailable().isVisible()) return blocked("当前 Moka 岗位不可申请");
  if (await loginPrompt().isVisible()) {
    return { page, state: "login_required", reason: "请在 Moka 页面完成登录" };
  }
  if (await form().isVisible()) return { page, state: "form" };
  return blocked("未确认打开 Moka 申请表，请核对页面");
}
