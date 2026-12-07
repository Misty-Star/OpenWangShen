import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import {
  annotateBeisen,
  operateBeisen,
  readBeisenValue,
} from "../src/beisen.ts";
import { drive } from "../src/browser.ts";
import {
  checkBeisenJobPreflight,
  filterLiveBeisenJobs,
} from "../src/job-preflight.ts";
import { resolveGap } from "../src/material.ts";
import { upgradeProfile } from "../src/profile-migration.ts";
import {
  queueAddRows,
  recordCandidates,
  reconcileRecords,
} from "../src/repeatable-records.ts";
import { Store } from "../src/store.ts";

const confirmed = (value: string) => ({ value, confirmation: value });

test("P1: project 职务 alias, skill-as-label lookup, and v5 profile upgrade", () => {
  const s = new Store(":memory:");
  try {
    const [projId] = s.profile.apply({
      requestId: "proj-role",
      records: [
        {
          kind: "project",
          fields: {
            name: confirmed("Agent 平台"),
            职务: confirmed("独立开发者"),
          },
        },
      ],
    }).ids;
    assert.deepEqual(
      s.lookup("https://navinfo.zhiye.com", "项目经历", projId, "职务"),
      [{ value: "独立开发者" }],
    );
    assert.deepEqual(
      s.lookup("https://navinfo.zhiye.com", "项目经历", projId, "担任职务"),
      [{ value: "独立开发者" }],
    );

    // Simulate legacy raw '技能' and '专业技能' records before user_version=5
    s.db
      .prepare(
        "insert into records(id,kind,sort_order,archived) values(?,?,?,0)",
      )
      .run("s1", "技能", 1);
    s.profile.write("s1", "技能名称", '"PyTorch"', undefined, true);
    s.profile.write("s1", "熟练程度", '"了解"', undefined, true);

    s.db
      .prepare(
        "insert into records(id,kind,sort_order,archived) values(?,?,?,0)",
      )
      .run("s2", "技能", 2);
    s.profile.write("s2", "技能名称", '"Docker"', undefined, true);
    s.profile.write("s2", "技能掌握程度", '"了解"', undefined, true);

    s.db
      .prepare(
        "insert into records(id,kind,sort_order,archived) values(?,?,?,0)",
      )
      .run("s3", "专业技能", 1);
    s.profile.write("s3", "技能类型", '"计算机／IT"', undefined, true);
    s.profile.write("s3", "技能掌握程度", '"精通"', undefined, true);

    s.db.exec("pragma user_version=4");
    upgradeProfile(s.profile);

    const skills = s.profile.list("skill");
    assert.deepEqual(
      skills.map((r) => r.id),
      ["s1", "s2", "s3"],
    );

    // Skill-as-field-label matrix (e.g., iflytek)
    assert.deepEqual(
      s.matchField("https://iflytek.zhiye.com", "专业技能", "", "PyTorch")
        .values,
      [{ value: "了解" }],
    );
    assert.deepEqual(
      s.matchField(
        "https://iflytek.zhiye.com",
        "技能",
        "",
        "Docker / Kubernetes",
      ).values,
      [{ value: "了解" }],
    );
  } finally {
    s.db.close();
  }
});

