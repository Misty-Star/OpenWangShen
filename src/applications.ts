import type { SQLOutputValue } from "node:sqlite";
import type { Profile } from "./profile.ts";
import { mokaKey } from "./moka-navigation.ts";
import { jobTarget } from "./beisen-navigation.ts";

export interface JobSnapshot {
  jobId: string;
  sourceType?: string | null;
  title?: string | null;
  companyName?: string | null;
  sourceUrl?: string | null;
  applicationUrl?: string | null;
}

type ConfirmationSource = "manual" | "website";

export function beisenKey(raw?: string | null) {
  if (!raw) return null;
  const url = URL.parse(raw.startsWith("//") ? "https:" + raw : raw);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    !url.hostname.endsWith(".zhiye.com")
  )
    return null;
  const target = jobTarget(url.href);
  if (!target) return null;
  const job = new URL(target);
  const id =
    job.searchParams.get("jobAdId") ||
    /\/zpdetail\/(\d+)\/?$/i.exec(job.pathname)?.[1];
  return id ? JSON.stringify([job.host, id]) : null;
}

function siteKey(raw?: string | null) {
  return beisenKey(raw) ?? mokaKey(raw);
}

function sourceKey(job?: JobSnapshot) {
  return job?.jobId
    ? JSON.stringify([job.sourceType || null, String(job.jobId)])
    : null;
}

const recordQuery = `select a.task_id as taskId, a.confirmed_at as confirmedAt,
  a.source, e.kind as evidenceKind, e.summary as evidenceSummary, a.application_number as applicationNumber, j.title, j.company_name as companyName,
  j.job_id as jobId, j.source_type as sourceType, j.source_url as sourceUrl, t.url as applicationUrl
  from applications a left join application_evidence e on e.task_id=a.task_id join tasks t on t.id=a.task_id left join task_jobs j on j.task_id=t.id`;

export class Applications {
  private profile: Profile;
  private get db() {
    return this.profile.db;
  }
  constructor(profile: Profile) {
    this.profile = profile;
    this.db.exec(`create table if not exists task_jobs (
      task_id text primary key references tasks(id), job_id text, source_type text,
      title text, company_name text, source_url text, source_key text, site_key text
    );
    create index if not exists task_jobs_source on task_jobs(source_key);
    create index if not exists task_jobs_site on task_jobs(site_key);
    create table if not exists applications (
      task_id text primary key references tasks(id), confirmed_at text not null,
      source text not null check(source in ('manual','website')), application_number text
    );
    create table if not exists task_accounts (task_id text primary key references tasks(id), fingerprint text not null);
    create table if not exists task_quotas (task_id text primary key references tasks(id), kind text not null, summary text not null, observed_at text not null);
    create table if not exists application_evidence (task_id text primary key references applications(task_id), kind text not null, summary text not null);
    `);
    const olderMokaTasks = this.db
      .prepare(
        `select t.id,t.url,j.source_url as sourceUrl from tasks t
        left join task_jobs j on j.task_id=t.id where j.site_key is null and
        (t.url like 'https://app.mokahr.com/%' or j.source_url like 'https://app.mokahr.com/%')`,
      )
      .all();
    if (olderMokaTasks.length) {
      const save = this.db
        .prepare(`insert into task_jobs(task_id,site_key) values(?,?)
        on conflict(task_id) do update set site_key=excluded.site_key where task_jobs.site_key is null`);
      this.profile.transaction(() => {
        for (const task of olderMokaTasks) {
          const key =
            mokaKey(String(task.url)) ?? mokaKey(String(task.sourceUrl));
          if (key) save.run(task.id, key);
        }
      });
    }
  }

  account(id: string) {
    return this.db
      .prepare("select fingerprint from task_accounts where task_id=?")
      .get(id)?.fingerprint;
  }

