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

test("Moka form worker binds a new education row and rescans replaced controls", async () => {
  const home = await mkdtemp(join(tmpdir(), "wangshen-moka-worker-"));
  const item = (label: string, control: string, required = false) =>
    `<div class="apply-field-x">
      <div class="title-x">${required ? '<span class="required-asterisk-x"></span>' : ""}${label}</div>
      <div class="ctrl-x">${control}</div>
    </div>`;
  const school = (value = "") =>
    `<div class="apply-fields-x">${item("学校名称", `<input value="${value}">`, true)}
      ${item("专业名称", "<input>", true)}</div>`;
  const server = createServer((_, response) => {
    response.setHeader("Content-Type", "text/html;charset=utf-8");
    response.end(`<input placeholder="搜索职位关键词">
      <main class="apply-blocks-x">
        <div class="blockTitle-x"><span class="text-x">个人信息</span></div>
        <div class="apply-fields-x">
          ${item("姓名", "<input>", true)}
          ${item("邮箱", "<input>", true)}
        </div>
        <div data-nav-id="block-educationInfo">
          <div class="blockTitle-x"><span class="text-x">教育背景</span><button><span>添加</span></button></div>
          <div id="educations">${school("甲大学")}</div>
        </div>
      </main>
      <template id="row">${school()}</template>
      <button type="button" id="preview">预览并提交</button>
      <script>
        document.querySelector("button").onclick = () => {
          const rows = document.querySelector("#educations");
          rows.prepend(document.querySelector("#row").content.cloneNode(true));
        };
        document.querySelector(".apply-fields-x input").addEventListener("input", function () {
          const next = this.closest(".apply-field-x").nextElementSibling.querySelector("input");
          next.replaceWith(next.cloneNode());
        }, { once: true });
        document.querySelector("#preview").onclick = () => {
          document.body.textContent = "预览按钮被点击";
        };
      </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const run = async (args: string[], input?: unknown) => {
    const child = promisify(execFile)(
      process.execPath,
      ["src/cli.ts", ...args],
      {
        env: { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" },
      },
    );
    child.child.stdin?.end(
      input === undefined ? undefined : JSON.stringify(input),
    );
    return JSON.parse((await child).stdout);
  };
  const confirmed = (value: string) => ({ value, confirmation: value });
  let id: string | undefined;
  try {
    const profile = await run(["records", "apply", "--stdin"], {
      requestId: "moka-worker-test",
      records: [
        { kind: "person", fields: { name: confirmed("示例姓名") } },
        {
          kind: "education",
          fields: { school: confirmed("甲大学"), major: confirmed("专业甲") },
        },
        {
          kind: "education",
          fields: { school: confirmed("乙大学"), major: confirmed("专业乙") },
        },
      ],
    });
    const first = await run([
      "fill",
      "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    ]);
    id = first.id;
    assert.equal(first.state, "needs_input");
    assert.deepEqual(first.requiredFields, { total: 4, remaining: 1 });
    assert.equal(first.gaps.length, 1);
    assert.equal(first.gaps[0].label, "邮箱");
    const difference = first.recordDifferences.find(
      (row: any) => row.section === "教育背景",
    );
    assert.equal(difference.canAdd, true);
    assert.equal(
      difference.candidates.find((row: any) => row.recordId === profile.ids[2])
        .status,
      "missing",
    );
    const next = await run(["resume", id!, "--stdin"], {
      answers: [{ id: first.gaps[0].id, value: "candidate@example.test" }],
      addRows: [{ section: "教育背景", recordId: profile.ids[2] }],
    });
    assert.equal(next.state, "ready_for_review", JSON.stringify(next));
    assert.deepEqual(next.requiredFields, { total: 6, remaining: 0 });
    const repeated = await run(["resume", id!]);
    assert.equal(repeated.state, "ready_for_review");
    const fields = await run(["fields", id!]);
    const education = fields.sections.find(
      (section: any) => section.section === "教育背景",
    );
    assert.deepEqual(
      education.rows.map((row: any) =>
        row.fields.map((field: any) => field.value),
      ),
      [
        ["乙大学", "专业乙"],
        ["甲大学", "专业甲"],
      ],
    );
  } finally {
    if (id) await run(["close", id]);
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
