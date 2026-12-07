import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";

test("a user submits from needs_input and finds the receipt in subsequent searches", async () => {
  const home = await mkdtemp(join(tmpdir(), "wangshen-receipt-"));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      req.url?.startsWith("/receipt")
        ? "<h1>投递成功</h1>"
        : '<form action="/receipt"><label>电子邮箱<input type="email" required></label><button type="submit">提交申请</button></form>',
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/form";
  const job = {
    jobId: "123",
    sourceType: "campus",
    jobTitle: "后端",
    companyName: "示例公司",
    applyFormUrl: url,
  };
  const mockFetch = `globalThis.fetch = async url => Response.json({code:200, data:
    url.endsWith("/getDetail") ? ${JSON.stringify(job)} : {list:[${JSON.stringify(job)}],totalCount:1}});`;
  await writeFile(
    join(home, "zhiwukong-session.json"),
    JSON.stringify({ at: "fixture", userId: 1 }),
  );

  // Allow the test to act as the user in the CLI's own browser.
  const wrapper = join(home, "test-chromium");
  await writeFile(
    wrapper,
    '#!/bin/sh\nexec "$TEST_BROWSER" --remote-debugging-port=0 "$@"\n',
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    WANGSHEN_HOME: home,
    WANGSHEN_HEADLESS: "1",
    WANGSHEN_CHROMIUM: wrapper,
    TEST_BROWSER: process.env.WANGSHEN_CHROMIUM || chromium.executablePath(),
  };
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [
            "--import",
            "data:text/javascript," + encodeURIComponent(mockFetch),
            "src/cli.ts",
            ...args,
          ],
          { env, timeout: 30000 },
        )
      ).stdout,
    );

  let task;
  let browser;
  try {
    const [selected] = (await run("jobs", "search", "后端")).jobs;
    assert.equal(selected.application, null);
    const first = await run(
      "jobs",
      "fill",
      selected.jobId,
      selected.sourceType,
    );
    task = first.id;
    assert.equal(first.state, "needs_input", JSON.stringify(first));
    assert.equal(first.application, null);
    const [port] = (
      await readFile(join(home, "browser", "DevToolsActivePort"), "utf8")
    ).split("\n");
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    const page = browser
      .contexts()[0]
      .pages()
      .find((p) => p.url() === url)!;
    await page.getByLabel("电子邮箱").fill("user@example.test");
    await page.getByRole("button", { name: "提交申请" }).click();

    const deadline = Date.now() + 10000;
    let result = await run("status", task);
    while (!result.application && Date.now() < deadline) {
      await wait(100);
      result = await run("status", task);
    }
    assert.equal(result.application?.source, "website");
    assert.equal(result.application?.taskId, task);
    assert.equal((await run("close", task)).application.taskId, task);
    assert.equal((await run("resume", task, "--stdin")).closed, true);
    const [entry] = await run("applications", "list");
    assert.equal(entry.companyName, job.companyName);
    assert.equal(entry.title, job.jobTitle);
    const [marked] = (await run("jobs", "search", "后端")).jobs;
    assert.equal(marked.application.taskId, task);
    const filtered = await run("jobs", "search", "后端", "--exclude-applied");
    assert.deepEqual(filtered.jobs, []);
    assert.equal(filtered.excludedAppliedCount, 1);
  } finally {
    try {
      if (task) await run("close", task);
    } finally {
      await browser?.close().catch(() => {});
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  }
});
