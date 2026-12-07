import assert from "node:assert/strict";
import test from "node:test";
import {
  ZhiwukongApiError,
  zhiwukongAggregate,
  zhiwukongBeisenJobs,
  zhiwukongJobDetail,
  zhiwukongJobs,
} from "../src/zhiwukong-jobs.ts";

const session = {
  at: "test-access-token",
  rt: "test-refresh-token",
  userId: 123,
};

test("job search passes session, pagination and filters to the desktop API", async () => {
  const request: typeof fetch = async (url, init) => {
    assert.equal(
      url,
      "https://cgate.zhaopin.com/zhiwukong/onlineApplyJob/search",
    );
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-zp-at"), session.at);
    assert.equal(headers.get("x-zp-rt"), session.rt);
    assert.equal(headers.get("x-zp-platform"), "14");
    assert.equal(headers.get("x-zp-business-system"), "40");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      pageNo: 2,
      pageSize: 20,
      enableAutoApplyInfo: true,
      userId: 123,
      keyword: "后端",
      jobTypeCodes: ["1234"],
      workCityCodes: ["4321"],
      autoApplySupport: true,
    });
    return Response.json({
      code: 200,
      data: {
        list: [
          { jobTitle: "无编号岗位" },
          {
            jobId: "public-id",
            jobTitle: "后端开发",
            companyName: "某公司",
            jobSourceUrl: "https://example.test/job/1",
            applyFormUrl: "https://example.test/job/1/apply",
            autoApplyStatus: 0,
          },
        ],
        pageNo: 2,
        pageSize: 20,
        totalCount: 100,
        isEndPage: 0,
      },
    });
  };
  const { jobs, ...page } = await zhiwukongJobs(
    {
      keyword: " 后端 ",
      pageNo: 2,
      pageSize: 20,
      jobTypeCodes: ["1234"],
      workCityCodes: ["4321"],
      autoApplySupport: true,
    },
    session,
    request,
  );
  assert.deepEqual(page, {
    pageNo: 2,
    pageSize: 20,
    totalCount: 100,
    isEndPage: false,
  });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].jobId, "public-id");
  assert.equal(jobs[0].title, "后端开发");
  assert.equal(jobs[0].sourceUrl, "https://example.test/job/1");
  assert.equal(jobs[0].applicationUrl, "https://example.test/job/1/apply");
  assert.equal(jobs[0].autoApplyStatus, 0);
});

test("empty recommendations remain distinct from malformed responses", async () => {
  const request: typeof fetch = async (url, init) => {
    assert.equal(
      url,
      "https://cgate.zhaopin.com/zhiwukong/onlineApplyJob/recommend",
    );
    assert.deepEqual(JSON.parse(String(init?.body)), {
      pageNo: 1,
      pageSize: 50,
      enableAutoApplyInfo: true,
      autoApplySupport: null,
    });
    return Response.json({ code: 200, data: { list: [], totalCount: 0 } });
  };
  assert.deepEqual(await zhiwukongJobs({}, undefined, request), {
    jobs: [],
    pageNo: 1,
    pageSize: 50,
    totalCount: 0,
    isEndPage: true,
  });
  await assert.rejects(
    zhiwukongJobs({}, undefined, async () => Response.json({ code: 200 })),
    /未返回职位列表/,
  );
});

test("Beisen search filters across upstream pages and returns a continuation", async () => {
  const pages = [
    [
      { jobId: "platform", officialPlatformSource: 1 },
      { jobId: "unrelated", jobSourceUrl: "https://jobs.zhiye.com.example/" },
      { jobId: "path", jobSourceUrl: "https://example.test/jobs.zhiye.com" },
    ],
    [
      { jobId: "platform", officialPlatformSource: "1" },
      { jobId: "source-link", jobSourceUrl: "https://tenant.zhiye.com/job" },
      { jobId: "apply-link", applyFormUrl: "https://tenant.zhiye.com/apply" },
    ],
    [{ jobId: "final", officialPlatformSource: "1" }],
  ];
  const requested: number[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.match(String(url), /\/search$/);
    const { keyword, pageNo, pageSize, ...body } = JSON.parse(String(init?.body));
    assert.equal(keyword, "AI应用");
    assert.equal(pageSize, 3);
    assert.equal(body.officialPlatformSource, undefined);
    requested.push(pageNo);
    return Response.json({
      code: 200,
      data: { list: pages[pageNo - 1], totalCount: 7, isEndPage: pageNo === 3 },
    });
  };
  const options = { keyword: "AI应用", pageSize: 3 };
  const first = await zhiwukongBeisenJobs(options, session, 2, request);
  assert.deepEqual(first.jobs.map(({ jobId }) => jobId), [
    "platform",
    "source-link",
    "apply-link",
  ]);
  assert.equal(first.matchedCount, 3);
  assert.equal(first.upstreamTotalCount, 7);
  assert.equal(first.pagesScanned, 2);
  assert.equal(first.nextPage, 3);
  assert.equal(first.isEndPage, false);

  const next = await zhiwukongBeisenJobs(
    { ...options, pageNo: first.nextPage! },
    session,
    2,
    request,
  );
  assert.deepEqual(next.jobs.map(({ jobId }) => jobId), ["final"]);
  assert.equal(next.pagesScanned, 1);
  assert.equal(next.isEndPage, true);
  assert.equal(next.nextPage, null);
  assert.deepEqual(requested, [1, 2, 3]);
});

test("job detail and filter counts can be retrieved without a session", async () => {
  const job = await zhiwukongJobDetail(
    " public-id ",
    "ZHILIAN",
    undefined,
    async (url, init) => {
      assert.match(String(url), /\/getDetail$/);
      assert.deepEqual(JSON.parse(String(init?.body)), {
        jobId: "public-id",
        sourceType: "ZHILIAN",
      });
      const headers = new Headers(init?.headers);
      assert.equal(headers.has("x-zp-at"), false);
      assert.equal(headers.has("x-zp-rt"), false);
      return Response.json({
        code: 0,
        data: { jobId: "public-id", jobDescription: "职位描述" },
      });
    },
  );
  assert.equal(job.description, "职位描述");

  const result = await zhiwukongAggregate(undefined, async (url, init) => {
    assert.match(String(url), /\/aggregate$/);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      needJobTypeMapping: true,
      needWorkCityClipping: false,
    });
    return Response.json({
      code: 200,
      data: {
        onlineCount: 40,
        newIn7DaysCount: 4,
        jobTypes: [{ code: "0", name: "空类别", count: 0 }],
        workCities: [
          { code: "530", name: "北京", count: 5, pinyinInitial: "B" },
        ],
      },
    });
  });
  assert.deepEqual(result, {
    onlineCount: 40,
    newIn7DaysCount: 4,
    jobTypes: [],
    cities: [{ code: "530", name: "北京", count: 5, pinyin: "B" }],
  });
});

test("expiry is identified without printing server-provided messages", async () => {
  const request: typeof fetch = async () =>
    Response.json({ code: 206, message: session.at });
  await assert.rejects(zhiwukongJobs({}, session, request), (error) => {
    assert.ok(error instanceof ZhiwukongApiError);
    assert.equal(error.code, 206);
    assert.equal(error.loginRequired, true);
    assert.doesNotMatch(error.message, /test-access-token/);
    return true;
  });
});
