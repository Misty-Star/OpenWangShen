import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  checkBeisenUpload,
  readBeisenFileNames,
} from "../src/beisen-upload.ts";

test("CLI uploads registered files to a Beisen attachment list and retries only a missing card", async () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-uploader-"));
  const received: { name: string; body: string }[] = [];
  const html = `<!doctype html><meta charset="utf-8">
    <div class="form-root"><section><h2>附件</h2><div class="ux-standard-form">
    <div class="form-item"><div class="form-item__title"><b class="form-item__required">*</b><label class="form-item__text">附件</label></div>
    <div class="form-item__control"><div class="file-uploader__wrapper">
    <div class="file-uploader__button"><span>上传文件</span></div><div class="file-uploader__placeholder"></div>
    <input type="file" multiple hidden><div class="file-uploader__list-view"></div>
    </div></div></div></div></section></div>
    <script>
    const input = document.querySelector('input');
    input.onchange = async () => {
      const files = Array.from(input.files);
      input.value = '';
      for (const file of files) {
        const res = await fetch('/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
        const card = document.createElement('div');
        if (!res.ok) card.dataset.status = 'failed';
        card.innerHTML = '<i class="file-card-type"></i><div><span></span></div>';
        card.querySelector('span').textContent = file.name;
        document.querySelector('.file-uploader__list-view').append(card);
      }
    };
    </script>`;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/upload" && req.method === "POST") {
      const name = url.searchParams.get("name")!;
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const fail =
        name === "certificate.pdf" && !received.some((f) => f.name === name);
      received.push({ name, body: Buffer.concat(chunks).toString() });
      res.writeHead(fail ? 503 : 200).end();
    } else {
      res
        .writeHead(200, { "content-type": "text/html;charset=utf-8" })
        .end(html);
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const cli = (args: string[], input?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const p = execFile(
        process.execPath,
        ["src/cli.ts", ...args],
        {
          env: { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" },
        },
        (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout))),
      );
      p.stdin!.end(input === undefined ? undefined : JSON.stringify(input));
    });
  let task: string | undefined;
  try {
    const names = ["transcript.pdf", "certificate.pdf"];
    const paths = names.map((name) => join(home, name));
    paths.forEach((path, i) =>
      writeFileSync(path, "test content for " + names[i]),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const first = await cli(["fill", `http://127.0.0.1:${address.port}/`]);
    task = first.id;
    const [gap] = first.gaps;
    assert.equal(gap.type, "file");
    assert.equal(gap.reasonCode, "attachment_required");
    assert.equal(gap.multiple, true);
    assert.ok(!gap.manual);
    const answers = { answers: [{ id: gap.id, value: paths }] };
    await cli(["attachment", "add", paths[0]]);
    await assert.rejects(cli(["resume", first.id, "--stdin"], answers));
    assert.equal(received.length, 0);
    await cli(["attachment", "add", paths[1]]);
    const partial = await cli(["resume", first.id, "--stdin"], answers);
    assert.equal(partial.state, "needs_input");
    assert.equal(partial.requiredFields.remaining, 1);
    assert.equal(partial.gaps[0].id, gap.id);
    const complete = await cli(["resume", first.id]);
    assert.equal(complete.state, "ready_for_review", JSON.stringify(complete));
    assert.deepEqual(complete.requiredFields, { total: 1, remaining: 0 });
    assert.deepEqual(complete.gaps, []);
    assert.equal((await cli(["resume", first.id])).state, "ready_for_review");
    assert.deepEqual(
      received,
      [...names, names[1]].map((name) => ({
        name,
        body: "test content for " + name,
      })),
    );
  } finally {
    try {
      if (task) await cli(["close", task]);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test("duplicate basenames, previous failures and pending Beisen cards are distinguished on retry", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    const path = fileURLToPath(import.meta.url);
    const name = "beisen-upload-session.test.ts";
    await page.setContent(`<div class="file-uploader__wrapper"><input type="file" multiple hidden>
      <div class="file-uploader__list-view"><div data-status="failed"><i class="file-card-type"></i><span>${name}</span></div></div></div>`);
    const wrapper = page.locator(".file-uploader__wrapper");
    await page.evaluate(() => {
      document.querySelector("input")!.onchange = function () {
        const copy = document
          .querySelector<HTMLElement>('[data-status="failed"]')!
          .cloneNode(true) as HTMLElement;
        copy.dataset.status = "uploading";
        document.querySelector(".file-uploader__list-view")!.append(copy);
        setTimeout(() => {
          copy.dataset.status = "done";
        }, 200);
      };
    });
    assert.match(
      (await checkBeisenUpload(wrapper, [path, join("/other", name)], true))
        ?.reason ?? "",
      /同名/,
    );
    assert.equal(await checkBeisenUpload(wrapper, [path], true), undefined);
    assert.equal(await wrapper.locator('[data-status="done"]').count(), 1);
    await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>('[data-status="done"]')!;
      card.dataset.status = "uploading";
      setTimeout(() => {
        card.dataset.status = "done";
      }, 200);
    });
    assert.equal(await checkBeisenUpload(wrapper, [path], true), undefined);
    assert.equal(
      await wrapper.locator(".file-uploader__list-view > *").count(),
      2,
    );
  } finally {
    await browser.close();
  }
});