  bindAccount(id: string, fingerprint: string) {
    this.db
      .prepare("insert into task_accounts values(?,?) on conflict do nothing")
      .run(id, fingerprint);
    return this.account(id) === fingerprint;
  }

  observeAccount(id: string, fingerprint: string) {
    // Keep ambiguous sessions out of cross-task matching and history reconciliation.
    this.db
      .prepare(
        `insert into task_accounts values(?,?) on conflict(task_id)
      do update set fingerprint='' where task_accounts.fingerprint<>excluded.fingerprint`,
      )
      .run(id, fingerprint);
  }

  recordQuota(id: string, kind: string, summary: string) {
    this.profile.transaction(() => {
      const row = this.db.prepare("select url from tasks where id=?").get(id);
      if (!row) throw Error("任务不存在");
      this.db
        .prepare(
          "insert into task_jobs(task_id,site_key) values(?,?) on conflict do nothing",
        )
        .run(id, siteKey(String(row.url)));
      this.db
        .prepare(
          `insert into task_quotas values(?,?,?,?)
      on conflict(task_id) do update set kind=excluded.kind,summary=excluded.summary,observed_at=excluded.observed_at
        where excluded.kind<>'manual_quota' or task_quotas.kind='manual_quota'`,
        )
        .run(id, kind, summary, new Date().toISOString());
    });
  }

  outcome(id: string) {
    // Older tasks can refer to the same opening through a login redirect or a listing.
    // Return the ID of the evidence owner so the original receipt remains auditable.
    const row = this.db
      .prepare(
        `select t.url,j.source_key,j.site_key from tasks t
      left join task_jobs j on j.task_id=t.id where t.id=?`,
      )
      .get(id);
    if (!row) return null;
    const evidenceTask = this.matchTask(
      row.site_key ?? siteKey(String(row.url)),
      row.source_key,
      id,
    );
    if (!evidenceTask) return null;
    const application = this.get(evidenceTask);
    if (application)
      return {
        state: "applied",
        application,
        reason: application.evidenceSummary ?? "已确认投递",
      };
    const quota = this.db
      .prepare(
        `select task_id as taskId, case kind when 'manual_quota' then 'manual' else 'website' end as source, kind, summary, observed_at as observedAt from task_quotas where task_id=?`,
      )
      .get(evidenceTask);
    if (quota)
      return {
        state: "quota_blocked",
        application: null,
        reason: quota.summary,
        quota,
      };
    return null;
  }

  private matchTask(
    site: SQLOutputValue,
    source: SQLOutputValue,
    ownTask: string | null,
  ) {
    const row = this.db
      .prepare(
        `select t.id from tasks t
      left join task_jobs j on j.task_id=t.id
      left join applications a on a.task_id=t.id
      left join task_quotas q on q.task_id=t.id
      left join task_accounts other on other.task_id=t.id
      left join task_accounts own on own.task_id=:own
      where (a.task_id is not null or q.task_id is not null) and
        (:own is null or t.id=:own or (a.task_id is not null and own.fingerprint<>'' and own.fingerprint=other.fingerprint)) and
        (t.id=:own or j.site_key=:site or (j.source_key=:source and (j.site_key is null or :site is null)))
      order by (a.task_id is not null) desc, (t.id=:own) desc, a.confirmed_at desc, t.rowid desc limit 1`,
      )
      .get({
        own: ownTask,
        source,
        site,
      });
    return row ? String(row.id) : null;
  }

  existing(url: string, job?: JobSnapshot) {
    return this.matchTask(
      siteKey(url) ?? siteKey(job?.sourceUrl),
      sourceKey(job),
      null,
    );
  }

