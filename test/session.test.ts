import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
test("CLI logs into fixture, resolves missing answer, verifies preview and closes browser", async () => {
  const server = createServer((req, res) => {
    const pages = {
      "/": "<label>短信验证码<input></label><button onclick=\"this.disabled=true\">获取验证码</button><button onclick=\"if(document.querySelector('input').value==='123456')location.href='/form'\">登录</button>",
      "/form":
        "<label>电子邮箱<input></label><button onclick=\"sessionStorage.v=document.querySelector('input').value;location.href='/preview'\">预览</button>",
      "/preview":
        '<h1>申请预览</h1><output></output><script>document.querySelector("output").textContent=sessionStorage.v</script><button>提交申请</button>',
    };
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(pages[req.url] || "");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port;
  const home = mkdtempSync(join(tmpdir(), "wangshen-session-")),
    helper = join(home, "otp");
  const store = new Store(join(home, "materials.sqlite"));
  store.profile.create("person");
  store.db.close();
  writeFileSync(helper, '#!/bin/sh\nread request || true\nprintf "123456"\n', {
    mode: 0o700,
  });
  const env = {
    ...process.env,
    WANGSHEN_HOME: home,
    WANGSHEN_HEADLESS: "1",
    WANGSHEN_OTP_ORIGIN: url,
    WANGSHEN_OTP_COMMAND: helper,
  };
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
    const r = await run("fill", url);
    id = r.id;
    assert.equal(r.state, "needs_input", JSON.stringify(r));
    const gaps = await run("gaps", id);
    assert.deepEqual(gaps, r.gaps);
    assert.equal(gaps[0].fieldKey, "email");
    assert.equal(gaps[0].reasonCode, "value_missing");
    assert.equal((await run("status", id)).gaps[0].reasonCode, "value_missing");
    const resolving = new Promise<void>((ok, no) => {
      const p = execFile(
        process.execPath,
        ["src/cli.ts", "resolve", id, gaps[0].id, "--stdin"],
        { env },
        (e) => (e ? no(e) : ok()),
      );
      p.stdin.end(JSON.stringify({ value: "user@example.test", scope: "task" }));
    });
    await resolving;
    assert.equal((await run("resume", id)).state, "ready_for_review");
  } finally {
    if (id) await run("close", id);
    server.close();
  }
});

test("batch resume fills the original form and reuses only the cited profile answer", async () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-rounds-"));
  const store = new Store(join(home, "materials.sqlite"));
  const school = store.profile.create("education");
  store.db.close();
  const field = (label: string, value: string) =>
    `<div class="form-item"><div class="form-item__title"><span class="form-item__required">*</span><span class="form-item__text">${label}</span></div><select><option value="" disabled selected>请选择</option><option>${value}</option></select></div>`;
  const html = `<div class="form-root"><section><h2>投递意向</h2><div class="ux-standard-form">${field("意向工作地点", "广州")}</div></section><section><h2>教育经历</h2><div class="ux-standard-form">${field("学习形式", "全日制")}</div></section></div>`;
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(html);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = "http://127.0.0.1:" + server.address().port;
  const env = { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" };
  const run = (args: string[], input?: unknown) => new Promise<any>((done, reject) => {
    const proc = execFile(process.execPath, ["src/cli.ts", ...args], { env }, (err, stdout) => {
      if (err) reject(err);
      else done(JSON.parse(stdout));
    });
    proc.stdin.end(input === undefined ? undefined : JSON.stringify(input));
  });
  let task;
  try {
    const first = await run(["fill", url + "/one"]);
    task = first.id;
    const [city, study] = first.gaps;
    assert.deepEqual(city.options, ["广州"]);
    assert.equal(city.optionsStatus, "complete");
    await assert.rejects(run(["resume", task, "--stdin"], {
      answers: [{ id: city.id, value: "广州" }, { id: "expired-field", value: "X" }],
    }), /expired-field/);
    assert.deepEqual(await run(["gaps", task]), first.gaps);
    const next = await run(["resume", task, "--stdin"], {
      answers: [
        { id: city.id, value: "广州" },
        { id: study.id, value: "全日制", scope: "fact", confirmation: "我的学习形式是全日制。" },
      ],
    });
    assert.equal(next.id, task);
    assert.equal(next.state, "ready_for_review", JSON.stringify(next));
    assert.deepEqual(next.gaps, []);
    await run(["close", task]);
    const other = await run(["fill", url + "/two"]);
    task = other.id;
    assert.deepEqual(other.gaps.map((g) => g.label), ["意向工作地点"]);
    assert.equal((await run(["records", "show", school])).fields["学习形式"], "全日制");
  } finally {
    try {
      if (task) await run(["close", task]);
    } finally {
      server.close();
    }
  }
});
