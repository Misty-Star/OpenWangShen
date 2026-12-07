import type { Page } from "playwright";
import { isLoginPath, jobTarget, sameJobDetail } from "./beisen-navigation.ts";
import { captchaKey } from "./capsolver.ts";
import { isMokaUrl } from "./moka-navigation.ts";
import type { Store } from "./store.ts";

const visible = { visible: true };

async function dismissCookieBanners(page: Page) {
  const selectors = [
    ".cookies-privacy-pc__container button",
    '[class*="cookie-banner" i] button',
    '[class*="cookieConsent" i] button',
    '[id*="cookie" i] button',
  ];
  for (const sel of selectors) {
    const btn = page
      .locator(sel)
      .filter({
        hasText:
          /^(?:接受(?:全部|所有)?|同意(?:并关闭)?|允许|我知道了|知道了|Accept(?: all)?|Agree|OK)$/i,
        visible: true,
      })
      .first();
    if ((await btn.count()) > 0) {
      await btn.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(150);
    }
  }
}

async function ensureNoSignatureRequired(page: Page) {
  const hasSignatureCanvas = await page
    .locator(
      'canvas[class*="sign" i], [class*="signature" i] canvas, [data-fj-signature]',
    )
    .filter(visible)
    .count();
  if (hasSignatureCanvas > 0) {
    throw Error("任务页面包含手写签名控件，请在浏览器窗口人工完成签名后提交");
  }
}

