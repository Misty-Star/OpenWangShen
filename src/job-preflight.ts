import { jobTarget } from "./beisen-navigation.ts";

export interface PreflightBlocked {
  closed: true;
  reason: string;
}

function isBeisenHost(url: URL) {
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.hostname.endsWith(".zhiye.com")
  );
}

export async function checkBeisenJobPreflight(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
  options?: { allowAnyOrigin?: boolean; timeoutMs?: number },
): Promise<PreflightBlocked | null> {
  const resolved = (() => {
    try {
      return jobTarget(rawUrl) ?? rawUrl;
    } catch {
      return rawUrl;
    }
  })();
  const url = URL.parse(resolved);
  if (!url || (!options?.allowAnyOrigin && !isBeisenHost(url))) return null;
  const timeoutMs = options?.timeoutMs ?? 4500;

  // 1. If URL carries a jobAdId, query Beisen's lightweight JSON status endpoint first.
  const jobAdId = url.searchParams.get("jobAdId")?.trim();
  if (jobAdId) {
    try {
      const api = new URL("/api/JobAd/GetJobAdInfo", url.origin);
      api.searchParams.set("jobAdId", jobAdId);
      api.searchParams.set(
        "displayFields",
        JSON.stringify(["jobAdName", "Status"]),
      );
      const res = await fetchImpl(api.href, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) {
        return { closed: true, reason: "该岗位页面不存在或已下线" };
      }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location") ?? "";
        if (/\/404(?:[/?#]|$)/i.test(loc)) {
          return { closed: true, reason: "该岗位页面不存在或已下线" };
        }
      }
      const ct = res.headers.get("content-type") ?? "";
      if (res.ok && ct.includes("json")) {
        const body = (await res.json().catch(() => null)) as {
          Code?: number;
          Data?: { Status?: number } | null;
        } | null;
        if (body && body.Code === 200) {
          if (body.Data === null) {
            return { closed: true, reason: "该岗位不存在或已下线" };
          }
          if (typeof body.Data?.Status === "number" && body.Data.Status !== 1) {
            return { closed: true, reason: "当前岗位已停止招聘" };
          }
          if (body.Data?.Status === 1) return null;
        }
      }
    } catch {
      // Network timeouts or custom tenants fall through to normal browser navigation.
    }
  }

  // 2. Check top-level detail URL for immediate 404 or redirect to /404.
  try {
    const res = await fetchImpl(url.href, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404 || res.status === 410) {
      return { closed: true, reason: "该岗位页面不存在或已下线" };
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location") ?? "";
      if (/\/404(?:[/?#]|$)/i.test(loc)) {
        return { closed: true, reason: "该岗位页面不存在或已下线" };
      }
    }
  } catch {
    // Ignore transient network errors during preflight.
  }

  return null;
}

export async function filterLiveBeisenJobs<
  T extends { applicationUrl?: string | null; sourceUrl?: string | null },
>(
  jobs: T[],
  fetchImpl: typeof fetch = fetch,
  concurrency = 8,
): Promise<{ jobs: T[]; filteredClosedCount: number }> {
  if (!jobs.length) return { jobs: [], filteredClosedCount: 0 };
  const keep = new Array<boolean>(jobs.length).fill(true);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), jobs.length) },
    async () => {
      while (cursor < jobs.length) {
        const idx = cursor++;
        const item = jobs[idx];
        const candidateUrl =
          item.applicationUrl?.trim() || item.sourceUrl?.trim();
        if (!candidateUrl) continue;
        const normalized = candidateUrl.startsWith("//")
          ? "https:" + candidateUrl
          : candidateUrl;
        const blocked = await checkBeisenJobPreflight(normalized, fetchImpl);
        if (blocked?.closed) keep[idx] = false;
      }
    },
  );
  await Promise.all(workers);
  const live = jobs.filter((_, i) => keep[i]);
  return {
    jobs: live,
    filteredClosedCount: jobs.length - live.length,
  };
}