test("P1: skill multi-row auto-expansion respects cap, binds prefilled row, and tolerates silent max-row limit", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  const s = new Store(":memory:");
  const prevCap = process.env.WANGSHEN_MAX_SKILL_ROWS;
  process.env.WANGSHEN_MAX_SKILL_ROWS = "4";
  try {
    s.profile.apply({
      requestId: "skills",
      records: [
        ["RAG", "熟练"],
        ["FastAPI", "熟练"],
        ["PyTorch", "了解"],
        ["Docker", "熟悉"],
        ["ExtraSkill", "了解"],
      ].map(([name, level]) => ({
        kind: "技能",
        fields: {
          技能名称: confirmed(name),
          熟练程度: confirmed(level),
        },
      })),
    });

    const page = await browser.newPage();
    // Tenant form starts with 1 row (prefilled with PyTorch) and silently caps total rows at 3!
    await page.setContent(`
      <div class="form-root">
        <section>
          <h2>专业技能</h2>
          <div id="skill-list">
            <div class="ux-standard-form">
              <div class="form-item"><span class="form-item__required">*</span><label class="form-item__text">技能名称</label><input value="PyTorch"></div>
              <div class="form-item"><label class="form-item__text">掌握程度</label><input></div>
            </div>
          </div>
          <span class="add-btn" onclick="
            const list = document.getElementById('skill-list');
            if (list.children.length < 3) {
              list.insertAdjacentHTML('beforeend', '<div class=\\'ux-standard-form\\'><div class=\\'form-item\\'><span class=\\'form-item__required\\'>*</span><label class=\\'form-item__text\\'>技能名称</label><input></div><div class=\\'form-item\\'><label class=\\'form-item__text\\'>掌握程度</label><input></div></div>');
            }
          ">+ 添加技能</span>
        </section>
      </div>
      <button type="button">提交申请</button>
    `);
    const result = await drive(page, s, "skill-task");
    assert.equal(result.state, "ready_for_review", JSON.stringify(result));
    const values = await page
      .locator("input")
      .evaluateAll((els: HTMLInputElement[]) => els.map((e) => e.value));
    assert.deepEqual(values, [
      "PyTorch",
      "了解",
      "RAG",
      "熟练",
      "FastAPI",
      "熟练",
    ]);
  } finally {
    if (prevCap === undefined) delete process.env.WANGSHEN_MAX_SKILL_ROWS;
    else process.env.WANGSHEN_MAX_SKILL_ROWS = prevCap;
    await browser.close();
    s.db.close();
  }
});

test("P1: single blank repeatable row on Beisen binds first candidate so remaining become missing", () => {
  const s = new Store(":memory:");
  try {
    s.profile.apply({
      requestId: "family",
      records: [
        {
          kind: "family",
          fields: {
            name: confirmed("郑女士"),
            relationship: confirmed("母亲"),
          },
        },
        {
          kind: "family",
          fields: {
            name: confirmed("陈先生"),
            relationship: confirmed("父亲"),
          },
        },
      ],
    });
    const ids = recordCandidates(s, "家庭情况", true);
    const diff = reconcileRecords(
      s,
      "t-fam",
      "https://ronbay.zhiye.com/form",
      "家庭情况",
      ids,
      [
        { token: "f1", index: 0, name: "姓名", value: "" },
        { token: "f2", index: 0, name: "与本人关系", value: null },
      ],
      true,
      true,
      false,
    );
    assert.equal(diff.rows[0].recordId, ids[0]);
    assert.equal(diff.candidates[0].status, "bound");
    assert.equal(diff.candidates[1].status, "missing");
    queueAddRows(
      s,
      "t-fam",
      [{ section: "家庭情况", recordId: ids[1] }],
      [diff],
    );
  } finally {
    s.db.close();
  }
});

