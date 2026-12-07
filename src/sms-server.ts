import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { parseArgs, parseEnv } from "node:util";

export const DEFAULT_SMS_PORT = 8787;
const TTL_MS = 600 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

const LABEL_SOURCE =
  "(?:验证码|驗證碼|校验码|动态码|verification\\s+code|security\\s+code|one[- ]time\\s+(?:password|code)|OTP)";
const DIGITS_SOURCE = "(?<![0-9])([0-9]{4,8})(?![0-9])";
const CODE_PATTERNS = [
  new RegExp(
    `${LABEL_SOURCE}(?:\\s*(?:为|為|是|is\\b))?[\\s:：=＝【\\[(（「『“"]*${DIGITS_SOURCE}`,
    "i",
  ),
  new RegExp(
    `${DIGITS_SOURCE}\\s+(?:is\\s+your|is\\s+the)\\s+${LABEL_SOURCE}`,
    "i",
  ),
];

function normalizeDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

export function extractVerificationCode(text: string): string | null {
  const normalized = normalizeDigits(text);
  for (const pattern of CODE_PATTERNS) {
    const match = pattern.exec(normalized);
    if (match) return match[1];
  }
  return null;
}

export interface StoredCode {
  from: string;
  code: string;
  forwarded_at: string;
  received_at: string;
  expires_at: string;
}

class CodeStore {
  private entries: Array<{ expiresMono: number; entry: StoredCode }> = [];

  private prune(nowMono: number) {
    while (this.entries.length > 0 && this.entries[0].expiresMono <= nowMono) {
      this.entries.shift();
    }
  }

  add(sender: string, code: string, forwardedMs: number, nowMs = Date.now()) {
    const nowMono = performance.now();
    this.prune(nowMono);
    const entry: StoredCode = {
      from: sender,
      code,
      forwarded_at: new Date(forwardedMs).toISOString(),
      received_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + TTL_MS).toISOString(),
    };
    if (this.entries.length >= 5) {
      this.entries.shift();
    }
    this.entries.push({ expiresMono: nowMono + TTL_MS, entry });
  }

  recent(sender: string | null): StoredCode[] {
    this.prune(performance.now());
    const result: StoredCode[] = [];
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const { entry } = this.entries[i];
      if (sender === null || entry.from === sender) {
        result.push(entry);
      }
    }
    return result;
  }
}

function respondJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  reqPath = "",
) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(body.length),
  };
  if (status === 401 && reqPath.startsWith("/api/")) {
    headers["WWW-Authenticate"] = "Bearer";
  }
  res.writeHead(status, headers);
  res.end(body);
}

function parseStrictBase64(raw: string): Buffer | null {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      decoded,
    )
  ) {
    return null;
  }
  return Buffer.from(decoded, "base64");
}

function validSignature(
  timestamp: string,
  signature: string,
  secret: Buffer,
  nowMs = Date.now(),
): boolean {
  if (!/^[0-9]{13}$/.test(timestamp)) return false;
  if (Math.abs(nowMs - Number(timestamp)) >= MAX_CLOCK_SKEW_MS) return false;
  const supplied = parseStrictBase64(signature);
  if (!supplied) return false;
  const expected = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(timestamp + "\n", "ascii"), secret]))
    .digest();
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

function parseSingleParams(
  raw: string,
  maxFields: number,
): Map<string, string> | null {
  if (!raw) return new Map();
  const parts = raw.split("&");
  if (parts.length > maxFields) return null;
  const map = new Map<string, string>();
  const params = new URLSearchParams(raw);
  let count = 0;
  for (const [key, value] of params.entries()) {
    count++;
    if (count > maxFields || map.has(key)) return null;
    map.set(key, value);
  }
  return map;
}

function readExactBody(
  req: IncomingMessage,
  expectedLength: number,
): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > expectedLength) {
        rejectBody(new Error("body_overflow"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (total !== expectedLength) {
        rejectBody(new Error("incomplete_body"));
        return;
      }
      resolveBody(Buffer.concat(chunks));
    });
    req.on("error", rejectBody);
  });
}

