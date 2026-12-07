import { isMokaUrl } from "./moka-navigation.ts";
const jobApi = "https://cgate.zhaopin.com/zhiwukong/onlineApplyJob";
const defaultPageSize = 50;

export type ZhiwukongJobSession = { at: string; rt?: string; userId?: number };

export type ZhiwukongJobOptions = {
  keyword?: string;
  pageNo?: number;
  pageSize?: number;
  jobTypeCodes?: string[];
  workCityCodes?: string[];
  autoApplySupport?: boolean;
};

const defaultScanPages = 5;

type JobDto = {
  jobId: string;
  jobTitle?: string | null;
  companyName?: string | null;
  companyKgId?: string | null;
  cityName?: string | null;
  districtName?: string | null;
  eduLevelName?: string | null;
  jobSalary?: string | null;
  jobDescription?: string | null;
  jobAddress?: string | null;
  jobSourceUrl?: string | null;
  applyFormUrl?: string | null;
  sourceType?: string | null;
  officialPlatformSource?: string | number | null;
  zpJobLevel1Name?: string | null;
  recruitType?: string | null;
  jobPublishTime?: string | null;
  autoApplySupport?: boolean | null;
  autoApplyStatus?: number | null;
  quantityHidden?: boolean | null;
  recruitCount?: number | null;
  internshipMonths?: number | null;
  weeklyInternshipDays?: number | null;
  preferredMajors?: string[] | null;
};

type JobFilters = {
  code: string;
  name: string;
  count: number;
};

export class ZhiwukongApiError extends Error {
  readonly name = "ZhiwukongApiError";
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }

  get loginRequired() {
    return [206, 208, 210, 401, 403].some((code) => code === this.code);
  }
}

