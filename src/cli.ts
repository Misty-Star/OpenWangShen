#!/usr/bin/env node
import { initWorkspace } from "./init.ts";
import { runSmsServeCli } from "./sms-server.ts";
import { kindFor, schema } from "./profile.ts";
import {
  getFieldSnapshot,
  getFieldEditResults,
  rejectTaskFieldEdits,
} from "./page-fields.ts";
import { acceptFacts, suggestFacts } from "./fact-suggestions.ts";
import {
  isAttachmentRole,
  listAttachments,
  registerAttachment,
} from "./attachment-paths.ts";
import { Store } from "./store.ts";
import type { JobSnapshot } from "./applications.ts";
import { drive, readFields } from "./browser.ts";
import {
  captureSubmissionPreview,
  captureLiveSubmissionReview,
  submissionReview,
} from "./submission-review.ts";
import {
  handleWorkerRead,
  initializeWorkerReads,
  requestWorkerRead,
} from "./worker-reads.ts";
import {
  observeTaskAccount,
  expectedAccount,
  reconcileHistory,
} from "./application-history.ts";
import { monitorSubmission } from "./submission-monitor.ts";
import {
  checkBeisenJobPreflight,
  filterLiveBeisenJobs,
} from "./job-preflight.ts";
import { submitApplicationInPage } from "./submit.ts";
import { applicationSession, enterApplication } from "./beisen-application.ts";
import {
  isMokaUrl,
  mokaKey,
  parseMokaJob,
  prepareMokaApplication,
} from "./moka-navigation.ts";
import {
  addMaterial,
  search,
  resolveGap,
  resolveGapsForResume,
} from "./material.ts";
import { launchProfile } from "./runtime.ts";
import { captchaKey, solveGeeTestIfPresent } from "./capsolver.ts";
import {
  zhiwukongAggregate,
  zhiwukongBeisenJobs,
  zhiwukongMokaJobs,
  zhiwukongJobDetail,
  zhiwukongJobs,
  ZhiwukongApiError,
} from "./zhiwukong-jobs.ts";
import {
  loginZhiwukong,
  readZhiwukongSession,
  ZhiwukongLoginError,
} from "./zhiwukong-login.ts";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { resolve, join, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs, parseEnv } from "node:util";

process.umask(0o077);