test("P1: Beisen phoenix-select--multi reads tags, checks lookup checkboxes, and matches slash city leaf", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(`
      <div class="form-root">
        <div class="form-item" id="prefilled-item">
          <label class="form-item__text">期望从事行业</label>
          <div class="phoenix-select phoenix-select--multi">
            <span class="phoenix-select__tag">互联网/电子商务</span>
            <input class="phoenix-select__input" value="">
          </div>
        </div>
        <div class="form-item" id="lookup-item">
          <label class="form-item__text">期望从事行业</label>
          <div class="phoenix-select phoenix-select--multi" aria-controls="lookup-modal" onclick="document.getElementById('lookup-modal').hidden=false">
            <span class="phoenix-select__placeHolder phoenix-select__placeHolder--show">请选择</span>
            <input class="phoenix-select__input" value="">
          </div>
        </div>
        <div class="form-item" id="city-item">
          <label class="form-item__text">期望工作地点</label>
          <div class="phoenix-select" aria-controls="city-list" onclick="document.getElementById('city-list').hidden=false">
            <span class="phoenix-select__placeHolder phoenix-select__placeHolder--show">请选择</span>
            <span class="phoenix-select__single-value"></span>
            <input class="phoenix-select__input" value="">
          </div>
        </div>
      </div>
      <div id="lookup-modal" class="phoenix-lookup" role="dialog" hidden>
        <div class="phoenix-lookup-list">
          <div class="phoenix-lookup-list__item" onclick="
            const icon = this.querySelector('.CheckboxUnchecked');
            if (icon) icon.className = 'CheckboxChecked';
            document.querySelector('#lookup-modal .select-data-container').textContent = '计算机软件';
          ">
            <span class="icon-container"><i class="CheckboxUnchecked"></i></span>
            <span>计算机软件</span>
          </div>
        </div>
        <div class="select-data-container"></div>
        <button type="button" class="phoenix-button" onclick="
          const root = document.querySelector('#lookup-item .phoenix-select');
          root.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show');
          const tag = document.createElement('span');
          tag.className = 'phoenix-select__tag';
          tag.textContent = '计算机软件';
          root.prepend(tag);
          document.getElementById('lookup-modal').hidden = true;
        "><span class="phoenix-button__content">确定</span></button>
      </div>
      <div id="city-list" class="phoenix-selectList" hidden>
        <div class="phoenix-selectList__listItem" onclick="
          const root = document.querySelector('#city-item .phoenix-select');
          root.querySelector('.phoenix-select__placeHolder').classList.remove('phoenix-select__placeHolder--show');
          root.querySelector('.phoenix-select__single-value').textContent = '合肥市';
          document.getElementById('city-list').hidden = true;
        ">合肥市</div>
      </div>
    `);
    await page.evaluate(annotateBeisen);

    const prefilled = await readBeisenValue(
      page.locator("#prefilled-item .phoenix-select"),
    );
    assert.equal(prefilled.current, "互联网/电子商务");

    const multiRes = await operateBeisen(
      page,
      page.locator("#lookup-item .phoenix-select"),
      "计算机软件",
    );
    assert.equal(multiRes.current, "计算机软件");
    assert.equal(multiRes.reason, undefined);

    const cityRes = await operateBeisen(
      page,
      page.locator("#city-item .phoenix-select"),
      "安徽省/合肥市",
    );
    assert.equal(cityRes.current, "合肥市");
  } finally {
    await browser.close();
  }
});

test("P2: platform-level preference & mapping sharing across *.zhiye.com tenants with tenant override", () => {
  const s = new Store(":memory:");
  try {
    const personId = s.profile.create("person");
    s.profile.write(personId, "email", '"u@example.com"', undefined, true);

    s.db.prepare("insert into tasks values(?,?,?,?)").run(
      "t1",
      "https://nanxin.zhiye.com/form",
      "needs_input",
      JSON.stringify({
        gaps: [
          {
            id: "g-pref",
            section: "个人信息",
            entity: personId,
            label: "是否有亲友在本公司任职",
          },
          {
            id: "g-map",
            section: "个人信息",
            entity: personId,
            label: "常用电子信箱",
          },
        ],
      }),
    );

    resolveGap(s, "t1", "g-pref", {
      scope: "preference",
      confirmed: true,
      value: "否",
    });
    const emailVal = s.profile
      .show(personId)
      .values.find((v) => v.key === "email")!;
    resolveGap(s, "t1", "g-map", {
      scope: "mapping",
      factId: -Number(emailVal.id),
    });

    // Automatically shared with another Beisen tenant!
    assert.deepEqual(
      s.lookup(
        "https://ronbay.zhiye.com",
        "个人信息",
        personId,
        "是否有亲友在本公司任职",
      ),
      [{ value: "否" }],
    );
    assert.deepEqual(
      s.lookup(
        "https://ronbay.zhiye.com",
        "个人信息",
        personId,
        "常用电子信箱",
      ),
      [{ value: "u@example.com" }],
    );

    // Non-Beisen domains remain isolated
    assert.deepEqual(
      s.lookup(
        "https://other.example.test",
        "个人信息",
        personId,
        "常用电子信箱",
      ),
      [],
    );

    // Tenant-specific shared:false override wins on that tenant only
    s.db.prepare("insert into tasks values(?,?,?,?)").run(
      "t2",
      "https://special.zhiye.com/form",
      "needs_input",
      JSON.stringify({
        gaps: [
          {
            id: "g-pref2",
            section: "个人信息",
            entity: personId,
            label: "是否有亲友在本公司任职",
          },
        ],
      }),
    );
    resolveGap(s, "t2", "g-pref2", {
      scope: "preference",
      confirmed: true,
      value: "是",
      shared: false,
    });
    assert.deepEqual(
      s.lookup(
        "https://special.zhiye.com",
        "个人信息",
        personId,
        "是否有亲友在本公司任职",
      ),
      [{ value: "是" }],
    );
    assert.deepEqual(
      s.lookup(
        "https://ronbay.zhiye.com",
        "个人信息",
        personId,
        "是否有亲友在本公司任职",
      ),
      [{ value: "否" }],
    );
  } finally {
    s.db.close();
  }
});

