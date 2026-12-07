import { randomUUID } from "node:crypto";
import type { Page, Request, Response } from "playwright";
import { quotaReason } from "./application-quota.ts";
import { jobTarget } from "./beisen-navigation.ts";
import { isMokaUrl, mokaKey, parseMokaJob } from "./moka-navigation.ts";
import {
  captchaKey,
  resetGeeTestState,
  solveGeeTestIfPresent,
} from "./capsolver.ts";

export interface SubmissionEvidence {
  kind: "site_receipt" | "beisen_api";
  summary: string;
  applicationNumber?: string;
}

interface Signal {
  type: "action" | "continue" | "receipt" | "cancel" | "quota";
  summary?: string;
  url: string;
  applicationNumber?: string;
}

function jobId(url: URL) {
  for (const key of ["jobAdId", "jobId", "jobNumber", "positionId"]) {
    const value = url.searchParams.get(key);
    if (value) return value;
  }
  return /\/(?:zpdetail|jobs?|positions?)\/([\w-]*\d[\w-]*)(?:\/|$)/i.exec(
    url.pathname,
  )?.[1];
}

// Installed in each same-origin top-level document. Observe only. No submit,
// confirmation, agreement, fetch, or navigation is initiated by this script.
function observeReceipt({
  binding,
  origin,
  moka,
}: {
  binding: string;
  origin: string;
  moka: boolean;
}) {
  if (window !== window.top || location.origin !== origin) return;
  const globals = window as unknown as Record<string, any>;
  const key = binding + "_observer";
  if (globals[key]) return;
  const send = (
    type: Signal["type"],
    applicationNumber?: string,
    summary?: string,
  ) =>
    globals[binding]({
      type,
      url: location.href,
      applicationNumber,
      summary,
    }).catch(() => {});
  const visible = (el: Element) =>
    !el.closest('[hidden],[aria-hidden="true"]') &&
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const mokaThanks = '[class*="apply-thanks-"]';
  const mokaDialog = '[role="dialog"],[class*="sd-Modal-modal-"]';
  const mokaResultTitle =
    /^(?:成功|Success|申请成功|投递成功|Application submitted)$/i;
  const selectors =
    'h1,h2,h3,[role="heading"],[role="alert"],[role="status"],[role="dialog"],[class*="success"],[class*="thanks"],[class*="result"],[class*="toast"],[class*="message"],main p';
  const success =
    /^(?:(?:您[的已]?|你[的已]?)?(?:简历投递|简历提交|职位申请|岗位申请|投递申请|申请提交|申请|投递)(?:已)?成功|(?:我们已收到|已收到)(?:您的|你的)申请|(?:您的|你的)?申请已(?:成功)?提交|application (?:submitted(?: successfully)?|received)|your application has been (?:submitted|received))[！!。.,，\s]*$/i;
  function receiptTitle(text: string) {
    return text
      .trim()
      .split(/[\n！!。]|[，,\s]+(?=\d+\s*(?:秒|s)\s*后)/, 1)[0]
      .trim();
  }
  function receipts() {
    const results = [];
    if (moka) {
      for (const title of document.querySelectorAll<HTMLElement>(
        mokaThanks + ' [class*="title-"]',
      )) {
        if (!visible(title)) continue;
        const heading = receiptTitle(title.innerText);
        if (!mokaResultTitle.test(heading)) continue;
        const text = title.closest<HTMLElement>(mokaThanks)!.innerText;
        results.push({ title: heading, text });
      }
      return results;
    }
    const candidates = new Set(
      document.querySelectorAll<HTMLElement>(selectors),
    );
    // Some result pages render the receipt as plain text with no semantic role or class.
    if (document.body) {
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.nodeValue ?? "";
        if (
          value.length <= 400 &&
          success.test(receiptTitle(value)) &&
          node.parentElement instanceof HTMLElement
        )
          candidates.add(node.parentElement);
      }
    }
    for (const el of candidates) {
      if (!visible(el)) continue;
      const text = el.innerText?.trim();
      if (!text || text.length > 400) continue;
      const title = receiptTitle(text);
      if (success.test(title)) results.push({ title, text });
    }
    return results;
  }
  // Apply baseline locally so an earlier receipt cannot certify a later click.
  let previous: Set<string> = new Set();
  let previousQuota = new Set<string>();
  const quotas = () => {
    const currentQuota = new Set<string>();
    for (const node of document.querySelectorAll<HTMLElement>(
      '[role="alert"],[role="dialog"],[role="status"],.phoenix-modal,[class*="toast"],[class*="message"],[class*="Modal"],[class*="modal"]',
    )) {
      if (!visible(node)) continue;
      const lines = node.innerText?.split("\n") ?? [];
      for (const line of lines) {
        if (
          line.length > 220 ||
          !/上限|用完|已满|限额|最大数|继续投递/.test(line)
        )
          continue;
        currentQuota.add(line);
      }
    }
    if (moka) {
      for (const node of document.querySelectorAll<HTMLElement>(mokaDialog)) {
        if (!visible(node)) continue;
        const lines = (node.innerText ?? "")
          .split("\n")
          .map((line) => line.trim());
        if (lines.includes("已达到投递限制"))
          currentQuota.add("已达到投递限制");
      }
    }
    return currentQuota;
  };
  const scan = () => {
    const currentQuota = quotas();
    for (const line of currentQuota)
      if (!previousQuota.has(line)) void send("quota", undefined, line);
    previousQuota = currentQuota;
    const current = receipts();
    for (const { title, text } of current) {
      if (previous.has(title)) continue;
      const number =
        /(?:申请(?:编号|号)|application (?:id|number))\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,63})\b/i.exec(
          text,
        )?.[1];
      void send("receipt", number);
    }
    previous = new Set(current.map((item) => item.title));
  };
  const click = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    // Interacting with the verification dialog is part of the pending submission.
    if (event.target.closest('[class*="geetest_"]')) return;
    const button = event.target.closest<HTMLElement>(
      'button,[role="button"],input[type="submit"],a,[class*="STFooterConfirmButton"]',
    );
    if (!button) return;
    const label = (
      button.innerText ||
      (button as HTMLInputElement).value ||
      button.getAttribute("aria-label") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    if (moka) {
      const preview = button.closest(".apply-form-preview");
      if (
        visible(button) &&
        !button.matches(':disabled,[aria-disabled="true"]') &&
        preview &&
        button.matches(".btn-ok") &&
        preview.querySelector(".btn-cancel")
      ) {
        previous = new Set(receipts().map((item) => item.title));
        previousQuota = quotas();
        void send("action");
      } else if (
        button.closest(mokaDialog) &&
        /^(?:继续投递|确认投递|确认提交|验证并提交|获取验证码|重新获取(?:（\d+）)?|滑块验证码生成失败，请点击重试|我已确认|确定|确认|Continue|Confirm|Confirm submission|Verify and submit|Get verification code)$/i.test(
          label,
        )
      ) {
        void send("continue");
      } else if (button.matches("a[href],button,[role=button]")) {
        void send("cancel");
      }
      return;
    }
    const final =
      /^(?:提交申请|提交简历|确认投递|继续投递|直接投递|continue application|apply directly|confirm application|确认并投递|确认提交|预览并提交|提交|submit(?: application)?|send application)$/i.test(
        label,
      ) ||
      (button.matches('[class*="STFooterConfirmButton"]') &&
        /预览.*提交|提交.*预览/.test(label)) ||
      (button.closest("form") &&
        /^(?:投递简历|立即投递|申请职位|apply now)$/i.test(label)) ||
      (button.closest('[role="dialog"],.phoenix-modal') &&
        /^(?:确定|确认|confirm)$/i.test(label) &&
        /投递|提交申请|submit application/i.test(
          button.closest('[role="dialog"],.phoenix-modal')!.textContent || "",
        )) ||
      button.matches(
        'button[data-test="applyResumeBtn"],.apply-form-preview .btn-ok',
      );
    if (final) {
      previous = new Set(receipts().map((item) => item.title));
      void send("action");
    } else if (button.matches("a[href],button,[role=button]")) {
      void send("cancel");
    }
  };
  document.addEventListener("click", click, true);
  const observer = new MutationObserver(scan);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "style", "class", "aria-hidden"],
  });
  if (moka) window.addEventListener("hashchange", scan);
  globals[key] = () => {
    observer.disconnect();
    document.removeEventListener("click", click, true);
    if (moka) window.removeEventListener("hashchange", scan);
  };
  scan();
}

