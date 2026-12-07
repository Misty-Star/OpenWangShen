import type { Page } from "playwright";

const DEFAULT_API = "https://api.capsolver.com";
type FetchLike = typeof fetch;

export type CaptchaTask = {
  type: string;
  websiteURL: string;
  gt?: string;
  challenge?: string;
  captchaId?: string;
  riskType?: string;
  geetestApiServerSubdomain?: string;
};

type CapResponse = {
  errorId?: number;
  errorCode?: string;
  errorDescription?: string;
  taskId?: string;
  status?: string;
  solution?: Record<string, unknown>;
};

export class CapSolver {
  private readonly clientKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly endpoint: string;

  constructor(
    clientKey: string,
    fetchImpl: FetchLike = fetch,
    endpoint = process.env.CAPSOLVER_ENDPOINT || DEFAULT_API,
  ) {
    this.clientKey = clientKey;
    this.fetchImpl = fetchImpl;
    this.endpoint = endpoint;
    if (!clientKey.trim()) throw Error("CAPSOLVER_API_KEY 未配置");
  }

  private async request(path: string, body: Record<string, unknown>) {
    const response = await this.fetchImpl(`${this.endpoint}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientKey: this.clientKey, ...body }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw Error(`CapSolver HTTP ${response.status}`);
    const data = (await response.json()) as CapResponse;
    if (data.errorId)
      throw Error(
        data.errorDescription || data.errorCode || "CapSolver 请求失败",
      );
    return data;
  }

  async solve(task: CaptchaTask, timeoutMs = 120_000) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw Error("CapSolver 超时时间必须为正数");
    }
    const created = await this.request("/createTask", { task });
    if (!created.taskId) throw Error("CapSolver 未返回 taskId");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const waitMs = Math.min(3_000, Math.max(0, deadline - Date.now()));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const result = await this.request("/getTaskResult", {
        taskId: created.taskId,
      });
      if (result.status === "ready" && result.solution) return result.solution;
      if (result.status === "failed") {
        throw Error(result.errorDescription || "CapSolver 验证码识别失败");
      }
    }
    throw Error("CapSolver 验证码识别超时");
  }
}

export function captchaKey(): string {
  return process.env.CAPSOLVER_API_KEY?.trim() || "";
}

// Installed before any page script so the GeeTest bootstrap call can be
// observed: its init parameters are needed to build the CapSolver task, and
// its success callbacks are what the site itself waits for.
export const geetestInitScript = `(() => {
  try {
    const existing = window.__wangshenGeeTest;
    if (existing && existing.installed) return;
    const state = (window.__wangshenGeeTest = existing || {
      params: [],
      callbacks: [],
    });
    state.installed = true;
    state.params = state.params || [];
    state.callbacks = state.callbacks || [];
    const validations = (state.validations = state.validations || new WeakMap());
    const wrappedInstances = new WeakSet();
    const wrappedFunctions = (state.__wrappedFunctions =
      state.__wrappedFunctions || new WeakSet());
    let nextCallId = 0;

    const record = (config) => {
      if (!config || typeof config !== "object") return;
      const item = {};
      for (const key of ["captchaId", "captcha_id", "gt", "challenge", "riskType", "risk_type", "apiServer", "geetestApiServerSubdomain"]) {
        if (config[key] != null) item[key] = config[key];
      }
      if (Object.keys(item).length) state.params.push(item);
    };

    const defineMethod = (target, name, value) => {
      try {
        target[name] = value;
        if (target[name] === value) return;
      } catch {}
      try {
        Object.defineProperty(target, name, {
          configurable: true,
          writable: true,
          value,
        });
      } catch {}
    };

    const captureInstance = (instance, callId) => {
      if (!instance || typeof instance !== "object") return instance;
      if (state.instance !== instance || (callId != null && state.callId !== callId)) {
        state.instance = instance;
        state.callId = callId;
        state.callbacks = [];
        validations.delete(instance);
      }
      if (wrappedInstances.has(instance)) return instance;
      wrappedInstances.add(instance);

      const onSuccess = instance.onSuccess;
      if (typeof onSuccess === "function") {
        const wrappedOnSuccess = function (callback) {
          if (typeof callback === "function" && !state.callbacks.includes(callback)) {
            state.callbacks.push(callback);
          }
          return onSuccess.apply(this === undefined ? instance : this, arguments);
        };
        wrappedFunctions.add(wrappedOnSuccess);
        defineMethod(instance, "onSuccess", wrappedOnSuccess);
      }

      for (const method of ["getValidate", "getResult"]) {
        const originalMethod = instance[method];
        if (typeof originalMethod === "function") {
          const wrappedMethod = function () {
            if (validations.has(instance)) return validations.get(instance);
            return originalMethod.apply(this === undefined ? instance : this, arguments);
          };
          wrappedFunctions.add(wrappedMethod);
          defineMethod(instance, method, wrappedMethod);
        }
      }

      for (const resetMethod of ["reset", "showCaptcha", "showBox", "verify"]) {
        const originalReset = instance[resetMethod];
        if (typeof originalReset === "function") {
          const wrappedReset = function () {
            validations.delete(instance);
            return originalReset.apply(this === undefined ? instance : this, arguments);
          };
          wrappedFunctions.add(wrappedReset);
          defineMethod(instance, resetMethod, wrappedReset);
        }
      }

      return instance;
    };

    const wrapCallback = (callback, callId) => {
      if (wrappedFunctions.has(callback)) return callback;
      const wrappedCb = function () {
        let target;
        for (const arg of arguments) {
          if (arg && typeof arg === "object" && !(arg instanceof Error)) {
            if (
              typeof arg.onSuccess === "function" ||
              typeof arg.getValidate === "function" ||
              typeof arg.getResult === "function"
            ) {
              target = arg;
              break;
            }
            target ??= arg;
          }
        }
        if (target) captureInstance(target, callId);
        return callback.apply(this, arguments);
      };
      wrappedFunctions.add(wrappedCb);
      return wrappedCb;
    };

    const wrap = (original) => {
      if (typeof original !== "function" || wrappedFunctions.has(original)) return original;
      const wrappedInit = function () {
        const callId = ++nextCallId;
        record(arguments[0]);
        const args = Array.from(arguments, (arg) =>
          typeof arg === "function" ? wrapCallback(arg, callId) : arg
        );
        const instance = original.apply(this, args);
        if (
          instance &&
          typeof instance === "object" &&
          (typeof instance.then !== "function" || typeof instance.onSuccess === "function")
        ) {
          captureInstance(instance, callId);
        }
        return instance;
      };
      wrappedFunctions.add(wrappedInit);
      return wrappedInit;
    };

    for (const name of ["initGeetest", "initGeetest4"]) {
      let current = wrap(window[name]);
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => current,
        set: (value) => { current = wrap(value); },
      });
    }
  } catch (error) {}
})();`;

type PageEvaluation = {
  installed?: boolean;
  callId?: number;
  params: Record<string, string>[];
  instance?: unknown;
  callbacks: ((...args: unknown[]) => void)[];
  validations?: WeakMap<object, unknown>;
  __wrappedFunctions?: WeakSet<Function>;
};

function hasVisibleGeeTestWidget(): boolean {
  const selector =
    '[class*="geetest_captcha"],[class*="geetest_box"],[class*="geetest_panel"],[class*="geetest_mask"],[class*="geetest_popup"]';
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).some(
    (node) => {
      if (typeof node.checkVisibility === "function" && !node.checkVisibility())
        return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
  );
}

export async function geetestPresent(page: Page): Promise<boolean> {
  return page.evaluate(hasVisibleGeeTestWidget);
}

export async function extractGeeTestTask(
  page: Page,
): Promise<CaptchaTask | null> {
  return page.evaluate(() => {
    const captured = ((
      window as unknown as { __wangshenGeeTest?: PageEvaluation }
    ).__wangshenGeeTest?.params ?? []) as Record<string, string>[];
    for (let index = captured.length - 1; index >= 0; index--) {
      const item = captured[index];
      const captchaId = item.captchaId || item.captcha_id;
      const geetestApiServerSubdomain =
        item.apiServer || item.geetestApiServerSubdomain;
      if (captchaId) {
        return {
          type: "GeeTestTaskProxyLess",
          websiteURL: location.href,
          captchaId,
          riskType: item.riskType || item.risk_type,
          geetestApiServerSubdomain,
        };
      }
      if (item.gt && item.challenge) {
        return {
          type: "GeeTestTaskProxyLess",
          websiteURL: location.href,
          gt: item.gt,
          challenge: item.challenge,
          geetestApiServerSubdomain,
        };
      }
    }
    const text = document.documentElement.innerHTML;
    const attr = (names: string[]) => {
      for (const name of names) {
        const node = document.querySelector(`[${name}]`);
        const value = node?.getAttribute(name);
        if (value) return value;
      }
      return undefined;
    };
    const captchaId = attr(["data-captcha-id", "data-captchaid", "captcha-id"]);
    const gt = attr(["data-gt", "data-geetest-gt"]);
    const challenge = attr(["data-challenge", "data-geetest-challenge"]);
    const riskType = attr(["data-risk-type", "data-risktype"]);
    const geetestApiServerSubdomain = attr([
      "data-geetest-api-server-subdomain",
      "data-api-server-subdomain",
    ]);
    const value = (names: string[]) => {
      for (const name of names) {
        const match = text.match(
          new RegExp(`(?:${name})\\s*[:=]\\s*["']([^"']+)["']`, "i"),
        );
        if (match?.[1]) return match[1];
      }
      return undefined;
    };
    const jsonCaptchaId = value(["captchaId", "captcha_id"]);
    const jsonRiskType = value(["riskType", "risk_type"]);
    if (captchaId || jsonCaptchaId) {
      return {
        type: "GeeTestTaskProxyLess",
        websiteURL: location.href,
        captchaId: captchaId || jsonCaptchaId,
        riskType: riskType || jsonRiskType,
        geetestApiServerSubdomain,
      };
    }
    if (gt && challenge) {
      return {
        type: "GeeTestTaskProxyLess",
        websiteURL: location.href,
        gt,
        challenge,
        geetestApiServerSubdomain,
      };
    }
    return null;
  });
}

export async function injectGeeTestSolution(
  page: Page,
  solution: Record<string, unknown>,
) {
  return page.evaluate((value) => {
    const fields = [
      "challenge",
      "validate",
      "seccode",
      "captcha_output",
      "lot_number",
      "pass_token",
      "gen_time",
      "captcha_id",
    ];
    const pick = (...names: string[]) => {
      for (const name of names) {
        const found = value[name];
        if (found != null && found !== "") return String(found);
      }
      return undefined;
    };
    let delivered = 0;
    for (const field of fields) {
      const input = document.querySelector<HTMLInputElement>(
        `input[name="geetest_${field}"], input[name="${field}"]`,
      );
      const fieldValue = value[field];
      if (input && fieldValue != null) {
        input.value = String(fieldValue);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        delivered++;
      }
    }
    const state = (window as unknown as { __wangshenGeeTest?: PageEvaluation })
      .__wangshenGeeTest;
    const instance = state?.instance as
      | (Record<string, unknown> & {
          getValidate?: () => unknown;
          getResult?: () => unknown;
        })
      | undefined;
    const capturedCaptchaId = [...(state?.params ?? [])]
      .reverse()
      .map((item) => item.captchaId || item.captcha_id)
      .find((item) => typeof item === "string" && item.length > 0);
    const v4 = pick("captcha_output", "captchaOutput");
    if (instance) {
      const captchaId = pick("captcha_id", "captchaId") ?? capturedCaptchaId;
      const validation = v4
        ? {
            ...(captchaId ? { captcha_id: captchaId } : {}),
            lot_number: pick("lot_number", "lotNumber"),
            captcha_output: v4,
            pass_token: pick("pass_token", "passToken"),
            gen_time: pick("gen_time", "genTime"),
          }
        : {
            geetest_challenge: pick("challenge", "geetest_challenge"),
            geetest_validate: pick("validate", "geetest_validate"),
            geetest_seccode: pick("seccode", "geetest_seccode"),
          };
      const validations = (state!.validations ??= new WeakMap());
      validations.set(instance, validation);
      const wrappedFunctions = (state!.__wrappedFunctions ??= new WeakSet());
      const ensureResultGetter = (method: "getValidate" | "getResult") => {
        const current = instance[method];
        if (typeof current === "function" && wrappedFunctions.has(current))
          return;
        const original = typeof current === "function" ? current : undefined;
        const getter = function (this: unknown) {
          if (validations.has(instance)) return validations.get(instance);
          return original?.apply(
            this === undefined ? instance : this,
            arguments,
          );
        };
        wrappedFunctions.add(getter);
        try {
          instance[method] = getter;
          if (instance[method] === getter) return;
        } catch {}
        try {
          Object.defineProperty(instance, method, {
            configurable: true,
            writable: true,
            value: getter,
          });
        } catch {}
      };
      ensureResultGetter("getValidate");
      ensureResultGetter("getResult");
      for (const callback of [...(state?.callbacks ?? [])]) {
        try {
          callback(instance);
          delivered++;
        } catch {}
      }
    }
    window.dispatchEvent(
      new CustomEvent("wangshen:captcha-solved", { detail: value }),
    );
    return delivered > 0;
  }, solution);
}

type PageState = {
  signature?: string;
  failedSignature?: string;
  pending?: Promise<void>;
  error?: unknown;
  epoch: number;
};

const states = new WeakMap<Page, PageState>();

// A fresh submission attempt may reuse the same widget instance, so its solved
// state has to be forgotten before the captcha is inspected again.
export function resetGeeTestState(page: Page) {
  const state = states.get(page);
  if (!state) return;
  state.signature = undefined;
  state.failedSignature = undefined;
  state.error = undefined;
  state.pending = undefined;
  state.epoch++;
}

async function readTask(page: Page): Promise<CaptchaTask> {
  const task = await extractGeeTestTask(page).catch(() => null);
  if (!task) throw Error("检测到 GeeTest 验证码，但未能读取求解参数");
  return task;
}

function taskSignature(task: CaptchaTask) {
  return [task.captchaId, task.gt, task.challenge].filter(Boolean).join(":");
}

// Resolves whether a captcha is currently being handled. With `wait: false`
// the CapSolver round trip keeps running in the background so the SMS inbox
// can keep polling while the captcha is solved.
export async function solveGeeTestIfPresent(
  page: Page,
  options: { clientKey?: string; timeoutMs?: number; wait?: boolean } = {},
): Promise<boolean> {
  const clientKey = (options.clientKey ?? captchaKey()).trim();
  if (!clientKey) return false;
  const state = states.get(page) ?? { epoch: 0 };
  states.set(page, state);
  if (state.error) {
    const error = state.error;
    state.error = undefined;
    throw error;
  }
  if (state.pending) {
    if (options.wait) await state.pending;
    return true;
  }
  const epoch = state.epoch;
  if (!(await geetestPresent(page)) || state.epoch !== epoch) return false;
  const task = await readTask(page);
  if (state.epoch !== epoch) return false;
  // A fresh init (retry, refresh) appends another captured config, so the
  // generation keeps a reopened widget solvable while an unchanged one is not
  // submitted twice.
  const generation = await page.evaluate(
    () =>
      (window as unknown as { __wangshenGeeTest?: PageEvaluation })
        .__wangshenGeeTest?.params.length ?? 0,
  );
  if (state.epoch !== epoch) return false;
  const signature = `${generation}|${taskSignature(task)}`;
  if (state.signature === signature || state.failedSignature === signature)
    return false;
  const pending = (async () => {
    const solution = await new CapSolver(clientKey).solve(
      task,
      options.timeoutMs,
    );
    if (state.epoch !== epoch) return;
    if (!(await injectGeeTestSolution(page, solution))) {
      if (state.epoch === epoch) state.failedSignature = signature;
      throw Error("验证码已求解但未能注入页面，请人工确认");
    }
    if (state.epoch === epoch) state.signature = signature;
  })();
  state.pending = pending;
  const clear = () => {
    if (state.pending === pending) state.pending = undefined;
  };
  if (options.wait) {
    try {
      await pending;
    } finally {
      clear();
    }
    return true;
  }
  void pending.then(clear, (error) => {
    if (state.epoch === epoch) state.error ??= error;
    clear();
  });
  return true;
}
