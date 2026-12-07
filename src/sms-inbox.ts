import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

export interface SmsConfig {
  phone: string;
  url: string;
  token: string;
  signal?: AbortSignal;
}

export class SmsInboxError extends Error {}

function inboxUrl(input: string): URL {
  const url = URL.parse(input);
  const local =
    url && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    !url ||
    url.username ||
    url.password ||
    !(url.protocol === "https:" || (local && url.protocol === "http:"))
  ) {
    throw new SmsInboxError("短信查询地址无效，需要 HTTPS 或本机地址");
  }
  return url;
}

function checkCancellation(signal?: AbortSignal) {
  if (signal?.aborted) throw new SmsInboxError("短信登录已中止");
}

async function pause(ms: number, signal?: AbortSignal) {
  await sleep(ms, undefined, { signal }).catch(() => checkCancellation(signal));
}

// Each inbox has its own SQLite lock. The OS releases it when the worker dies.
// Nothing is inserted into this database, including phone numbers or codes.
async function lockInbox(
  url: URL,
  signal?: AbortSignal,
): Promise<DatabaseSync> {
  const directory = join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "wangshen",
    "sms-locks",
  );
  const key = createHash("sha256")
    .update(url.origin + url.pathname)
    .digest("hex");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, key + ".sqlite"));
  const deadline = Date.now() + 360_000;
  try {
    while (true) {
      checkCancellation(signal);
      try {
        db.exec("BEGIN IMMEDIATE");
        return db;
      } catch (err) {
        if ((err as { errcode?: number }).errcode !== 5) throw err; // SQLITE_BUSY
        if (Date.now() >= deadline)
          throw new SmsInboxError("等待其他任务完成短信登录超时");
        await pause(200, signal);
      }
    }
  } catch (err) {
    db.close();
    throw err;
  }
}

interface Message {
  from: string;
  code: string;
  received_at: string;
  expires_at: string;
  forwarded_at?: string;
}

function validMessage(row: Message) {
  return (
    row &&
    typeof row.from === "string" &&
    typeof row.code === "string" &&
    /^\d{4,8}$/.test(row.code) &&
    typeof row.received_at === "string" &&
    Number.isFinite(Date.parse(row.received_at)) &&
    typeof row.expires_at === "string" &&
    Number.isFinite(Date.parse(row.expires_at)) &&
    (row.forwarded_at === undefined ||
      (typeof row.forwarded_at === "string" &&
        Number.isFinite(Date.parse(row.forwarded_at))))
  );
}

function identity(row: Message) {
  return JSON.stringify([row.from, row.code, row.received_at]);
}

async function query(
  url: URL,
  config: SmsConfig,
  timeout: number,
): Promise<Message[]> {
  const timer = AbortSignal.timeout(timeout);
  const signal = config.signal
    ? AbortSignal.any([config.signal, timer])
    : timer;
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + config.token },
      signal,
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403)
      throw new SmsInboxError("短信服务鉴权失败，请检查 QUERY_TOKEN");
    if (!response.ok)
      throw new SmsInboxError("短信服务查询失败，请检查查询地址和服务状态");
    const entries: unknown = await response.json();
    if (!Array.isArray(entries) || !entries.every(validMessage))
      throw new SmsInboxError(
        "短信查询结果格式有误，需要 /api/codes 返回的验证码列表",
      );
    return entries;
  } catch (err) {
    checkCancellation(config.signal);
    if (err instanceof SmsInboxError) throw err;
    if (timer.aborted) throw new SmsInboxError("短信服务查询超时");
    throw new SmsInboxError("短信服务查询失败，请检查查询地址和响应格式");
  }
}

export async function withSmsCode<T>(
  config: SmsConfig,
  send: () => Promise<void>,
  login: (code: string) => Promise<T>,
  checkWhileWaiting?: () => Promise<void>,
): Promise<T> {
  const url = inboxUrl(config.url);
  let lock: DatabaseSync;
  try {
    lock = await lockInbox(url, config.signal);
  } catch (err) {
    if (err instanceof SmsInboxError) throw err;
    throw new SmsInboxError("无法锁定本地短信收件箱");
  }
  try {
    const baseline = new Set((await query(url, config, 10_000)).map(identity));
    checkCancellation(config.signal);
    const since = Date.now();
    const deadline = since + 180_000;
    await send();
    while (Date.now() < deadline) {
      await checkWhileWaiting?.();
      const rows = await query(
        url,
        config,
        Math.max(1, Math.min(10_000, deadline - Date.now())),
      );
      const now = Date.now();
      const fresh = rows.filter(
        (row) =>
          !baseline.has(identity(row)) &&
          (row.forwarded_at === undefined ||
            Date.parse(row.forwarded_at) >= since) &&
          Date.parse(row.received_at) >= since &&
          Date.parse(row.received_at) <= now &&
          Date.parse(row.expires_at) > now,
      );
      if (fresh.length > 1)
        throw new SmsInboxError("收到多条新验证码，请在浏览器中核对");
      if (fresh.length === 1 && now < deadline) {
        checkCancellation(config.signal);
        return await login(fresh[0].code);
      }
      await pause(Math.max(0, Math.min(2_000, deadline - now)), config.signal);
    }
    throw new SmsInboxError("等待本次短信验证码超时");
  } finally {
    lock.close();
  }
}
