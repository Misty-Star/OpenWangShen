import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withSmsCode } from "../src/sms-inbox.ts";
import {
  createSmsWebhookServer,
  ensureSmsEnvConfig,
  extractVerificationCode,
} from "../src/sms-server.ts";

function signSmsForwarder(timestamp: string, secret: string): string {
  return createHmac("sha256", Buffer.from(secret, "ascii"))
    .update(Buffer.from(`${timestamp}\n${secret}`, "ascii"))
    .digest("base64");
}

test("extractVerificationCode parses Chinese, fullwidth, leading-zero, and English OTP formats", () => {
  assert.equal(
    extractVerificationCode("【北森】 验证码:012345 （10分钟内有效）"),
    "012345",
  );
  assert.equal(
    extractVerificationCode("【北森】 验证码：「０１２３４５」（10分钟内有效）"),
    "012345",
  );
  assert.equal(
    extractVerificationCode("789012 is your verification code."),
    "789012",
  );
  assert.equal(extractVerificationCode("默认通道连通性测试消息"), null);
});

test("createSmsWebhookServer validates HMAC signatures and integrates with withSmsCode over localhost HTTP", async () => {
  const webhookSecret = "w".repeat(32);
  const queryToken = "q".repeat(32);
  const server = createSmsWebhookServer({
    host: "127.0.0.1",
    port: 0,
    webhookSecret,
    queryToken,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unsigned request -> 401
    const unsigned = await fetch(`${baseUrl}/webhook/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ content: "webhook-check" }),
    });
    assert.equal(unsigned.status, 401);
    assert.deepEqual(await unsigned.json(), {
      error: "invalid_signature_or_timestamp",
    });

    // 2. Wrong Content-Type -> 415
    const wrongType = await fetch(`${baseUrl}/webhook/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(wrongType.status, 415);

    // 3. Unauthorized GET -> 401 with WWW-Authenticate: Bearer
    const unauth = await fetch(`${baseUrl}/api/codes`);
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("www-authenticate"), "Bearer");

    // 4. Signed non-code test message -> 200 stored: false
    const ts1 = String(Date.now());
    const nonCode = await fetch(`${baseUrl}/webhook/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        from: "10690000",
        content: "测试通道连通性",
        timestamp: ts1,
        sign: signSmsForwarder(ts1, webhookSecret),
      }),
    });
    assert.equal(nonCode.status, 200);
    assert.deepEqual(await nonCode.json(), { ok: true, stored: false });

    // 5. End-to-end integration with withSmsCode()
    const receivedCode = await withSmsCode(
      {
        phone: "13800000000",
        url: `${baseUrl}/api/codes`,
        token: queryToken,
      },
      async () => {
        const ts2 = String(Date.now());
        const res = await fetch(`${baseUrl}/webhook/sms`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            from: "+8610698888",
            content: "【北森】您的登录校验码为 048291，请勿泄露。",
            timestamp: ts2,
            sign: signSmsForwarder(ts2, webhookSecret),
          }),
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true, stored: true });
      },
      async (code) => code,
    );
    assert.equal(receivedCode, "048291");

    // 6. Verify /api/codes/latest?from=+8610698888 filter
    const latest = await fetch(
      `${baseUrl}/api/codes/latest?from=${encodeURIComponent("+8610698888")}`,
      { headers: { Authorization: `Bearer ${queryToken}` } },
    );
    assert.equal(latest.status, 200);
    const latestBody = (await latest.json()) as { code: string; from: string };
    assert.equal(latestBody.code, "048291");
    assert.equal(latestBody.from, "+8610698888");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("wangshen sms-serve auto-initializes .env secrets and shuts down cleanly on SIGINT", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "wangshen-sms-serve-"));
  const home = mkdtempSync(join(tmpdir(), "wangshen-sms-home-"));
  const envFile = join(cwd, ".env");

  const config = ensureSmsEnvConfig(envFile, 18787, true);
  assert.equal(config.envUpdated, true);
  assert.equal(config.phoneConfigured, false);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  const envText = readFileSync(envFile, "utf8");
  assert.match(envText, /WEBHOOK_SECRET=[0-9a-f]{64}/);
  assert.match(envText, /QUERY_TOKEN=[0-9a-f]{64}/);
  assert.match(
    envText,
    /WANGSHEN_SMS_WEBHOOK_URL=http:\/\/127\.0\.0\.1:18787\/api\/codes/,
  );

  // Preserves custom existing URL when re-run
  writeFileSync(
    envFile,
    `WEBHOOK_SECRET=${config.webhookSecret}\nQUERY_TOKEN=${config.queryToken}\nWANGSHEN_SMS_WEBHOOK_URL=https://sms.example.com/api/codes\nWANGSHEN_SMS_PHONE=13800138000\n`,
    { mode: 0o600 },
  );
  const second = ensureSmsEnvConfig(envFile, 18787, true);
  assert.equal(second.envUpdated, false);
  assert.equal(second.phoneConfigured, true);

  // Spawn CLI sms-serve on a high test port and verify startup + graceful SIGINT
  const proc = spawn(
    process.execPath,
    [join(process.cwd(), "src/cli.ts"), "sms-serve", "--port", "28789"],
    {
      cwd,
      env: {
        ...process.env,
        WANGSHEN_HOME: home,
        WEBHOOK_SECRET: config.webhookSecret,
        QUERY_TOKEN: config.queryToken,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stderr = "";
  await new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(
      () => rejectReady(new Error(`sms-serve startup timed out: ${stderr}`)),
      8000,
    );
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.includes("127.0.0.1:28789")) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`sms-serve exited early with ${code}: ${stderr}`));
    });
  });

  assert.match(stderr, /adb reverse tcp:28789 tcp:28789/);
  const check = await fetch("http://127.0.0.1:28789/api/codes", {
    headers: { Authorization: `Bearer ${config.queryToken}` },
  });
  assert.equal(check.status, 200);
  assert.deepEqual(await check.json(), []);

  proc.kill("SIGINT");
  const exitCode = await new Promise<number | null>((resolveExit) =>
    proc.once("exit", (code) => resolveExit(code)),
  );
  assert.equal(exitCode, 0);
});