async function postJob<T>(
  endpoint: "recommend" | "search" | "aggregate" | "getDetail",
  body: Record<string, unknown>,
  session: ZhiwukongJobSession | undefined,
  fetchImpl: typeof fetch,
) {
  const headers = new Headers({
    "content-type": "application/json",
    "x-zp-platform": "14",
    "x-zp-business-system": "40",
  });
  if (session?.at) headers.set("x-zp-at", session.at);
  if (session?.rt) headers.set("x-zp-rt", session.rt);

  let response: Response;
  try {
    response = await fetchImpl(`${jobApi}/${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    throw new ZhiwukongApiError(
      isTimeout ? "职悟空岗位请求超时" : "无法连接职悟空岗位接口",
    );
  }

  if (response.status === 401 || response.status === 403) {
    throw new ZhiwukongApiError("请登录职悟空后重试", response.status);
  }
  if (!response.ok) {
    throw new ZhiwukongApiError(
      `职悟空岗位请求失败（HTTP ${response.status}）`,
      response.status,
    );
  }

  const result = (await response.json().catch(() => null)) as {
    code?: number;
    data?: T;
  } | null;
  const code = result?.code;
  if (code === 206 || code === 208 || code === 210) {
    throw new ZhiwukongApiError("请重新登录职悟空后重试", code);
  }
  if (code === 500004 && endpoint === "getDetail") {
    throw new ZhiwukongApiError("职悟空暂时无法提供该岗位详情", code);
  }
  if (typeof code !== "number") {
    throw new ZhiwukongApiError("职悟空岗位接口返回了无法识别的数据");
  }
  if (code !== 200 && code !== 0) {
    throw new ZhiwukongApiError(`职悟空岗位请求失败（业务码 ${code}）`, code);
  }
  return result?.data;
}

function mapJob(job: JobDto) {
  return {
    jobId: job.jobId,
    title: job.jobTitle ?? null,
    companyName: job.companyName ?? null,
    companyId: job.companyKgId ?? null,
    city: job.cityName ?? null,
    district: job.districtName ?? null,
    education: job.eduLevelName ?? null,
    salary: job.jobSalary ?? null,
    description: job.jobDescription ?? null,
    address: job.jobAddress ?? null,
    sourceUrl: job.jobSourceUrl ?? null,
    applicationUrl: job.applyFormUrl ?? null,
    sourceType: job.sourceType ?? null,
    officialPlatformSource: job.officialPlatformSource ?? null,
    jobCategory: job.zpJobLevel1Name ?? null,
    recruitType: job.recruitType ?? null,
    publishTime: job.jobPublishTime ?? null,
    supportsAutoApply: job.autoApplySupport ?? null,
    autoApplyStatus: job.autoApplyStatus ?? null,
    quantityHidden: job.quantityHidden ?? null,
    recruitCount: job.recruitCount ?? null,
    internshipMonths: job.internshipMonths ?? null,
    weeklyInternshipDays: job.weeklyInternshipDays ?? null,
    preferredMajors: job.preferredMajors ?? [],
  };
}

function mapFilter({ code, name, count }: JobFilters) {
  return { code, name, count };
}

function isNonemptyFilter(item: JobFilters) {
  return item.code && item.name && item.count > 0;
}

export async function zhiwukongJobs(
  options: ZhiwukongJobOptions,
  session?: ZhiwukongJobSession,
  fetchImpl = fetch,
) {
  const {
    pageNo = 1,
    pageSize = defaultPageSize,
    jobTypeCodes,
    workCityCodes,
    autoApplySupport,
  } = options;
  if (
    !Number.isSafeInteger(pageNo) ||
    pageNo < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1
  ) {
    throw new ZhiwukongApiError("页码和每页数量必须为正整数");
  }
  const keyword = options.keyword?.trim();
  const data = await postJob<{
    list?: JobDto[];
    pageNo?: number;
    pageSize?: number;
    totalCount?: number;
    isEndPage?: number | boolean;
  }>(
    keyword ? "search" : "recommend",
    {
      pageNo,
      pageSize,
      enableAutoApplyInfo: true,
      userId: session?.userId,
      keyword: keyword || undefined,
      jobTypeCodes: jobTypeCodes?.length ? jobTypeCodes : undefined,
      workCityCodes: workCityCodes?.length ? workCityCodes : undefined,
      autoApplySupport: autoApplySupport ? true : null,
    },
    session,
    fetchImpl,
  );
  if (!Array.isArray(data?.list)) {
    throw new ZhiwukongApiError("职悟空岗位接口未返回职位列表");
  }
  const jobs = data.list.filter((job) => job?.jobId).map(mapJob);
  const resultPage = data.pageNo ?? pageNo;
  const resultPageSize = data.pageSize ?? pageSize;
  const totalCount = data.totalCount ?? jobs.length;
  return {
    jobs,
    totalCount,
    pageNo: resultPage,
    pageSize: resultPageSize,
    isEndPage: Boolean(
      data.isEndPage ?? resultPage * resultPageSize >= totalCount,
    ),
  };
}

function isBeisenUrl(value: string | null) {
  if (!value) return false;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.endsWith(".zhiye.com")
    );
  } catch {
    return false;
  }
}

export function zhiwukongBeisenJobs(
  options: ZhiwukongJobOptions,
  session?: ZhiwukongJobSession,
  scanPages = defaultScanPages,
  fetchImpl = fetch,
) {
  return zhiwukongPlatformJobs(
    "beisen",
    options,
    session,
    scanPages,
    fetchImpl,
  );
}

export function zhiwukongMokaJobs(
  options: ZhiwukongJobOptions,
  session?: ZhiwukongJobSession,
  scanPages = defaultScanPages,
  fetchImpl = fetch,
) {
  return zhiwukongPlatformJobs("moka", options, session, scanPages, fetchImpl);
}

async function zhiwukongPlatformJobs(
  platform: "beisen" | "moka",
  options: ZhiwukongJobOptions,
  session?: ZhiwukongJobSession,
  scanPages = defaultScanPages,
  fetchImpl = fetch,
) {
  if (!Number.isSafeInteger(scanPages) || scanPages < 1) {
    throw new ZhiwukongApiError("扫描页数必须为正整数");
  }
  const pageNo = options.pageNo ?? 1;
  const jobs = new Map<string, ReturnType<typeof mapJob>>();
  let page = await zhiwukongJobs({ ...options, pageNo }, session, fetchImpl);
  let pagesScanned = 0;
  while (true) {
    for (const job of page.jobs) {
      if (
        platform === "beisen"
          ? String(job.officialPlatformSource) === "1" ||
            isBeisenUrl(job.sourceUrl) ||
            isBeisenUrl(job.applicationUrl)
          : isMokaUrl(job.sourceUrl) || isMokaUrl(job.applicationUrl)
      ) {
        const key = JSON.stringify([job.sourceType, job.jobId]);
        if (!jobs.has(key)) jobs.set(key, job);
      }
    }
    pagesScanned++;
    if (page.isEndPage || pagesScanned >= scanPages) break;
    page = await zhiwukongJobs(
      { ...options, pageNo: pageNo + pagesScanned },
      session,
      fetchImpl,
    );
  }
  return {
    jobs: [...jobs.values()],
    platform,
    matchedCount: jobs.size,
    upstreamTotalCount: page.totalCount,
    pageNo,
    pageSize: page.pageSize,
    pagesScanned,
    isEndPage: page.isEndPage,
    nextPage: page.isEndPage ? null : pageNo + pagesScanned,
  };
}

export async function zhiwukongJobDetail(
  jobId: string,
  sourceType?: string,
  session?: ZhiwukongJobSession,
  fetchImpl = fetch,
) {
  if (!jobId.trim()) throw new ZhiwukongApiError("请输入职悟空岗位编号");
  const data = await postJob<JobDto>(
    "getDetail",
    { jobId: jobId.trim(), sourceType: sourceType?.trim() || undefined },
    session,
    fetchImpl,
  );
  if (!data?.jobId) throw new ZhiwukongApiError("职悟空岗位接口未返回职位详情");
  return mapJob(data);
}

export async function zhiwukongAggregate(
  session?: ZhiwukongJobSession,
  fetchImpl = fetch,
) {
  const data = await postJob<{
    onlineCount?: number;
    newIn7DaysCount?: number;
    jobTypes?: JobFilters[];
    workCities?: (JobFilters & { pinyinInitial?: string })[];
  }>(
    "aggregate",
    {
      userId: session?.userId,
      needJobTypeMapping: true,
      needWorkCityClipping: false,
    },
    session,
    fetchImpl,
  );
  if (!data || typeof data.onlineCount !== "number") {
    throw new ZhiwukongApiError("职悟空岗位接口未返回筛选统计");
  }
  return {
    onlineCount: data.onlineCount,
    newIn7DaysCount: data.newIn7DaysCount ?? 0,
    jobTypes: (data.jobTypes ?? []).filter(isNonemptyFilter).map(mapFilter),
    cities: (data.workCities ?? []).filter(isNonemptyFilter).map((city) => ({
      ...mapFilter(city),
      pinyin: city.pinyinInitial ?? null,
    })),
  };
}