test("P2 & P3: default attachment auto-upload, preflight closed-job check, and built-in wangshen submit", async () => {
  // 1. Unit check preflight helper
  const mockFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (
      u.hostname === "stopped.zhiye.com" &&
      u.pathname.includes("GetJobAdInfo")
    ) {
      return new Response(JSON.stringify({ Code: 200, Data: { Status: 2 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.hostname === "dead.zhiye.com") {
      return new Response("", {
        status: 302,
        headers: { location: "/404?errorpath=/campus/detail" },
      });
    }
    return new Response(JSON.stringify({ Code: 200, Data: { Status: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  assert.equal(
    (
      await checkBeisenJobPreflight(
        "https://stopped.zhiye.com/campus/detail?jobAdId=111",
        mockFetch,
      )
    )?.reason,
    "当前岗位已停止招聘",
  );
  assert.equal(
    (
      await checkBeisenJobPreflight(
        "https://dead.zhiye.com/campus/detail?jobAdId=222",
        mockFetch,
      )
    )?.reason,
    "该岗位页面不存在或已下线",
  );
  assert.equal(
    await checkBeisenJobPreflight(
      "https://live.zhiye.com/campus/detail?jobAdId=333",
      mockFetch,
    ),
    null,
  );
  const filtered = await filterLiveBeisenJobs(
    [
      { applicationUrl: "https://stopped.zhiye.com/campus/detail?jobAdId=111" },
      { applicationUrl: "https://live.zhiye.com/campus/detail?jobAdId=333" },
    ],
    mockFetch,
  );
  assert.equal(filtered.jobs.length, 1);
  assert.equal(filtered.filteredClosedCount, 1);

  // 2. End-to-end CLI test: auto-upload resume.pdf & avatar.jpg + wangshen submit --close
  const home = mkdtempSync(join(tmpdir(), "wangshen-submit-e2e-"));
  const resumePath = join(home, "resume.pdf");
  const photoPath = join(home, "avatar.png");
  writeFileSync(resumePath, "%PDF-1.4 sample resume");
  // Minimal 1x1 PNG
  writeFileSync(
    photoPath,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );

  const uploaded: string[] = [];
  const server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (u.pathname === "/upload" && req.method === "POST") {
      uploaded.push(u.searchParams.get("name")!);
      res.writeHead(200).end("ok");
      return;
    }
    if (u.pathname === "/avatar.png") {
      res
        .writeHead(200, { "content-type": "image/png" })
        .end(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            "base64",
          ),
        );
      return;
    }
    if (u.pathname === "/done") {
      res
        .writeHead(200, { "content-type": "text/html;charset=utf-8" })
        .end('<div class="result">简历投递成功！\n申请编号：SUB-9988</div>');
      return;
    }
    res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(`
      <!doctype html><meta charset="utf-8">
      <div class="cookies-privacy-pc__container">
        <button type="button" onclick="this.parentElement.remove()">同意并关闭</button>
      </div>
      <div class="form-root">
        <section><h2>个人信息</h2>
          <div class="ux-standard-form">
            <div class="form-item">
              <div class="form-item__title"><b class="form-item__required">*</b><label class="form-item__text">姓名</label></div>
              <div class="form-item__control"><input value="测试人"></div>
            </div>
            <div class="form-item">
              <div class="form-item__title"><b class="form-item__required">*</b><label class="form-item__text">证件照</label></div>
              <div class="form-item__control">
                <div class="file-uploader__wrapper" id="up-photo">
                  <div class="file-uploader__button"><span>上传文件</span></div>
                  <input type="file" accept="image/png,image/jpeg" hidden>
                  <div class="file-uploader__list-view"></div>
                </div>
              </div>
            </div>
          </div>
        </section>
        <section><h2>简历附件</h2>
          <div class="ux-standard-form">
            <div class="form-item">
              <div class="form-item__title"><b class="form-item__required">*</b><label class="form-item__text">简历附件</label></div>
              <div class="form-item__control">
                <div class="file-uploader__wrapper" id="up-resume">
                  <div class="file-uploader__button"><span>上传文件</span></div>
                  <input type="file" accept=".pdf" hidden>
                  <div class="file-uploader__list-view"></div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div id="editor-footer">
        <button type="button" class="STFooterConfirmButton" onclick="
          document.getElementById('preview-layer').hidden = false;
          document.getElementById('tip-modal').hidden = false;
          this.hidden = true;
        ">预览并提交</button>
      </div>
      <div id="tip-modal" hidden>
        <button type="button" onclick="this.parentElement.hidden = true">我知道了</button>
      </div>
      <div id="preview-layer" hidden>
        <label class="agree-box"><input id="agree-cb" type="checkbox">本人承诺所填信息真实有效</label>
        <button type="button" onclick="
          if (!document.getElementById('agree-cb').checked) return;
          location.href = '/done';
        ">确认投递</button>
      </div>
      <script>
        for (const wrapper of document.querySelectorAll('.file-uploader__wrapper')) {
          const input = wrapper.querySelector('input[type=file]');
          input.onchange = async () => {
            const f = input.files[0];
            input.value = '';
            await fetch('/upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
            const card = document.createElement('div');
            if (wrapper.id === 'up-photo') {
              card.innerHTML = '<img src=\"' + location.origin + '/avatar.png\"><span>' + f.name + '</span>';
            } else {
              card.innerHTML = '<i class=\"file-card-type\"></i><span>' + f.name + '</span>';
            }
            wrapper.querySelector('.file-uploader__list-view').append(card);
          };
        }
      </script>
    `);
  });

  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const runCli = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ["src/cli.ts", ...args], {
          env: { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" },
        })
      ).stdout,
    );

  try {
    // Register default resume & photo
    const regResume = await runCli(
      "attachment",
      "add",
      resumePath,
      "--default",
      "resume",
    );
    assert.equal(regResume.defaultRole, "resume");
    await runCli("attachment", "default", "photo", photoPath);
    const listed = await runCli("attachment", "list");
    assert.equal(listed.files.length, 2);
    assert.ok(listed.defaults.resume?.endsWith("resume.pdf"));
    assert.ok(listed.defaults.photo?.endsWith("avatar.png"));

    // Fill form: both avatar.png & resume.pdf should auto-upload with zero manual rounds!
    const filled = await runCli("fill", `http://127.0.0.1:${port}/form`);
    assert.equal(filled.requiredFields.remaining, 0, JSON.stringify(filled));
    assert.deepEqual(uploaded.sort(), ["avatar.png", "resume.pdf"]);

    // Submit & close in one command!
    const submitted = await runCli("submit", filled.id, "--close");
    assert.equal(submitted.state, "applied", JSON.stringify(submitted));
    assert.equal(submitted.closed, true);
    assert.equal(submitted.application?.applicationNumber, "SUB-9988");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  }
});