async function checkStandardAgreements(page: Page) {
  // Check Phoenix agreement checkboxes (excluding "至今" date checkboxes) and standard agreement checkboxes.
  const phoenixBoxes = page
    .locator(".phoenix-checkbox:not([data-fj-date-until-now])")
    .filter({
      hasText: /承诺|真实|隐私|同意|知晓|授权|声明|条款|协议/,
      visible: true,
    });
  for (const box of await phoenixBoxes.all()) {
    const isChecked = await box.evaluate(
      (el) =>
        el.matches('[aria-checked="true"],.phoenix-checkbox--checked') ||
        !!el.querySelector(
          'input:checked,[aria-checked="true"],[class*="realInput--checked"]',
        ),
    );
    if (!isChecked) {
      await box.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
    }
  }

  const nativeBoxes = page.locator('input[type="checkbox"]').filter(visible);
  for (const box of await nativeBoxes.all()) {
    const meta = await box.evaluate((el) => {
      if (el.closest("[data-fj-date-until-now], .form-item"))
        return { skip: true, text: "" };
      const container =
        el.closest(
          "label, .apply-form-preview, [class*='agree' i], [class*='footer' i], [class*='protocol' i]",
        ) ?? el.parentElement;
      return { skip: false, text: container?.textContent?.trim() ?? "" };
    });
    if (meta.skip) continue;
    if (
      (!meta.text ||
        /承诺|真实|隐私|同意|知晓|授权|声明|条款|协议|本人/.test(meta.text)) &&
      !(await box.isChecked().catch(() => true))
    ) {
      await box.click({ force: true, timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
    }
  }
}

async function visibleFormError(page: Page): Promise<string | null> {
  const err = page
    .locator(
      '.form-item__error, .el-form-item__error, .ant-form-item-explain-error, .phoenix-message--error, [class*="fieldError" i]',
    )
    .filter(visible)
    .first();
  if ((await err.count()) > 0) {
    const txt = (await err.innerText().catch(() => ""))
      .replace(/\s+/g, " ")
      .trim();
    if (txt) return txt.slice(0, 120);
  }
  return null;
}

export async function submitApplicationInPage(
  page: Page,
  s: Store,
  taskId: string,
  rawTaskUrl: string,
): Promise<{ submitted: true }> {
  if (s.applications.outcome(taskId)) return { submitted: true };
  if (page.isClosed()) throw Error("任务窗口已关闭，无法执行提交");

  const targetHref = jobTarget(rawTaskUrl) ?? rawTaskUrl;
  const targetUrl = new URL(targetHref);
  const currentUrl = new URL(page.url());
  if (currentUrl.origin !== targetUrl.origin) {
    throw Error("任务页面已离开原招聘站点，请检查窗口");
  }
  if (isLoginPath(currentUrl)) {
    throw Error("任务当前处于登录页，请先完成登录");
  }
  const moka = isMokaUrl(rawTaskUrl);
  if (!moka && sameJobDetail(targetHref, currentUrl.href)) {
    throw Error("任务尚停留在岗位详情页，未进入申请表单");
  }

  await ensureNoSignatureRequired(page);
  await dismissCookieBanners(page);

  if (moka) {
    const preview = page.locator(".apply-form-preview").filter(visible);
    if ((await preview.count()) === 0) {
      await checkStandardAgreements(page);
      const stepBtn = page
        .locator('button, [role="button"]')
        .filter({
          hasText:
            /^(?:下一步|预览|预览并提交|提交简历|投递简历|立即投递|提交)$/,
          visible: true,
        })
        .first();
      if ((await stepBtn.count()) > 0 && (await stepBtn.isEnabled())) {
        await stepBtn.click({ timeout: 4000 });
        await preview
          .first()
          .waitFor({ timeout: 4000 })
          .catch(() => {});
      }
    }
    if (s.applications.outcome(taskId)) return { submitted: true };
    await ensureNoSignatureRequired(page);
    await checkStandardAgreements(page);
    const mokaOk = page
      .locator(".apply-form-preview .btn-ok")
      .filter(visible)
      .first();
    if ((await mokaOk.count()) > 0 && (await mokaOk.isEnabled())) {
      await mokaOk.click({ timeout: 4000 });
    } else {
      const errText = await visibleFormError(page);
      if (errText) throw Error("页面表单校验未通过：" + errText);
      throw Error("无法确认 Moka 预览提交按钮，请检查任务窗口");
    }
  } else {
    // Beisen / Generic two-step preview -> submit or direct submit
    const previewBtn = page
      .locator('button, [role="button"], [class*="STFooterConfirmButton"]')
      .filter({
        hasText: /^(?:预览并提交|保存并预览)$/,
        visible: true,
      })
      .first();
    if ((await previewBtn.count()) > 0 && (await previewBtn.isEnabled())) {
      await previewBtn.click({ timeout: 4000 });
      const confirmOrTip = page
        .getByText(
          /^(?:确认投递|确认并投递|提交简历|提交申请|确认提交|我知道了)$/,
        )
        .filter(visible)
        .first();
      await confirmOrTip.waitFor({ timeout: 4500 }).catch(() => {});
    }

    const gotIt = page
      .getByText("我知道了", { exact: true })
      .filter(visible)
      .first();
    if ((await gotIt.count()) > 0) {
      await gotIt.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(250);
    }

    await ensureNoSignatureRequired(page);
    await checkStandardAgreements(page);

    if (s.applications.outcome(taskId)) return { submitted: true };

    const finalBtn = page
      .locator(
        'button, [role="button"], input[type="submit"], a, [class*="STFooterConfirmButton"], button[data-test="applyResumeBtn"]',
      )
      .filter({
        hasText:
          /^(?:确认投递|确认并投递|提交申请|提交简历|确认提交|立即投递|投递简历|直接投递|继续投递|提交|Submit(?: application)?|Confirm application)$/i,
        visible: true,
      })
      .first();

    if ((await finalBtn.count()) === 0 || !(await finalBtn.isEnabled())) {
      const errText = await visibleFormError(page);
      if (errText) throw Error("页面表单校验未通过：" + errText);
      throw Error("无法在当前页面找到可用的最终提交按钮，请检查任务窗口");
    }

    await finalBtn.click({ timeout: 5000 });
  }

  // Wait up to 30s for submission-monitor to record receipt/quota (including CapSolver GeeTest v4).
  let clickedModalConfirm = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (s.applications.outcome(taskId)) return { submitted: true };
    if (page.isClosed()) break;

    if (!clickedModalConfirm) {
      const dialogConfirm = page
        .locator('[role="dialog"], .phoenix-modal, [class*="sd-Modal-modal-"]')
        .filter(visible)
        .locator('button, [role="button"], .phoenix-button')
        .filter({
          hasText:
            /^(?:确定|确认|确认投递|确认提交|继续投递|我已确认|Confirm|Continue)$/i,
          visible: true,
        })
        .first();
      if (
        (await dialogConfirm.count()) > 0 &&
        (await dialogConfirm.isEnabled())
      ) {
        const dialogText = await page
          .locator(
            '[role="dialog"], .phoenix-modal, [class*="sd-Modal-modal-"]',
          )
          .filter(visible)
          .first()
          .innerText()
          .catch(() => "");
        if (/投递|提交|申请|确认|submit|apply/i.test(dialogText)) {
          clickedModalConfirm = true;
          await dialogConfirm.click({ timeout: 3000 }).catch(() => {});
        }
      }
    }

    const geetestVisible = await page
      .locator(
        '[class*="geetest_panel"], [class*="geetest_box"], .geetest_popup_box',
      )
      .filter(visible)
      .count()
      .catch(() => 0);
    if (geetestVisible > 0 && !captchaKey()) {
      throw Error(
        "页面弹出人机验证且未配置 CAPSOLVER_API_KEY，请在可见窗口手动完成验证",
      );
    }

    if (geetestVisible === 0) {
      const errText = await visibleFormError(page);
      if (errText) throw Error("页面表单校验未通过：" + errText);
    }

    await page.waitForTimeout(250);
  }

  if (s.applications.outcome(taskId)) return { submitted: true };
  throw Error("未在 30 秒内确认投递成功回执，请运行 wangshen status 或检查窗口");
}