export interface SmsServerOptions {
  host: string;
  port: number;
  webhookSecret: string;
  queryToken: string;
}

export function createSmsWebhookServer(options: SmsServerOptions) {
  if (!TOKEN_PATTERN.test(options.webhookSecret)) {
    throw Error("无效的 WEBHOOK_SECRET：需为 32–128 位字母、数字、下划线或连字符");
  }
  if (!TOKEN_PATTERN.test(options.queryToken)) {
    throw Error("无效的 QUERY_TOKEN：需为 32–128 位字母、数字、下划线或连字符");
  }
  if (options.webhookSecret === options.queryToken) {
    throw Error("无效的密钥配置：WEBHOOK_SECRET 与 QUERY_TOKEN 不能相同");
  }

  const secretBuf = Buffer.from(options.webhookSecret, "ascii");
  const expectedAuth = Buffer.from(`Bearer ${options.queryToken}`, "latin1");
  const store = new CodeStore();

  const server = createServer(async (req, res) => {
    req.socket.setTimeout(5000);
    const reqUrl = req.url ?? "";

    if (req.method === "POST") {
      if (reqUrl !== "/webhook/sms") {
        return respondJson(res, 404, { error: "not_found" }, reqUrl);
      }
      if (req.headers["transfer-encoding"] !== undefined) {
        return respondJson(res, 400, { error: "invalid_body" }, reqUrl);
      }
      const contentType = (req.headers["content-type"] ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (contentType !== "application/x-www-form-urlencoded") {
        return respondJson(
          res,
          415,
          { error: "expected_urlencoded_form" },
          reqUrl,
        );
      }
      const rawLength = req.headers["content-length"];
      if (rawLength === undefined) {
        return respondJson(
          res,
          411,
          { error: "content_length_required" },
          reqUrl,
        );
      }
      if (Array.isArray(rawLength) || !/^[0-9]{1,10}$/.test(rawLength)) {
        return respondJson(res, 400, { error: "invalid_length" }, reqUrl);
      }
      const length = Number(rawLength);
      if (length > MAX_BODY_BYTES) {
        return respondJson(res, 413, { error: "body_too_large" }, reqUrl);
      }

      let rawForm: string;
      try {
        const buf = await readExactBody(req, length);
        rawForm = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        return respondJson(res, 400, { error: "invalid_form" }, reqUrl);
      }

      const form = parseSingleParams(rawForm, 16);
      if (!form) {
        return respondJson(res, 400, { error: "invalid_form" }, reqUrl);
      }
      const sender = form.get("from") ?? "";
      const content = form.get("content") ?? "";
      const timestamp = form.get("timestamp") ?? "";
      const signature = form.get("sign") ?? "";

      if (!validSignature(timestamp, signature, secretBuf)) {
        return respondJson(
          res,
          401,
          { error: "invalid_signature_or_timestamp" },
          reqUrl,
        );
      }
      if (!sender.trim() || sender.length > 128 || !content.trim()) {
        return respondJson(
          res,
          400,
          { error: "invalid_sender_or_content" },
          reqUrl,
        );
      }

      const code = extractVerificationCode(content);
      if (code) {
        store.add(sender, code, Number(timestamp));
        return respondJson(res, 200, { ok: true, stored: true }, reqUrl);
      }
      return respondJson(res, 200, { ok: true, stored: false }, reqUrl);
    }

    if (req.method === "GET") {
      let parsed: URL;
      try {
        parsed = new URL(reqUrl, "http://localhost");
      } catch {
        return respondJson(res, 400, { error: "invalid_url" }, reqUrl);
      }
      if (
        parsed.pathname !== "/api/codes" &&
        parsed.pathname !== "/api/codes/latest"
      ) {
        return respondJson(res, 404, { error: "not_found" }, reqUrl);
      }

      const authHeader = req.headers.authorization;
      const authBuf =
        typeof authHeader === "string"
          ? Buffer.from(authHeader, "latin1")
          : null;
      if (
        !authBuf ||
        authBuf.length !== expectedAuth.length ||
        !timingSafeEqual(authBuf, expectedAuth)
      ) {
        return respondJson(
          res,
          401,
          { error: "unauthorized" },
          parsed.pathname,
        );
      }

      const rawQuery = parsed.search.startsWith("?")
        ? parsed.search.slice(1)
        : "";
      const query = parseSingleParams(rawQuery, 1);
      if (!query) {
        return respondJson(res, 400, { error: "invalid_query" }, reqUrl);
      }
      let senderFilter: string | null = null;
      if (query.size > 0) {
        if (!query.has("from")) {
          return respondJson(res, 400, { error: "invalid_query" }, reqUrl);
        }
        senderFilter = query.get("from") ?? "";
        if (!senderFilter || senderFilter.length > 128) {
          return respondJson(res, 400, { error: "invalid_query" }, reqUrl);
        }
      }

      const entries = store.recent(senderFilter);
      if (parsed.pathname === "/api/codes") {
        return respondJson(res, 200, entries, parsed.pathname);
      }
      if (entries.length === 0) {
        return respondJson(
          res,
          404,
          { error: "no_unexpired_code" },
          parsed.pathname,
        );
      }
      return respondJson(res, 200, entries[0], parsed.pathname);
    }

    return respondJson(res, 405, { error: "method_not_allowed" }, reqUrl);
  });

  server.requestTimeout = 5000;
  return server;
}

function listLanIpv4Addresses(): string[] {
  const result: string[] = [];
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        result.push(net.address);
      }
    }
  }
  return result;
}