test("portrait attempts survive a remount and only an owned server preview confirms the upload", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const db = new DatabaseSync(":memory:");
  try {
    const page = await browser.newPage();
    const path = fileURLToPath(import.meta.url);
    const name = "beisen-upload-session.test.ts";
    const preview = "https://images.example.test/avatar.svg";
    await page.route(preview, (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
      }),
    );
    await page.setContent(`
      <div class="file-uploader__wrapper" id="other"><div class="file-uploader__list-view">
        <div><img src="${preview}"><span>${name}</span></div>
      </div></div>
      <div class="file-uploader__wrapper" id="portrait">
        <input type="file" hidden>
        <div class="file-uploader__list-view"></div>
      </div>`);
    let uploads = 0;
    await page.exposeFunction("recordUpload", () => {
      uploads++;
      const attempts = db
        .prepare("select task, field, filename from beisen_upload_attempts")
        .all();
      return attempts.some(
        (row) =>
          row.task === "apply" &&
          row.field === "portrait" &&
          row.filename === name,
      );
    });
    await page.evaluate((name) => {
      const mount = () => {
        const input =
          document.querySelector<HTMLInputElement>("#portrait input")!;
        input.onchange = async () => {
          const recorded = await (window as any).recordUpload();
          document.querySelector("#portrait")!.outerHTML = `
            <div id="portrait" class="file-uploader__wrapper" data-recorded="${recorded}">
              <input type="file" hidden><div class="file-uploader__list-view">
                <div data-status="uploading"><span>${name}</span></div>
              </div>
            </div>`;
          mount();
        };
      };
      mount();
    }, name);
    const wrapper = page.locator("#portrait");
    const attempt = { db, task: "apply", field: "portrait" };
    const first = checkBeisenUpload(wrapper, [path], false, attempt);
    await wrapper.locator('[data-status="uploading"]').waitFor();
    assert.equal(await wrapper.getAttribute("data-recorded"), "true");
    assert.equal(await readBeisenFileNames(wrapper), null);
    const pending = await checkBeisenUpload(wrapper, [path], false, attempt);
    assert.match(pending?.reason ?? "", /仍在上传/);
    await wrapper
      .locator(".file-uploader__list-view")
      .evaluate((list) => list.replaceChildren());
    const unknown = await checkBeisenUpload(wrapper, [path], false, attempt);
    assert.match(unknown?.reason ?? "", /尚未确认/);
    assert.equal(uploads, 1);
    await wrapper.locator(".file-uploader__list-view").evaluate(
      (list, { name, preview }) => {
        list.innerHTML = `<div><img src="${preview}"><span>${name}</span></div>`;
      },
      { name, preview },
    );
    await wrapper
      .locator("img")
      .evaluate((img: HTMLImageElement) => img.decode());
    assert.equal(await first, undefined);
    assert.equal(
      await checkBeisenUpload(wrapper, [path], false, attempt),
      undefined,
    );
    assert.deepEqual(await readBeisenFileNames(wrapper), [name]);
    assert.equal(uploads, 1);
  } finally {
    db.close();
    await browser.close();
  }
});
