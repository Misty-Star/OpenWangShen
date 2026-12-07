import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { Store } from "../src/store.ts";
import { saveFieldSnapshot } from "../src/page-fields.ts";
import {
  captureSubmissionPreview,
  submissionReview,
} from "../src/submission-review.ts";

const url = "https://jobs.example/form?jobAdId=451";
const section = (section: string, pairs: [string, string | null][]) => ({
  section,
  rows: [
    {
      index: 0,
      fields: pairs.map(([label, value]) => ({
        id: label,
        type: "text",
        required: false,
        access: "editable" as const,
        status: value ? ("filled" as const) : ("empty" as const),
        label,
        value,
      })),
    },
  ],
});
const confirmed = (value: string) => ({
  value,
  confirmation: "本人确认 " + value,
});

test("pre-submit review compares independent salary periods, days and row-specific internship facts with source attribution", () => {
  const s = new Store(":memory:");
  try {
    s.applications.createTask("t", url, {
      jobId: "other-service-123",
      title: "应用开发（J12345）",
    });
    s.profile.apply({
      requestId: "profile-1",
      records: [
        {
          kind: "求职意向",
          fields: {
            "期望月薪(税前)": confirmed("10000"),
            "期望年薪(税前)": confirmed("130000"),
          },
        },
        {
          kind: "person",
          fields: {
            毕业时间: confirmed("2027-06-30"),
            最高学位: confirmed("学士"),
            学习形式: confirmed("全日制"),
          },
        },
        ...["甲公司", "乙公司"].map((name) => ({
          kind: "employment",
          fields: {
            organization: confirmed(name),
            start_date: confirmed("2026-05"),
            end_date: confirmed("2026-11"),
            description: confirmed(name + "的新职责"),
          },
        })),
      ],
    });
    const old = s.profile.list("person")[0];
    s.profile.write(
      String(old.id),
      "期望薪资(税前年薪)",
      JSON.stringify("160000"),
      undefined,
    );
    const intention = String(s.profile.list("求职意向")[0].id);
    const source = s.profile.source("user", "待核实的线索", "hint");
    const passage = s.profile.passage(source, 0, "hint", 1, "18000");
    s.profile.write(
      intention,
      "期望月薪(税前)",
      JSON.stringify("18000"),
      passage,
    );
    const draft = [
      section("岗位信息", [
        ["岗位名称", "应用开发"],
        ["职位编号", "J12345"],
      ]),
      section("个人信息", [
        ["毕业时间", "2027-06-30"],
        ["最高学位", "学士"],
        ["学习形式", "全日制"],
      ]),
      section("求职意向", [
        ["期望月薪", "15000"],
        ["期望年薪（万元）", "13"],
      ]),
      section("实习经历", [
        ["任职公司全称", "甲公司"],
        ["开始时间", "2026-04"],
        ["结束时间", "2026-10"],
        ["工作职责", "旧职责"],
      ]),
    ];
    saveFieldSnapshot(s, "t", {
      url,
      step: "form",
      jobAdId: "451",
      sections: draft,
    });
    const preview = {
      url,
      sections: [
        section("岗位信息", [
          ["岗位名称", "产品经理"],
          ["岗位编号", "J12346"],
        ]),
        section("个人信息", [
          ["毕业时间", "2027-06-01"],
          ["最高学位", null],
        ]),
        section("求职意向", [
          ["期望薪资（元/月）", "10000.00"],
          ["期望年薪", "130000"],
        ]),
        section("工作经历", [
          ["公司名称", "乙公司"],
          ["开始时间", "2026-05"],
          ["结束时间", "2026-11"],
          ["工作职责", "乙公司的新职责"],
        ]),
        section("工作经历", [
          ["公司名称", "甲公司"],
          ["开始时间", "2026-04"],
          ["结束时间", "2026-10"],
          ["工作职责", "旧职责"],
        ]),
      ],
    };
    const result = submissionReview(s, "t", preview);
    const field = (key: string, record = "") =>
      result.fields.find(
        (f) => f.key === key && (!record || f.recordName === record),
      )!;
    assert.equal(result.status, "differences");
    assert.equal(result.previewSource, "manual");
    assert.equal(result.listingId, "other-service-123");
    assert.deepEqual(field("job_ad_id").issues, []);
    for (const key of ["job_title", "job_code", "graduation_date"])
      assert.ok(field(key).issues.includes("draft_preview_mismatch"));
    assert.ok(field("academic_degree").issues.includes("preview_cleared"));
    assert.deepEqual(field("study_mode").issues, ["preview_not_observed"]);
    assert.equal(field("monthly_salary").unit, "元/月");
    assert.ok(
      field("monthly_salary").issues.includes("profile_draft_mismatch"),
    );
    assert.deepEqual(
      field("monthly_salary").profile.map((v) => v.value),
      ["10000"],
    );
    assert.deepEqual(
      field("monthly_salary").candidateProfileValues?.map((v) => v.value),
      ["18000"],
    );
    assert.ok(
      field("monthly_salary").issues.includes("profile_candidate_pending"),
    );
    assert.equal(field("annual_salary").unit, "元/年");
    assert.deepEqual(field("annual_salary").issues, ["other_profile_conflict"]);
    assert.equal(
      field("annual_salary").otherProfileValues?.[0].value,
      "160000",
    );
    assert.match(field("annual_salary").profile[0].source, /用户确认.*#/);
    for (const key of ["description", "start_date", "end_date"]) {
      assert.ok(field(key, "甲公司").issues.includes("profile_draft_mismatch"));
      assert.deepEqual(field(key, "乙公司").issues, ["draft_not_observed"]);
    }
    assert.equal(submissionReview(s, "t").previewSource, null);
    for (const p of [
      { ...preview, url: url.replace("451", "452") },
      { ...preview, url: "https://elsewhere.example/form" },
      {
        ...preview,
        sections: [
          {
            section: "个人信息",
            rows: [{ index: 0, fields: [{ label: "毕业时间" }] }],
          },
        ],
      },
    ])
      assert.throws(() => submissionReview(s, "t", p), /预览/);
  } finally {
    s.db.close();
  }
});

test("live capture requires a visible preview, reads only its active dialog, never activates final action, and expires with revised draft", async () => {
  const s = new Store(":memory:");
  const browser = await chromium.launch({
    executablePath: process.env.WANGSHEN_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.route(url, (route) =>
      route.fulfill({ body: "<main></main>", contentType: "text/html" }),
    );
    await page.goto(url);
    s.applications.createTask("t", url);
    const draft = {
      url,
      step: "edit",
      sections: [
        section("个人信息", [
          ["最高学位", "学士"],
          ["学习形式", "全日制"],
        ]),
      ],
    };
    saveFieldSnapshot(s, "t", draft);
    await page.setContent(
      "<button>预览并提交</button><h1 hidden>申请预览</h1><button>返回修改</button><button hidden>确认投递</button>",
    );
    assert.equal(await captureSubmissionPreview(page, s, "t"), null);
    await page.setContent(
      '<main><p>最高学位：错误来源</p></main><dialog open><h2>应用开发 (J12345)</h2><dl><dt>最高学位</dt><dd></dd><dt>学习形式</dt><dd></dd></dl><button>Return to Modify</button><button onclick="window.sent=true">Confirm Application</button></dialog>',
    );
    const report = await captureSubmissionPreview(page, s, "t");
    assert.equal(report?.previewSource, "website");
    for (const key of ["academic_degree", "study_mode"]) {
      const field = report!.fields.find((f) => f.key === key)!;
      assert.equal(field.preview.length, 1);
      assert.deepEqual(
        field.preview.map((v) => v.value),
        [null],
      );
      assert.ok(field.issues.includes("preview_cleared"));
    }
    assert.equal(
      report?.fields.find((f) => f.key === "job_code")?.preview[0].value,
      "J12345",
    );
    assert.equal(await page.evaluate(() => window.sent), undefined);
    assert.deepEqual(submissionReview(s, "t"), report);
    saveFieldSnapshot(s, "t", {
      ...draft,
      sections: [section("个人信息", [["最高学位", "硕士"]])],
    });
    assert.equal(submissionReview(s, "t").previewUrl, null);
  } finally {
    s.db.close();
    await browser.close();
  }
});