export function ensureSmsEnvConfig(
  envPath: string,
  port: number,
  writeDisk: boolean,
): {
  webhookSecret: string;
  queryToken: string;
  phoneConfigured: boolean;
  envUpdated: boolean;
} {
  const fileEnv = existsSync(envPath)
    ? parseEnv(readFileSync(envPath, "utf8"))
    : {};

  let webhookSecret = (
    process.env.WEBHOOK_SECRET ??
    fileEnv.WEBHOOK_SECRET ??
    ""
  ).trim();
  let queryToken = (
    process.env.QUERY_TOKEN ??
    fileEnv.QUERY_TOKEN ??
    ""
  ).trim();
  const phone = (
    process.env.WANGSHEN_SMS_PHONE ??
    fileEnv.WANGSHEN_SMS_PHONE ??
    ""
  ).trim();
  const existingUrl = (
    process.env.WANGSHEN_SMS_WEBHOOK_URL ??
    fileEnv.WANGSHEN_SMS_WEBHOOK_URL ??
    ""
  ).trim();

  const additions: string[] = [];
  if (!webhookSecret) {
    webhookSecret = randomBytes(32).toString("hex");
    additions.push(`WEBHOOK_SECRET=${webhookSecret}`);
  } else if (!TOKEN_PATTERN.test(webhookSecret)) {
    throw Error("无效的 WEBHOOK_SECRET：需为 32–128 位字母、数字、下划线或连字符");
  }
  if (!queryToken || queryToken === webhookSecret) {
    if (queryToken && queryToken === webhookSecret && process.env.QUERY_TOKEN) {
      throw Error("无效的密钥配置：WEBHOOK_SECRET 与 QUERY_TOKEN 不能相同");
    }
    queryToken = randomBytes(32).toString("hex");
    additions.push(`QUERY_TOKEN=${queryToken}`);
  } else if (!TOKEN_PATTERN.test(queryToken)) {
    throw Error("无效的 QUERY_TOKEN：需为 32–128 位字母、数字、下划线或连字符");
  }
  if (!existingUrl) {
    additions.push(
      `WANGSHEN_SMS_WEBHOOK_URL=http://127.0.0.1:${port}/api/codes`,
    );
  }

  let envUpdated = false;
  if (writeDisk && additions.length > 0) {
    const existingContent = existsSync(envPath)
      ? readFileSync(envPath, "utf8")
      : "";
    const prefix =
      existingContent.length > 0 && !existingContent.endsWith("\n")
        ? existingContent + "\n"
        : existingContent;
    const phoneHint =
      !phone && !existingContent.includes("WANGSHEN_SMS_PHONE=")
        ? "# 请取消下一行注释并填入接收北森验证码的手机号：\n# WANGSHEN_SMS_PHONE=13800138000\n"
        : "";
    writeFileSync(
      envPath,
      `${prefix}${phoneHint}${additions.join("\n")}\n`,
      { mode: 0o600 },
    );
    chmodSync(envPath, 0o600);
    envUpdated = true;
  }

  return {
    webhookSecret,
    queryToken,
    phoneConfigured: Boolean(phone),
    envUpdated,
  };
}

