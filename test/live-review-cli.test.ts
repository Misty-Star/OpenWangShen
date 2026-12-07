import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("review --live observes a manually opened preview without resuming the form", async () => {
  const home = await mkdtemp(join(tmpdir(), "wangshen-live-review-"));
  let showPreview = false;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/stage") return res.end(showPreview ? "preview" : "draft");
    res.setHeader("Content-Type", "text/html;charset=utf-8");
    res.end(`<main><fieldset><legend>求职意向</legend>
      <label>期望月薪<input value="10000"></label>
      <label>备注<input required></label></fieldset></main>
      <template><h1>申请预览</h1><h2>求职意向</h2>
      <dl><dt>期望月薪</dt><dd>15000</dd></dl></template>
      <script>const timer = setInterval(async () => {
        if (await (await fetch("/stage")).text() === "preview") {
          clearInterval(timer);
          document.querySelector("main").replaceChildren(document.querySelector("template").content.cloneNode(true));
        }
      }, 40);</script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" };
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ["src/cli.ts", ...args], {
          env,
        })
      ).stdout,
    );
  let id;
  try {
    const result = await run(
      "fill",
      "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    );
    id = result.id;
    assert.equal(result.state, "needs_input");
    await assert.rejects(run("review", id, "--live"), /预览/);
    showPreview = true;
    const live = await run("review", id, "--live");
    assert.equal(live.previewSource, "website");
    assert.equal(live.status, "differences");
    const salary = live.fields.find((f) => f.key === "monthly_salary");
    assert.ok(salary.issues.includes("draft_preview_mismatch"));
    assert.equal(salary.draft[0].value, "10000");
    assert.equal(salary.preview[0].value, "15000");
    assert.deepEqual(await run("review", id), live);
    assert.equal((await run("status", id)).state, "needs_input");
  } finally {
    try {
      if (id) await run("close", id);
    } finally {
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  }
});
