import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("fill reports a closed Beisen job without scanning it as an empty form", async () => {
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html;charset=utf-8");
    res.end("<p>当前职位已停止招聘，去看看其他机会吧</p>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const home = await mkdtemp(join(tmpdir(), "wangshen-expired-"));
  const env = {
    ...process.env,
    WANGSHEN_HOME: home,
    WANGSHEN_HEADLESS: "1",
    WANGSHEN_OTP_ORIGIN: origin,
  };
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [import.meta.dirname + "/../src/cli.ts", ...args],
          { cwd: home, env },
        )
      ).stdout,
    );
  let id;
  try {
    const result = await run("fill", origin + "/campus/detail?jobAdId=closed");
    id = result.id;
    assert.equal(result.state, "needs_review");
    assert.match(result.reason, /停止招聘/);
  } finally {
    if (id) await run("close", id);
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("legacy OTP command can still log in from a direct /login URL with no return parameters", async () => {
  const { writeFile } = await import("node:fs/promises");
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html;charset=utf-8");
    res.end(
      req.url === "/preview"
        ? "<h1>申请预览</h1>"
        : "<label>短信验证码<input></label><button onclick=\"this.disabled=true\">获取验证码</button><button onclick=\"if(document.querySelector('input').value==='001234')location.href='/preview'\">登录</button>",
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const home = await mkdtemp(join(tmpdir(), "wangshen-legacy-login-"));
  const helper = join(home, "otp");
  await writeFile(helper, "#!/bin/sh\ncat >/dev/null\nprintf 001234\n", {
    mode: 0o700,
  });
  const env = {
    ...process.env,
    WANGSHEN_OTP_COMMAND: helper,
    WANGSHEN_OTP_ORIGIN: origin,
    WANGSHEN_HOME: home,
    WANGSHEN_HEADLESS: "1",
  };
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [import.meta.dirname + "/../src/cli.ts", ...args],
          { cwd: home, env },
        )
      ).stdout,
    );
  let id;
  try {
    const result = await run("fill", origin + "/login");
    id = result.id;
    assert.equal(result.state, "ready_for_review", result.reason);
  } finally {
    if (id) await run("close", id);
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