export async function runSmsServeCli(args: string[], envPath = ".env") {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: false,
      strict: true,
      options: {
        lan: { type: "boolean" },
        host: { type: "string" },
        port: { type: "string" },
        "no-write-env": { type: "boolean" },
      },
    });
  } catch {
    throw Error(
      "用法：sms-serve [--lan] [--host <IP>] [--port <端口>] [--no-write-env]",
    );
  }

  if (parsed.values.lan && parsed.values.host) {
    throw Error("无效的参数组合：不能同时指定 --lan 与 --host");
  }

  const host = parsed.values.lan
    ? "0.0.0.0"
    : (parsed.values.host?.trim() || process.env.HOST?.trim() || "127.0.0.1");
  const rawPort = parsed.values.port ?? process.env.PORT ?? String(DEFAULT_SMS_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error("无效的端口号，需要 1 到 65535 之间的整数");
  }

  const { webhookSecret, queryToken, phoneConfigured, envUpdated } =
    ensureSmsEnvConfig(envPath, port, !parsed.values["no-write-env"]);

  const server = createSmsWebhookServer({
    host,
    port,
    webhookSecret,
    queryToken,
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      rejectListen(
        new Error(
          err.code === "EADDRINUSE"
            ? `无法监听 ${host}:${port}：端口已被占用，请更换 --port`
            : `无法监听 ${host}:${port}：${err.message}`,
        ),
      );
    });
    server.listen(port, host, () => {
      server.removeAllListeners("error");
      resolveListen();
    });
  });

  const bound = server.address();
  const actualPort =
    typeof bound === "object" && bound ? bound.port : port;
  const lanIps = host === "0.0.0.0" ? listLanIpv4Addresses() : [];

  const lines = [
    `[wangshen sms-serve] 本机短信验证码接收服务已启动（仅内存保留 10 分钟，Ctrl+C 停止）`,
    `  监听地址: http://${host}:${actualPort}`,
    `  本机查询: http://127.0.0.1:${actualPort}/api/codes`,
    ``,
    `  手机 SmsForwarder（短信转发器）Webhook 通道配置：`,
    `  - 请求方式: POST（webParams 留空使用默认表单）`,
    `  - 加签密钥 (Secret): ${webhookSecret}`,
  ];

  if (host === "127.0.0.1" || host === "localhost") {
    lines.push(
      `  - [USB 数据线模式·推荐校园网] 先在电脑执行: adb reverse tcp:${actualPort} tcp:${actualPort}`,
      `    手机 Webhook 地址填: http://127.0.0.1:${actualPort}/webhook/sms`,
      `  - (如需局域网 Wi-Fi / 热点 / Tailscale 直连，请加 --lan 参数重新启动)`,
    );
  } else if (lanIps.length > 0) {
    lines.push(`  - [局域网 / 热点 / Tailscale 直连] 手机 Webhook 地址可填：`);
    for (const ip of lanIps) {
      lines.push(`    http://${ip}:${actualPort}/webhook/sms`);
    }
  } else {
    lines.push(`  - 手机 Webhook 地址: http://${host}:${actualPort}/webhook/sms`);
  }

  if (envUpdated) {
    lines.push(``, `  已自动将密钥与本机查询地址写入当前目录 ${envPath}（权限 0600）。`);
  }
  if (!phoneConfigured) {
    lines.push(
      `  [提示] 尚未检测到 WANGSHEN_SMS_PHONE，请在 ${envPath} 中填入接收验证码的手机号后再启动填表。`,
    );
  }

  console.error(lines.join("\n"));

  await new Promise<void>((resolveStop) => {
    const shutdown = () => {
      server.close(() => resolveStop());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}
