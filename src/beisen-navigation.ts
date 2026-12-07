import type { Page } from "playwright";

export function isLoginPath(url: URL) {
  return /\/(?:login|signin)\/?$/i.test(url.pathname);
}

function isDetail(url: URL) {
  return (
    /\/zpdetail\/\d+\/?$/i.test(url.pathname) ||
    (/\/(?:detail|zwxq)\/?$/i.test(url.pathname) &&
      !!url.searchParams.get("jobAdId"))
  );
}

function isForm(url: URL) {
  return /\/(?:form(?:\/|$)|portal\/resume\/)/i.test(url.pathname);
}

export function jobTarget(raw: string) {
  const initial = new URL(raw);
  if (!isLoginPath(initial)) return initial.href;
  const returnPath =
    initial.searchParams.get("goto") ?? initial.searchParams.get("returnUrl");
  if (!returnPath) return null;
  try {
    const target = new URL(returnPath, initial.origin + "/");
    return target.origin === initial.origin &&
      !target.username &&
      !target.password &&
      (isDetail(target) || isForm(target))
      ? target.href
      : null;
  } catch {
    return null;
  }
}

export function sameJobDetail(target: string, current: string) {
  const job = new URL(target),
    page = new URL(current);
  if (page.origin !== job.origin || !isDetail(page) || !isDetail(job))
    return false;
  const id = job.searchParams.get("jobAdId");
  return id
    ? page.searchParams.get("jobAdId") === id
    : page.pathname === job.pathname;
}

export interface ApplicationSession {
  page: Page;
  target: string | null;
  afterLogin: boolean;
}

const applyLabel = /^(立即投递|现在申请|申请职位|立即申请|申请岗位|投递简历)$/;
const stoppedLabel =
  /当前职位已停止招聘|该职位已下线|该职位已停止招聘|职位已关闭/;

export async function prepareApplication(
  session: ApplicationSession,
): Promise<string | null> {
  const { target } = session;
  if (!target) return "登录链接缺少可确认的原岗位地址";
  let page = session.page;
  const job = new URL(target);
  let current = new URL(page.url());
  if (current.origin !== job.origin) return "页面已离开原岗位的招聘站点";
  if (isLoginPath(current)) return null;
  if (await page.getByText(stoppedLabel).first().isVisible())
    return "当前岗位已停止招聘";

  const requestedJob = job.searchParams.get("jobAdId");
  function differentJob(url: URL) {
    const actual = url.searchParams.get("jobAdId");
    return Boolean(requestedJob && actual && requestedJob !== actual);
  }
  if (session.afterLogin) {
    const alreadyInForm = isForm(current) && !differentJob(current);
    if (
      !alreadyInForm &&
      current.href !== target &&
      !sameJobDetail(target, current.href)
    ) {
      await page.goto(target, { waitUntil: "domcontentloaded" });
      current = new URL(page.url());
      if (current.origin !== job.origin) return "返回原岗位时离开了招聘站点";
    }
    session.afterLogin = false;
  }

  if (differentJob(current)) return "当前页面的岗位与原岗位不匹配";
  if (!sameJobDetail(target, current.href)) return null;
  const entry = page
    .getByText(applyLabel, { exact: true })
    .filter({ visible: true });
  const stopped = page.getByText(stoppedLabel).first();
  await entry
    .or(stopped)
    .first()
    .waitFor({ timeout: 8000 })
    .catch(() => {});
  if (await stopped.isVisible()) return "当前岗位已停止招聘";
  if (!sameJobDetail(target, page.url())) return "当前页面已离开原岗位详情";
  if ((await entry.count()) !== 1)
    return "未找到唯一的岗位申请入口，请在详情页核对";
  // Only a confirmed job detail can take this action. A final form may use the same label.
  const before = page.url();
  let popup: Page | undefined;
  const opened = (newPage: Page) => {
    popup = newPage;
  };
  const detailPage = page;
  detailPage.on("popup", opened);
  try {
    await entry.click();
    const deadline = Date.now() + 5000;
    while (
      Date.now() < deadline &&
      !popup &&
      page.url() === before &&
      (await entry.isVisible())
    ) {
      await page.waitForTimeout(100);
    }
    if (popup) {
      session.page = page = popup;
      await page.waitForLoadState("domcontentloaded");
    }
    if (page.url() === before && (await entry.isVisible()))
      return "申请入口未确认打开，请核对页面";
    const arrived = new URL(page.url());
    if (arrived.origin !== job.origin) return "申请入口已离开原岗位的招聘站点";
    if (differentJob(arrived)) return "申请表的岗位与原岗位不匹配";
    return null;
  } finally {
    detailPage.off("popup", opened);
  }
}
