import type { BrowserContext, Page } from "playwright";
import { hash, type Store } from "./store.ts";
import { beisenKey } from "./applications.ts";
import { isMokaUrl } from "./moka-navigation.ts";

function fingerprint(origin: string, id: unknown) {
  if (
    !(typeof id === "string" || typeof id === "number") ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(String(id)) ||
    String(id) === "0"
  )
    return null;
  return hash(JSON.stringify([origin, String(id)]));
}

export function expectedAccount(url: string, id: string) {
  const account = fingerprint(new URL(url).origin, id);
  if (!account) throw Error("需要有效的官网账号 ID");
  return account;
}

const userPath = "/api/Login/GetUserInfoV2";
const historyPath = "/api/Submission/GetAllDeliveryRecord";

function authenticatedUser(origin: string, payload: any) {
  return payload?.Code === 200
    ? fingerprint(origin, payload.Data?.UserId)
    : null;
}

// Bind the account observed on the task page. Never silently switch the task to another account.
export function observeTaskAccount(
  s: Store,
  task: string,
  page: Page,
  raw: string,
) {
  if (!beisenKey(raw)) return;
  const origin = new URL(raw).origin;
  page.on("response", async (response) => {
    if (response.url().split("?")[0] !== origin + userPath || !response.ok())
      return;
    try {
      if (response.frame() !== page.mainFrame()) return;
      const account = authenticatedUser(origin, await response.json());
      if (account) s.applications.observeAccount(task, account);
    } catch {
      /* The task page may already have closed. */
    }
  });
}

export function completedHistoryRecord(payload: any, jobId: string) {
  const groups = payload?.Data?.Finished?.Submissions;
  if (payload?.Code !== 200 || !Array.isArray(groups)) return null;
  for (const group of groups) {
    if (!Array.isArray(group?.Datas)) continue;
    for (const record of group.Datas) {
      if (
        String(record?.JobAdID ?? "") === jobId &&
        [false, 0].includes(record.IsCancel) &&
        !record.IsOtherPortalApply &&
        !record.CancelDate
      )
        return record;
    }
  }
  return null;
}

export async function reconcileHistory(
  s: Store,
  task: string,
  context: BrowserContext,
  suppliedAccount?: string,
) {
  const taskRow = s.db.prepare("select url from tasks where id=?").get(task);
  if (!taskRow) throw Error("任务不存在");
  const existing = s.applications.get(task);
  if (existing) return { task, state: "applied", application: existing };
  const url = new URL(String(taskRow.url));
  const key = beisenKey(url.href);
  const unknown = (reason: string) => {
    const outcome = s.applications.outcome(task);
    return outcome
      ? { task, ...outcome, historyReason: reason }
      : { task, state: "unconfirmed", reason, application: null };
  };
  if (isMokaUrl(url.href))
    return unknown("Moka 暂无可核验的候选人账号与官网历史记录");
  if (!key || url.protocol !== "https:")
    return unknown("当前官网未提供可核验的北森岗位 ID");
  const [, jobId] = JSON.parse(key);
  const bound = s.applications.account(task);
  if (bound === "")
    return unknown("任务窗口观察到多个登录账号，无法确定历史记录的归属");
  const expected = bound ?? suppliedAccount;
  if (!expected)
    return unknown(
      "任务缺少账号依据，请使用 --account 提供该任务的官网 UserId",
    );
  if (bound && suppliedAccount && suppliedAccount !== bound)
    return unknown("提供的账号与任务已绑定的官网账号不匹配");
  const read = async (path: string, method: "GET" | "POST") => {
    const response = await context.request.fetch(url.origin + path, {
      method,
      headers: {
        Accept: "application/json",
        "X-Requested-With": "xmlhttprequest",
        langType: "zh_CN",
      },
      maxRedirects: 0,
      timeout: 8000,
      ...(method === "POST" && { data: {} }),
    });
    try {
      return response.ok() ? await response.json() : null;
    } finally {
      await response.dispose();
    }
  };
  const account = async () =>
    authenticatedUser(url.origin, await read(userPath, "GET"));
  try {
    if ((await account()) !== expected)
      return unknown("当前官网登录账号与任务账号不匹配或登录已失效");
    const history = await read(historyPath, "POST");
    if ((await account()) !== expected)
      return unknown("核对期间官网登录账号发生变化");
    if (!s.applications.bindAccount(task, String(expected)))
      return unknown("任务账号发生变化");
    const record = completedHistoryRecord(history, jobId);
    if (!record) return unknown("官网已完成记录中未核实该岗位");
    const application = s.applications.confirm(task, "website", undefined, {
      kind: "beisen_history",
      summary: "同一官网账号的已完成投递记录与任务岗位 ID 匹配",
    });
    return { task, state: "applied", application };
  } catch {
    return unknown("读取官网账号或投递历史失败");
  }
}