  createTask(id: string, url: string, job?: JobSnapshot) {
    this.profile.transaction(() => {
      this.db
        .prepare(
          "insert into tasks(id,url,state,result) values(?,?,'running','{}')",
        )
        .run(id, url);
      this.db
        .prepare(
          `insert into task_jobs(task_id,job_id,source_type,title,company_name,source_url,source_key,site_key)
        values(?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          job?.jobId ?? null,
          job?.sourceType ?? null,
          job?.title ?? null,
          job?.companyName ?? null,
          job?.sourceUrl ?? null,
          sourceKey(job),
          siteKey(url) ?? siteKey(job?.sourceUrl),
        );
    });
  }

  get(id: string) {
    return this.db.prepare(recordQuery + " where a.task_id=?").get(id) ?? null;
  }

  list() {
    return this.db
      .prepare(recordQuery + " order by a.confirmed_at desc,a.rowid desc")
      .all();
  }

  confirm(
    id: string,
    source: ConfirmationSource,
    applicationNumber?: string,
    evidence?: { kind: string; summary: string },
  ) {
    return this.profile.transaction(() => {
      const task = this.db.prepare("select url from tasks where id=?").get(id);
      if (!task) throw Error("任务不存在");
      // Older installations have tasks without snapshots. Preserve their original URL.
      this.db
        .prepare(
          "insert into task_jobs(task_id,site_key) values(?,?) on conflict(task_id) do update set site_key=coalesce(task_jobs.site_key,excluded.site_key)",
        )
        .run(id, siteKey(String(task.url)));
      this.db
        .prepare(
          `insert into applications(task_id,confirmed_at,source,application_number) values(?,?,?,?)
        on conflict(task_id) do update set source='website',
          application_number=coalesce(applications.application_number, excluded.application_number)
        where excluded.source='website'`,
        )
        .run(id, new Date().toISOString(), source, applicationNumber ?? null);
      if (evidence && source === "website")
        this.db
          .prepare(
            `insert into application_evidence values(?,?,?) on conflict(task_id) do nothing`,
          )
          .run(id, evidence.kind, evidence.summary);
      return this.get(id);
    });
  }

  decorateJobs<T extends JobSnapshot>(jobs: T[], excludeApplied = false) {
    const identities = jobs.map((job) => ({
      source: sourceKey(job),
      site: siteKey(job.applicationUrl) ?? siteKey(job.sourceUrl),
    }));
    const matches = this.db
      .prepare(
        `with wanted as (
      select cast(key as integer) as position, value->>'$.source' as source, value->>'$.site' as site from json_each(?)
    ) select w.position, j.task_id as taskId, a.source, a.confirmed_at as confirmedAt,
        q.kind as quotaKind, q.summary as quotaReason, q.observed_at as observedAt
      from wanted w join task_jobs j on j.site_key=w.site or
        (j.source_key=w.source and (j.site_key is null or w.site is null))
      left join applications a on a.task_id=j.task_id
      left join task_quotas q on q.task_id=j.task_id
      where a.task_id is not null or q.task_id is not null
      order by (a.task_id is not null) desc, a.confirmed_at desc, a.rowid desc, q.observed_at desc`,
      )
      .all(JSON.stringify(identities));
    const latest = new Map<number, (typeof matches)[number]>();
    for (const match of matches) {
      if (!latest.has(Number(match.position)))
        latest.set(Number(match.position), match);
    }
    const marked = jobs.map((job, i) => {
      const match = latest.get(i);
      const application = match?.source
        ? {
            taskId: match.taskId,
            confirmedAt: match.confirmedAt,
            source: match.source,
          }
        : null;
      return {
        ...job,
        application,
        ...(match && { state: application ? "applied" : "quota_blocked" }),
        ...(match &&
          !application && {
            quota: {
              taskId: match.taskId,
              source: match.quotaKind === "manual_quota" ? "manual" : "website",
              kind: match.quotaKind,
              summary: match.quotaReason,
              observedAt: match.observedAt,
            },
          }),
      };
    });
    return {
      jobs: excludeApplied ? marked.filter((job) => !job.application) : marked,
      excludedAppliedCount: excludeApplied
        ? marked.filter((job) => job.application).length
        : 0,
    };
  }
}