const home = resolve(
  process.env.WANGSHEN_HOME || join(homedir(), ".local/share/wangshen"),
);
mkdirSync(home, { recursive: true, mode: 0o700 });
const s = new Store(join(home, "materials.sqlite"));
const cliArgs = process.argv.slice(2);
const [cmd, a, b, ...rest] = cliArgs.filter(
  (x) => !["--json", "--stdin"].includes(x),
);
function taskStatus(id: string) {
  const row = s.db.prepare("select * from tasks where id=?").get(id);
  if (!row) throw Error("任务不存在");
  return { id, ...JSON.parse(String(row.result)), state: row.state };
}
function status(id: string) {
  const last = taskStatus(id);
  const outcome = s.applications.outcome(id);
  const editResults = getFieldEditResults(s, id);
  return {
    ...last,
    ...(editResults.length && { editResults }),
    application: null,
    ...(outcome && {
      formState: last.formState ?? last.state,
      gaps: [],
      ...outcome,
    }),
  };
}
function update(id: string, r: any) {
  s.db
    .prepare("update tasks set state=?,result=? where id=?")
    .run(r.state, JSON.stringify(r), id);
}
async function worker(id: string) {
  const row = s.db.prepare("select url from tasks where id=?").get(id)!;
  let context;
  let receipts: Awaited<ReturnType<typeof monitorSubmission>> | undefined;
  try {
    if (existsSync(".env")) {
      const file = parseEnv(readFileSync(".env", "utf8"));
      for (const key of [
        "WANGSHEN_SMS_PHONE",
        "WANGSHEN_SMS_WEBHOOK_URL",
        "QUERY_TOKEN",
        "CAPSOLVER_API_KEY",
        "WANGSHEN_OTP_COMMAND",
        "WANGSHEN_OTP_ORIGIN",
      ]) {
        if (process.env[key] === undefined && file[key] !== undefined)
          process.env[key] = file[key];
      }
    }
    context = await launchProfile(
      join(home, "browser"),
      process.env.WANGSHEN_HEADLESS === "1",
    );
    let page = context.pages()[0] || (await context.newPage());
    page.setDefaultTimeout(5000);
    observeTaskAccount(s, id, page, String(row.url));
    receipts = await monitorSubmission(
      page,
      String(row.url),
      (evidence) => {
        s.applications.confirm(
          id,
          "website",
          evidence.applicationNumber,
          evidence,
        );
      },
      (evidence) =>
        s.applications.recordQuota(id, evidence.kind, evidence.summary),
    );
    await page.goto(String(row.url), { waitUntil: "domcontentloaded" });
    const origin = new URL(String(row.url)).origin;
    const moka = isMokaUrl(String(row.url));
    const mokaTarget = parseMokaJob(String(row.url));
    const session = moka ? null : applicationSession(page, String(row.url));
    initializeWorkerReads(s);
    while (!page.isClosed()) {
      const state = taskStatus(id).state;
      if (state === "closing") break;
      await handleWorkerRead(s, id, async (kind, account) => {
        if (kind === "history")
          return reconcileHistory(s, id, page.context(), account);
        if (kind === "submit") {
          const activePage =
            page
              .context()
              .pages()
              .find(
                (p) =>
                  !p.isClosed() &&
                  p.url() !== "about:blank" &&
                  URL.parse(p.url())?.origin === origin,
              ) ?? page;
          return submitApplicationInPage(activePage, s, id, String(row.url));
        }
        const popups = [];
        for (const candidate of page.context().pages()) {
          if (
            candidate !== page &&
            (await candidate.opener()) === page &&
            URL.parse(candidate.url())?.origin === origin
          )
            popups.push(candidate);
        }
        for (const candidate of [...popups.reverse(), page]) {
          if (URL.parse(candidate.url())?.origin !== origin) continue;
          const review = moka
            ? await captureLiveSubmissionReview(candidate, s, id, readFields)
            : await captureSubmissionPreview(candidate, s, id);
          if (review) return review;
        }
        throw Error("任务窗口尚未显示可识别的最终预览");
      });
      if (state === "running" && !s.applications.outcome(id)) {
        const cancel = new AbortController();
        const monitor = setInterval(() => {
          if (taskStatus(id).state === "closing" || session?.page.isClosed())
            cancel.abort();
        }, 250);
        let entry;
        try {
          if (moka) {
            if (!mokaTarget) {
              entry = {
                state: "needs_review",
                reason: "请使用包含具体岗位的 Moka 招聘链接",
                gaps: [],
              };
            } else {
              const ready = await prepareMokaApplication(page, String(row.url));
              if (
                ready.page !== page &&
                mokaKey(ready.page.url()) === mokaKey(String(row.url))
              ) {
                page = ready.page;
                page.setDefaultTimeout(5000);
                await receipts.follow(page);
              }
              if (ready.state === "login_required") {
                entry = {
                  state: "login_required",
                  reason: ready.reason,
                  gaps: [],
                };
              } else if (ready.state === "blocked") {
                const preview =
                  mokaKey(page.url()) === mokaKey(String(row.url))
                    ? await captureSubmissionPreview(page, s, id)
                    : null;
                entry = preview
                  ? {
                      state: preview.differences
                        ? "needs_review"
                        : "ready_for_review",
                      review: preview,
                      gaps: [],
                    }
                  : { state: "needs_review", reason: ready.reason, gaps: [] };
              }
            }
          } else {
            entry =
              session &&
              (await enterApplication(session, origin, cancel.signal));
          }
        } finally {
          clearInterval(monitor);
        }
        if (session && page !== session.page) {
          page = session.page;
          observeTaskAccount(s, id, page, String(row.url));
          await receipts.follow(page);
        }
        if (taskStatus(id).state === "closing") break;
        if (entry || new URL(page.url()).origin !== origin)
          rejectTaskFieldEdits(s, id, "step_changed");
        let r =
          entry ??
          (new URL(page.url()).origin === origin
            ? await drive(page, s, id)
            : { state: "needs_review", reason: "请在原申请站点继续填写" });
        if (!moka && r.state === "login_required" && captchaKey()) {
          try {
            if (await solveGeeTestIfPresent(page, { wait: true })) {
              r = await drive(page, s, id);
            }
          } catch (error) {
            r = {
              state: "needs_review",
              reason: error instanceof Error ? error.message : "验证码处理失败",
            };
          }
        }
        if (
          !moka &&
          !entry &&
          r.state === "login_required" &&
          process.env.WANGSHEN_OTP_COMMAND &&
          isAbsolute(process.env.WANGSHEN_OTP_COMMAND) &&
          new URL(page.url()).origin === process.env.WANGSHEN_OTP_ORIGIN
        ) {
          const code = page.getByRole("textbox", {
            name: /短信验证码|SMS code/i,
          });
          const send = page.getByRole("button", {
            name: /^(获取验证码|发送验证码)$/,
          });
          if (
            (await code.count()) === 1 &&
            (await send.count()) === 1 &&
            (await send.isEnabled())
          ) {
            const since = new Date().toISOString();
            try {
              await send.click();
              const otp = execFileSync(process.env.WANGSHEN_OTP_COMMAND, [], {
                input: JSON.stringify({
                  origin: process.env.WANGSHEN_OTP_ORIGIN,
                  since,
                }),
                encoding: "utf8",
                timeout: 60000,
                maxBuffer: 1024,
                stdio: ["pipe", "pipe", "ignore"],
              }).trim();
              if (
                /^\d{4,8}$/.test(otp) &&
                new URL(page.url()).origin === process.env.WANGSHEN_OTP_ORIGIN
              ) {
                await code.fill(otp);
                const login = page.getByRole("button", {
                  name: /^(登录|登入|Login)$/i,
                });
                if ((await login.count()) === 1) {
                  await login.click();
                  await code.waitFor({ state: "hidden", timeout: 3000 });
                  r = await drive(page, s, id);
                }
              }
            } catch {
              /* Fall back to the visible login page. */
            }
          }
        }
        if (taskStatus(id).state === "closing") break;
        update(id, r);
      }
      await wait(200);
    }
  } catch {
    s.profile.transaction(() => {
      if (taskStatus(id).state !== "closing")
        update(id, {
          state: "needs_review",
          reason:
            "浏览器无法启动或页面操作中断；请检查浏览器安装、显示环境和网址",
        });
    });
  } finally {
    await receipts?.stop();
    await context?.close().catch(() => {});
    s.profile.transaction(() => {
      const last = taskStatus(id);
      rejectTaskFieldEdits(s, id, "worker_ended");
      update(id, {
        ...last,
        closed: true,
        state: last.state === "closing" ? "closed" : last.state,
      });
    });
  }
}
async function start(id: string) {
  const sub = spawn(process.execPath, [process.argv[1], "_worker", id], {
    detached: true,
    stdio: "ignore",
  });
  sub.unref();
  return await poll(id);
}
async function poll(id: string) {
  for (;;) {
    const r = status(id);
    if (!["running", "closing"].includes(r.state)) return r;
    await wait(200);
  }
}
async function fill(raw: string, job?: JobSnapshot) {
  const url = URL.parse(raw);
  if (!url || !["https:", "http:"].includes(url.protocol))
    throw Error("需要 HTTP(S) 岗位网址");
  const existing = s.applications.existing(url.href, job);
  if (existing) return { ...status(existing), reusedTask: true };
  const blocked = await checkBeisenJobPreflight(url.href);
  if (blocked?.closed) {
    const id = randomUUID();
    s.applications.createTask(id, url.href, job);
    update(id, {
      state: "needs_review",
      formState: "needs_review",
      reason: blocked.reason,
      gaps: [],
      closed: true,
    });
    return status(id);
  }
  const id = randomUUID();
  s.applications.createTask(id, url.href, job);
  return start(id);
}
async function jobs(action: string, args: string[]) {
  const sessionPath = join(home, "zhiwukong-session.json");
  if (action === "login" && !args.length) {
    await loginZhiwukong(sessionPath);
    return { state: "logged_in" };
  }
  if (action === "logout" && !args.length) {
    rmSync(sessionPath, { force: true });
    return { state: "logged_out" };
  }
  if (
    (action === "detail" || action === "fill") &&
    args.length >= 1 &&
    args.length <= 2
  ) {
    const [id, sourceType] = args.map((arg) => arg.trim());
    const detail = await zhiwukongJobDetail(
      id,
      sourceType,
      readZhiwukongSession(sessionPath),
    );
    if (action === "detail") return detail;
    if (
      detail.jobId !== id ||
      (sourceType && detail.sourceType && detail.sourceType !== sourceType)
    )
      throw new ZhiwukongApiError("岗位详情与所选岗位不匹配");
    const applicationUrl = detail.applicationUrl?.trim();
    const sourceUrl = detail.sourceUrl?.trim();
    const applicationKey = mokaKey(applicationUrl);
    const sourceKey = mokaKey(sourceUrl);
    if (applicationKey && sourceKey && applicationKey !== sourceKey)
      throw new ZhiwukongApiError("Moka 申请链接与岗位详情链接不一致");
    const url = sourceKey && !applicationKey ? sourceUrl : applicationUrl;
    if (!url) throw new ZhiwukongApiError("该岗位未提供申请链接");
    return fill(url.startsWith("//") ? "https:" + url : url, {
      ...detail,
      sourceType: detail.sourceType ?? sourceType ?? null,
    });
  }
  if (action === "filters" && !args.length) {
    return zhiwukongAggregate(readZhiwukongSession(sessionPath));
  }
  if (action === "search" || action === "recommend") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        page: { type: "string" },
        "page-size": { type: "string" },
        city: { type: "string", multiple: true },
        "job-type": { type: "string", multiple: true },
        "auto-apply": { type: "boolean" },
        "exclude-applied": { type: "boolean" },
        "check-live": { type: "boolean" },
        platform: { type: "string" },
        "scan-pages": { type: "string" },
      },
    });
    const keyword = positionals.join(" ").trim();
    if (action === "search" && !keyword) throw Error("请输入岗位搜索关键词");
    if (action === "recommend" && keyword) throw Error("无效的推荐命令参数");
    const platform = values.platform;
    if (
      platform !== undefined &&
      platform !== "beisen" &&
      platform !== "moka"
    ) {
      throw Error("无效的招聘平台，当前支持 beisen 和 moka");
    }
    const scanPages = values["scan-pages"];
    if (scanPages !== undefined && platform === undefined) {
      throw Error("需要指定 --platform 才能使用 --scan-pages");
    }
    const session = readZhiwukongSession(sessionPath);
    if (!session) throw Error("需要先运行 wangshen jobs login 扫码登录");
    const options = {
      keyword,
      pageNo: Number(values.page ?? 1),
      pageSize: Number(values["page-size"] ?? 50),
      workCityCodes: values.city,
      jobTypeCodes: values["job-type"],
      autoApplySupport: values["auto-apply"],
    };
    const page = platform
      ? await (platform === "beisen" ? zhiwukongBeisenJobs : zhiwukongMokaJobs)(
          options,
          session,
          scanPages === undefined ? undefined : Number(scanPages),
        )
      : await zhiwukongJobs(options, session);
    const decorated = s.applications.decorateJobs(
      page.jobs,
      values["exclude-applied"],
    );
    if (!values["check-live"]) {
      return { ...page, ...decorated };
    }
    const live = await filterLiveBeisenJobs(decorated.jobs);
    return {
      ...page,
      ...decorated,
      jobs: live.jobs,
      filteredClosedCount: live.filteredClosedCount,
    };
  }
  throw Error("未知岗位命令或参数，请使用 --help");
}
async function main() {
  switch (cmd) {
    case "init":
      return initWorkspace(
        a === undefined ? [] : [a, ...(b === undefined ? [] : [b, ...rest])],
        resolve(import.meta.dirname, ".."),
      );
    case "sms-serve":
      await runSmsServeCli(
        a === undefined ? [] : [a, ...(b === undefined ? [] : [b, ...rest])],
      );
      return;
    case "jobs":
      return jobs(a, b === undefined ? [] : [b, ...rest]);
    case "import":
      return s.import(readFileSync(a, "utf8"), realpathSync(a));
    case "attachment":
      if (a === "list" && !b && !rest.length) return listAttachments(s);
      if (a === "add" && b) {
        if (!rest.length) return registerAttachment(s, b);
        if (rest.length === 2 && rest[0] === "--default") {
          if (!isAttachmentRole(rest[1]))
            throw Error("无效的默认附件类型，仅支持 resume 或 photo");
          return registerAttachment(s, b, rest[1]);
        }
        throw Error("用法：attachment add <path> [--default resume|photo]");
      }
      if (a === "default" && b && rest.length === 1) {
        if (!isAttachmentRole(b))
          throw Error("无效的默认附件类型，仅支持 resume 或 photo");
        return registerAttachment(s, rest[0], b);
      }
      break;
    case "records":
      if (rest.length) break;
      if (a === "schema" && !b) return schema;
      if (a === "list") return s.profile.list(b ? kindFor(b) : undefined);
      if (a === "show" && b) return s.profile.show(b);
      if (a === "delete" && b) return s.profile.delete(b);
      if (a === "apply" && !b)
        return s.profile.apply(JSON.parse(readFileSync(0, "utf8")));
      break;
    case "material":
      if (a === "show" && b) return s.profile.passages(b);
      if (a === "add") return addMaterial(s, b);
      if (a === "search") return search(s, b);
      break;
    case "facts":
      if (a === "suggest" && b && !rest.length) return suggestFacts(s, b);
      if (a === "accept" && b && !rest.length && cliArgs.includes("--stdin"))
        return acceptFacts(s, b, JSON.parse(readFileSync(0, "utf8")));
      if (a === "search" && b?.trim())
        return [
          ...s.profile.search(b),
          ...s.db
            .prepare(
              "select rowid as id,* from facts f where (instr(label,?) or instr(section,?)) and not exists(select 1 from legacy_records l where l.section=f.section and l.entity=f.entity) limit 50",
            )
            .all(b, b),
        ].slice(0, 50);
      break;
    case "tasks": {
      if (a !== "list") break;
      const ids = b
        ? [b, ...rest]
        : s.db
            .prepare("select id from tasks order by rowid desc")
            .all()
            .map((row) => String(row.id));
      return ids.map((id) => {
        const { state, formState, reason, application, quota, closed } =
          status(id);
        return { id, state, formState, reason, application, quota, closed };
      });
    }
    case "status":
      return status(a);
    case "review": {
      const stdin = cliArgs.includes("--stdin");
      if (!a || (b && b !== "--live") || rest.length || (b && stdin))
        throw Error("需要 review <task> [--live | --stdin]");
      taskStatus(a);
      if (b === "--live") return requestWorkerRead(s, a, "preview");
      return submissionReview(
        s,
        a,
        stdin ? JSON.parse(readFileSync(0, "utf8")) : undefined,
      );
    }
    case "fields": {
      if (!a || (b && (b !== "--section" || rest.length !== 1)))
        throw Error("需要 fields <task> [--section <区块>]");
      taskStatus(a);
      const snapshot = getFieldSnapshot(s, a);
      if (!snapshot)
        return {
          task: a,
          revision: null,
          sections: [],
          reason: "任务尚无字段快照，请先运行 resume",
        };
      return {
        task: a,
        ...snapshot,
        sections: b
          ? snapshot.sections.filter(({ section }) => section === rest[0])
          : snapshot.sections,
      };
    }
    case "gaps": {
      const result = status(a);
      const gaps = result.gaps ?? [];
      if (b === "--context" && !rest.length)
        return { gaps, sectionContexts: result.sectionContexts ?? [] };
      if (b) throw Error("用法：gaps <task> [--context]");
      return gaps;
    }
    case "resolve":
      return resolveGap(s, a, b, JSON.parse(readFileSync(0, "utf8")));
    case "applications":
      if (a === "list" && !b) return s.applications.list();
      if (
        a === "recheck" &&
        b &&
        (!rest.length || (rest.length === 2 && rest[0] === "--account"))
      ) {
        const last = status(b);
        if (last.application) return last;
        const row = s.db.prepare("select url from tasks where id=?").get(b)!;
        const account = rest.length
          ? expectedAccount(String(row.url), rest[1])
          : undefined;
        if (!last.closed) return requestWorkerRead(s, b, "history", account);
        const context = await launchProfile(join(home, "browser"), true);
        try {
          return await reconcileHistory(s, b, context, account);
        } finally {
          await context.close();
        }
      }
      if (a === "quota" && b && rest.length === 1) {
        const reason = rest[0].trim();
        if (!reason || reason.length > 220)
          throw Error("需要 1 到 220 字的官网限投原因");
        s.applications.recordQuota(b, "manual_quota", reason);
        return status(b);
      }
      if (a === "confirm" && b && !rest.length)
        return s.applications.confirm(b, "manual");
      break;
    case "fill":
      return fill(a);
    case "resume": {
      if (!a || b) throw Error("用法：resume <task> [--stdin]");
      const last = status(a);
      if (last.application || last.quota) return last;
      if (cliArgs.includes("--stdin")) {
        const payload = JSON.parse(readFileSync(0, "utf8"));
        const closed = resolveGapsForResume(s, a, payload);
        return closed ? start(a) : poll(a);
      }
      const restart = s.profile.transaction(() => {
        const current = status(a);
        if (
          current.application ||
          current.quota ||
          ["running", "closing"].includes(current.state)
        )
          return false;
        update(a, { state: "running" });
        return current.closed;
      });
      return restart ? start(a) : poll(a);
    }
    case "submit": {
      const flags = b === undefined ? [] : [b, ...rest];
      if (!a || flags.some((f) => f !== "--force" && f !== "--close"))
        throw Error("用法：submit <task> [--force] [--close]");
      const force = flags.includes("--force");
      const wantClose = flags.includes("--close");
      const closeIfTerminal = async () => {
        const cur = status(a);
        if (wantClose && !cur.closed && (cur.application || cur.quota)) {
          s.profile.transaction(() => {
            const last = taskStatus(a);
            if (!last.closed)
              update(a, {
                ...last,
                formState: last.formState ?? last.state,
                state: "closing",
              });
          });
          while (taskStatus(a).state === "closing") await wait(200);
        }
        return status(a);
      };
      const current = status(a);
      if (current.application || current.quota) return closeIfTerminal();
      if (!force) {
        if ((current.requiredFields?.remaining ?? 0) > 0)
          throw Error(
            "任务仍有未填完的必填项，请先运行 wangshen gaps/resume（或加 --force）",
          );
        if (!["ready_for_review", "needs_review"].includes(current.state))
          throw Error("任务当前未处于可提交状态，请先核对状态（或加 --force）");
      }
      if (current.closed)
        throw Error("任务窗口已关闭，请先运行 wangshen resume 打开窗口后再提交");
      await requestWorkerRead(s, a, "submit");
      return closeIfTerminal();
    }
    case "close": {
      s.profile.transaction(() => {
        const last = taskStatus(a);
        if (!last.closed)
          update(a, {
            ...last,
            formState: last.formState ?? last.state,
            state: "closing",
          });
      });
      while (taskStatus(a).state === "closing") await wait(200);
      return status(a);
    }
    case "_worker":
      await worker(a);
      return;
    case "--help":
    case undefined:
      return {
        commands: [
          "init [dir] [--force] [--offline-skill]",
          "sms-serve [--lan] [--host <ip>] [--port <port>] [--no-write-env]",
          "import <csv>",
          "attachment add <path> [--default resume|photo] | default <resume|photo> <path> | list",
          "material add|search|show <argument>",
          "records schema | list [kind] | show <id> | apply --stdin | delete <id>",
          "facts search <query>",
          "facts suggest <task> | facts accept <task> --stdin",
          "jobs login|logout",
          "jobs recommend [--page N] [--page-size N] [--city CODE] [--job-type CODE] [--auto-apply] [--exclude-applied] [--check-live] [--platform beisen|moka [--scan-pages N]]",
          "jobs search <keyword> [--page N] [--page-size N] [--city CODE] [--job-type CODE] [--auto-apply] [--exclude-applied] [--check-live] [--platform beisen|moka [--scan-pages N]]",
          "jobs detail <job-id> [source-type]",
          "jobs fill <job-id> [source-type]",
          "jobs filters",
          "fill <url>",
          "submit <task> [--force] [--close]",
          "applications list | confirm <task> | quota <task> <reason> | recheck <task> [--account <UserId>]",
          "tasks list [task ...]",
          "status|close <task>",
          "gaps <task> [--context]",
          "fields <task> [--section <区块>]",
          "review <task> [--live | --stdin]",
          "resume <task> [--stdin]",
          "resolve <task> <field> --stdin",
        ],
      };
  }
  throw Error("未知命令，请使用 --help");
}
try {
  const r = await main();
  if (r !== undefined) console.log(JSON.stringify(r));
} catch (e) {
  const jobError =
    e instanceof ZhiwukongApiError || e instanceof ZhiwukongLoginError;
  const errorCode = (e as NodeJS.ErrnoException)?.code;
  console.error(
    JSON.stringify({
      error:
        e instanceof ZhiwukongApiError && e.loginRequired
          ? "职悟空登录已失效，请运行 wangshen jobs login 后重试"
          : cmd === "jobs" && errorCode?.startsWith?.("ERR_PARSE_ARGS_")
            ? "无效的岗位查询选项，请使用 wangshen --help"
            : e instanceof Error &&
                (jobError ||
                  /^(任务|需要|未知|无效|事实|偏好|支持|材料|请输入|字段|预览|页面|未在|无法|用法|附件|addRows|skipRows|无法跳过|无法新增)/.test(
                    e.message,
                  ))
              ? e.message
              : "命令失败，请检查参数或文件",
      code: e instanceof ZhiwukongApiError ? e.code : undefined,
    }),
  );
  process.exitCode = 1;
}