export async function monitorSubmission(
  page: Page,
  raw: string,
  onConfirmed: (evidence: SubmissionEvidence) => void,
  onQuota?: (evidence: { kind: string; summary: string }) => void,
) {
  const target = new URL(jobTarget(raw) ?? raw);
  const expectedId = jobId(target);
  const beisen = target.hostname.endsWith(".zhiye.com");
  const moka = isMokaUrl(target.href);
  const expectedMokaKey = mokaKey(target.href);
  const context = page.context();
  const binding = "__fjReceipt_" + randomUUID().replaceAll("-", "");
  let active = page;
  type Attempt = {
    at: number;
    opener: Page;
    waiting: number;
    receipt?: SubmissionEvidence;
    captchaFailed?: WeakSet<Page>;
  };
  let action: Attempt | undefined;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  let popup: Page | undefined;
  let done = false;
  let stopped = false;
  const pending = new Set<Promise<void>>();
  const submitRequests = new Map<
    Request,
    { owner: Page; attempt: Attempt; matched: boolean }
  >();
  const isCurrent = (candidate: Page) =>
    candidate === active || candidate === popup;
  function matches(rawUrl: string) {
    if (moka) return !!expectedMokaKey && mokaKey(rawUrl) === expectedMokaKey;
    const url = new URL(rawUrl);
    const id = jobId(url);
    return (
      url.origin === target.origin && !(id && expectedId && id !== expectedId)
    );
  }
  function allowed(candidate: Page) {
    return (
      !done && !stopped && isCurrent(candidate) && matches(candidate.url())
    );
  }
  function hasAction() {
    return action && Date.now() - action.at < 120_000;
  }
  function confirm(evidence: SubmissionEvidence) {
    if (done) return;
    onConfirmed(evidence);
    done = true;
  }
  function acceptPageReceipt(attempt: Attempt) {
    if (
      action === attempt &&
      hasAction() &&
      !attempt.waiting &&
      attempt.receipt
    )
      confirm(attempt.receipt);
  }
  async function signals(candidate: Page, signal: Signal) {
    if (!allowed(candidate) || !matches(signal.url)) return;
    if (signal.type === "quota") {
      const summary =
        moka && signal.summary === "已达到投递限制"
          ? signal.summary
          : quotaReason(signal.summary);
      if (moka && summary && hasAction()) {
        action = undefined;
        onQuota?.({ kind: "site_quota", summary });
        return;
      }
      if (
        summary &&
        beisen &&
        expectedId &&
        (jobId(new URL(signal.url)) === expectedId || hasAction())
      ) {
        action = undefined;
        onQuota?.({ kind: "site_quota", summary });
      }
    } else if (signal.type === "action") {
      if (moka && parseMokaJob(signal.url)?.route !== "apply") return;
      action = { at: Date.now(), opener: candidate, waiting: 0 };
      popup = undefined;
      if (!moka) resetGeeTestState(candidate);
    } else if (signal.type === "continue") {
      if (moka && hasAction() && action?.opener === candidate)
        action.at = Date.now();
    } else if (signal.type === "cancel") {
      action = undefined;
    } else if (signal.type === "receipt" && action && hasAction()) {
      if (moka && parseMokaJob(signal.url)?.route !== "thanks") return;
      action.receipt = {
        kind: "site_receipt",
        summary: "本次提交后页面显示申请成功回执",
        ...(signal.applicationNumber && {
          applicationNumber: signal.applicationNumber,
        }),
      };
      const attempt = action;
      if (beisen) {
        // Let a submit request from the same click reach Playwright before accepting its DOM fallback.
        clearTimeout(receiptTimer);
        receiptTimer = setTimeout(() => acceptPageReceipt(attempt), 250);
      } else acceptPageReceipt(attempt);
    }
  }
  await context.exposeBinding(
    binding,
    ({ page: from, frame }, signal: Signal) => {
      if (frame === from.mainFrame()) return signals(from, signal);
    },
  );
  const params = { binding, origin: target.origin, moka };
  await context.addInitScript(observeReceipt, params);
  // The driver can hand off to a confirmed application form opened from the
  // detail page. Only inherit a pending submission into its direct result popup.
  const cleanups = new Map<Page, () => void>();
  async function watch(candidate: Page) {
    if (cleanups.has(candidate) || stopped) return;
    const navigation = (frame: ReturnType<Page["mainFrame"]>) => {
      if (frame !== candidate.mainFrame() || !isCurrent(candidate)) return;
      const route = moka && parseMokaJob(frame.url())?.route;
      if (
        !matches(frame.url()) ||
        (moka && route !== "apply" && route !== "thanks")
      ) {
        action = undefined;
        return;
      }
    };
    const child = (next: Page) => {
      if (!hasAction() || action?.opener !== candidate) return;
      popup = next;
      void watch(next);
    };
    candidate.on("framenavigated", navigation);
    candidate.on("popup", child);
    cleanups.set(candidate, () => {
      candidate.off("framenavigated", navigation);
      candidate.off("popup", child);
    });
    await candidate.evaluate(observeReceipt, params).catch(() => {});
  }
  const onRequest = (req: Request) => {
    if (
      !beisen ||
      done ||
      stopped ||
      req.method() !== "POST" ||
      req.serviceWorker()
    )
      return;
    const url = new URL(req.url());
    if (
      url.origin !== target.origin ||
      !["/api/Submission/Save", "/api/Submission/SaveConfirm"].includes(
        url.pathname,
      )
    )
      return;
    const frame = req.frame();
    const owner = frame.page();
    if (
      frame !== owner.mainFrame() ||
      !allowed(owner) ||
      !action ||
      !hasAction()
    )
      return;
    const queryId = url.searchParams.get("jobAdId");
    if (expectedId && queryId && queryId !== expectedId) {
      action = undefined;
      return;
    }
    action.waiting++;
    submitRequests.set(req, {
      owner,
      attempt: action,
      matched: !!expectedId && queryId === expectedId,
    });
  };
  const onResponse = (response: Response) => {
    const req = response.request();
    const tracked = submitRequests.get(req);
    if (!tracked) return;
    submitRequests.delete(req);
    const { owner, attempt, matched } = tracked;
    const read = async () => {
      const payload = response.ok()
        ? await response.json().catch(() => null)
        : null;
      if (action !== attempt || !isCurrent(owner) || !matches(owner.url()))
        return;
      attempt.waiting--;
      const precheck =
        new URL(response.url()).pathname === "/api/Submission/SaveConfirm";
      const summary = [
        payload?.Message,
        payload?.MoreMessage,
        payload?.Data?.Message,
        payload?.Data?.Content,
        payload?.Data?.Description,
        payload?.Data?.TipMessage,
      ]
        .map(quotaReason)
        .find(Boolean);
      if (
        matched &&
        summary &&
        (precheck || payload?.Data?.IsSuccess !== true)
      ) {
        action = undefined;
        onQuota?.({ kind: "beisen_quota", summary });
        return;
      }
      if (precheck) {
        if (payload?.Code !== 200) action = undefined;
        return;
      }
      if (payload?.Code !== 200 || payload.Data?.IsSuccess !== true) {
        action = undefined;
        return;
      }
      if (matched) {
        const number = payload.Data.ApplicationNumber;
        confirm({
          kind: "beisen_api",
          summary: "北森正式投递接口 Save 确认岗位投递成功",
          applicationNumber:
            typeof number === "string" || typeof number === "number"
              ? String(number)
              : attempt.receipt?.applicationNumber,
        });
      } else acceptPageReceipt(attempt);
    };
    const work = read();
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
  };
  const failed = (req: Request) => {
    const tracked = submitRequests.get(req);
    submitRequests.delete(req);
    if (tracked && tracked.attempt === action) action = undefined;
  };
  context.on("request", onRequest);
  context.on("response", onResponse);
  context.on("requestfailed", failed);
  // The confirmation dialog raises GeeTest after an allowed SaveConfirm and the
  // page only sends the final Save once verify() reports success, so the
  // pending submission has to keep the captcha solved on its own pages.
  let captchaTimer: ReturnType<typeof setInterval> | undefined;
  let solvingCaptcha = false;
  const solvePendingCaptcha = async () => {
    const attempt = action;
    if (
      solvingCaptcha ||
      done ||
      stopped ||
      !attempt ||
      !hasAction() ||
      !captchaKey()
    )
      return;
    solvingCaptcha = true;
    try {
      for (const candidate of new Set([active, popup])) {
        if (done || stopped || action !== attempt) return;
        if (!candidate || candidate.isClosed() || !isCurrent(candidate))
          continue;
        if (attempt.captchaFailed?.has(candidate)) continue;
        if (!matches(candidate.url())) continue;
        try {
          await solveGeeTestIfPresent(candidate);
        } catch (error) {
          if (action === attempt) {
            (attempt.captchaFailed ??= new WeakSet()).add(candidate);
          }
          console.error(
            `[wangshen] 提交阶段 GeeTest 自动处理失败: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      solvingCaptcha = false;
    }
  };
  if (!moka && captchaKey()) {
    captchaTimer = setInterval(() => void solvePendingCaptcha(), 1_500);
    captchaTimer.unref?.();
  }
  await watch(page);
  return {
    async follow(next: Page) {
      if (active !== next) {
        if (popup !== next) action = undefined;
        active = next;
        popup = undefined;
      }
      await watch(next);
    },
    async stop() {
      stopped = true;
      clearTimeout(receiptTimer);
      clearInterval(captchaTimer);
      context.off("request", onRequest);
      context.off("response", onResponse);
      context.off("requestfailed", failed);
      for (const cleanup of cleanups.values()) cleanup();
      await Promise.allSettled([...pending]);
      if (action) acceptPageReceipt(action);
    },
  };
}
