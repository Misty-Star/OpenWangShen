import type { Page } from "playwright";
import { bindRows } from "./record-binding.ts";
import {
  beginAdd,
  completeAdd,
  discoverAdds,
  pendingAdds,
  reconcileRecords,
  recordCandidates,
  repeatable,
  saveBinding,
  type RecordDifference,
} from "./repeatable-records.ts";
import { descriptor, kindFor } from "./fields.ts";
import { Store, group, hash } from "./store.ts";
import { humanHover, humanPause } from "./runtime.ts";
import { annotateBeisen, operateBeisen, readBeisenValue } from "./beisen.ts";
import { annotateWidgets, operateWidget, readWidgetValue } from "./widgets.ts";
import { platformFormInPage } from "./platforms.ts";
import {
  attachmentMatchesAccept,
  resolveDefaultAttachment,
  validatedAttachmentPaths,
} from "./attachment-paths.ts";
import { checkBeisenUpload, readBeisenFileNames } from "./beisen-upload.ts";
import { checkMokaUpload, readMokaFileNames } from "./moka-upload.ts";
import { isMokaUrl, mokaKey, recruitingRuleScope } from "./moka-navigation.ts";
import { readFieldValues } from "./field-readback.ts";
import {
  archiveFieldSnapshot,
  finishFieldEdit,
  getPendingFieldEdits,
} from "./page-fields.ts";
import {
  captureSubmissionPreview,
  submissionReview,
} from "./submission-review.ts";
import { fieldId, formSnapshots, privateField } from "./form-snapshots.ts";

// Runs inside the target document. Keep the selectors independent of generated CSS hashes.
export function scanDocument(includeLocked = false) {
  const editor = document
    .querySelector(".form-root .ux-standard-form .form-item")
    ?.closest(".form-root");
  const selector =
    "input,textarea,select,[data-fj-kind],[data-fj-platform-label]";
  // Read the native label without including option text or a textarea's value.
  const nativeLabel = (control: HTMLInputElement) =>
    Array.from(control.labels || [], (label) => {
      const copy = label.cloneNode(true) as Element;
      copy
        .querySelectorAll(
          "input,textarea,select,button,script,style,[hidden],[aria-hidden=true]",
        )
        .forEach((child) => child.remove());
      return copy.textContent?.trim();
    })
      .filter(Boolean)
      .join(" ");
  const pairedLabel = (field: HTMLElement) => {
    // Preserve explicit field identity even if its referenced label is
    // temporarily absent (for example while a form is rendering).
    if (
      field.matches("[name]:not([name='']),[aria-labelledby]") ||
      (field as HTMLInputElement).labels?.length
    )
      return "";
    const cell = field.closest("td,dd");
    if (
      !cell ||
      ![...cell.querySelectorAll(selector)].every((control) =>
        field.contains(control),
      )
    )
      return "";
    const title = cell.previousElementSibling;
    if (!title) return "";
    if (cell instanceof HTMLTableCellElement) {
      const row = cell.parentElement;
      if (
        !(row instanceof HTMLTableRowElement) ||
        row.cells.length !== 2 ||
        !(title instanceof HTMLTableCellElement) ||
        title.tagName !== "TH" ||
        (title.scope && title.scope !== "row") ||
        cell.hasAttribute("headers") ||
        title.colSpan !== 1 ||
        cell.colSpan !== 1 ||
        title.rowSpan !== 1 ||
        cell.rowSpan !== 1 ||
        cell
          .closest("table")
          ?.querySelector(
            'caption, thead th, th + th, th[scope="col"], th[scope="colgroup"], [rowspan]:not([rowspan="1"])',
          )
      )
        return "";
    } else if (
      !cell.parentElement?.matches("dl, dl > div") ||
      !title.matches("dt") ||
      title.previousElementSibling?.matches("dt") ||
      cell.nextElementSibling?.matches("dd")
    )
      return "";
    if (
      !(title instanceof HTMLElement) ||
      !title.checkVisibility({ visibilityProperty: true }) ||
      title.querySelector(`label[for],a,button,${selector}`)
    )
      return "";
    return title.innerText.trim();
  };
  const nodeTokens = ((
    window as Window & { wangshenNodeTokens?: WeakMap<Element, string> }
  ).wangshenNodeTokens ??= new WeakMap());
  const fields = [];
  const nativeRadios = new Map<HTMLInputElement, string>();
  const mokaForm = !!document.querySelector("[data-fj-moka]");
  const candidates = [...(editor || document).querySelectorAll(selector)];
  const scannedItems = new Set<Element>();
  // Some required Phoenix items expose only a custom control. Give those
  // items the same section, row and label extraction as recognized controls.
  if (editor)
    candidates.push(
      ...editor.querySelectorAll(".form-item:has(.form-item__required)"),
    );
  for (const node of candidates) {
    const el = node as HTMLInputElement;
    if (el.closest("[data-fj-moka-date-part]")) continue;
    const mokaField = el.hasAttribute("data-fj-moka");
    if (mokaForm && !mokaField) continue;
    if (el.parentElement?.closest("[data-fj-kind],[data-fj-platform-label]"))
      continue;
    const item = editor && el.closest(".form-item");
    if (editor && !item) continue;
    const manual = node === item || el.hasAttribute("data-fj-unsupported");
    if (manual && scannedItems.has(item)) continue;
    const moka =
      el.type === "file" &&
      el.closest('[data-nav-id="block-uploadInfo"] [class*="apply-field-"]');
    const uploadTitle = moka && moka.querySelector('[class*="title-"]');
    const uploader =
      el.type === "file" &&
      item &&
      el.closest<HTMLElement>(".file-uploader__wrapper");
    const beisenUpload =
      uploader &&
      uploader.querySelector(
        ".file-uploader__button,.file-uploader__list-view",
      ) &&
      uploader.querySelectorAll('input[type="file"]').length === 1;
    const kind = el.dataset.fjKind;
    const widget =
      !!kind &&
      !(kind === "file" || (kind === "text" && el.matches("input,textarea")));
    const type = manual
      ? "manual"
      : el.hasAttribute("data-fj-moka-date")
        ? "date"
        : widget
          ? kind!
          : el.type || el.getAttribute("role") || el.tagName.toLowerCase();
    const locked =
      el.matches(":disabled") ||
      (el.readOnly && !widget) ||
      !!el.closest('[aria-disabled="true"]');
    if (
      !(
        (beisenUpload && uploader) ||
        uploadTitle ||
        (el.hasAttribute("data-fj-moka-upload") &&
          el.closest('[class*="apply-field-"]')) ||
        el
      ).checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) ||
      el.closest("nav,header,[role=navigation],[role=search]") ||
      el.placeholder === "搜索职位关键词" ||
      (locked && !includeLocked) ||
      el.closest('[aria-hidden="true"]') ||
      el.closest("[role=listbox],[role=option],[data-fj-popup]") ||
      ["submit", "reset", "button", "hidden", "image"].includes(type)
    )
      continue;
    const box = el.closest("fieldset,section,[role=group]"),
      heading = (b: any) =>
        b?.querySelector("legend,h2,h3,h4")?.textContent?.trim() ||
        b?.getAttribute("aria-label") ||
        "";
    const record = item?.closest(".ux-standard-form");
    let branch = record;
    let title: Element | null = null;
    while (branch?.parentElement && branch.parentElement !== editor) {
      const candidate = Array.from(branch.parentElement.children).find(
        (sibling) =>
          sibling !== branch &&
          sibling.matches("[id],h2,h3,h4,[role=heading]") &&
          !!(
            sibling.compareDocumentPosition(branch!) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ) &&
          sibling.checkVisibility() &&
          sibling.textContent?.trim() &&
          !sibling.querySelector(".ux-standard-form"),
      );
      title = candidate ?? null;
      if (title) break;
      branch = branch.parentElement;
    }
    const section =
      el.dataset.fjSection || title?.textContent?.trim() || heading(box);
    const peers = title
      ? [...title.parentElement!.querySelectorAll(".ux-standard-form")]
      : box
        ? [
            ...document.querySelectorAll("fieldset,section,[role=group]"),
          ].filter((b) => heading(b) === section)
        : [];
    const nativeRadio = !widget && type === "radio";
    const radioLegend =
      nativeRadio &&
      el
        .closest("fieldset")
        ?.querySelector(":scope > legend")
        ?.textContent?.trim();
    const name =
      el.dataset.fjPlatformLabel ||
      item
        ?.querySelector(".form-item__title .form-item__text")
        ?.textContent?.trim() ||
      (uploadTitle && uploadTitle.textContent?.trim()) ||
      (nativeRadio && (radioLegend || el.name)) ||
      el.getAttribute("aria-label") ||
      el
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim())
        .filter(Boolean)
        .join(" ") ||
      (type === "checkbox" &&
        Array.from(el.labels || [], (l: HTMLLabelElement) =>
          l.textContent?.trim(),
        )
          .filter(Boolean)
          .join(" ")) ||
      nativeLabel(el) ||
      el.dataset.fjLabel ||
      ((!el.placeholder || /^(请输入|请选择)$/.test(el.placeholder)) &&
        pairedLabel(el)) ||
      el.placeholder ||
      el.name ||
      (manual ? "未命名必填项" : "");
    const token =
      nodeTokens.get(el) ||
      crypto.randomUUID?.() ||
      Math.random().toString(36).slice(2);
    if (nativeRadio) nativeRadios.set(el, token);
    const selectOptions =
      el instanceof HTMLSelectElement
        ? Array.from(el.options).filter(
            (o) =>
              o.value.trim() &&
              o.label.trim() &&
              !o.closest(
                ':disabled,[hidden],[aria-hidden="true"],[aria-disabled="true"]',
              ) &&
              !/^(?:[-—\s]*请选择(?:一项)?[-—\s]*|please select|select an option)$/i.test(
                o.label.trim(),
              ),
          )
        : undefined;
    if (item) scannedItems.add(item);
    nodeTokens.set(el, token);
    el.setAttribute("data-wangshen", token);
    if (beisenUpload) uploader.setAttribute("data-fj-upload", token);
    fields.push({
      name,
      section,
      index: el.hasAttribute("data-fj-index")
        ? Number(el.dataset.fjIndex)
        : Math.max(peers.indexOf(record || box), 0),
      type,
      token,
      locked,
      moka: mokaField,
      mokaUpload: el.hasAttribute("data-fj-moka-upload"),
      mokaError:
        el.dataset.fjMokaError ||
        (mokaField &&
        (el.getAttribute("aria-invalid") === "true" ||
          (el.value && el.validity && !el.validity.valid))
          ? el.validationMessage || "网页校验未通过"
          : undefined),
      ...(type === "file" && {
        multiple: el.multiple,
        accept: el.accept,
        beisenUpload: !!beisenUpload,
      }),
      manualOrder:
        item && manual
          ? [...(record || editor!).querySelectorAll(".form-item")].indexOf(
              item,
            )
          : undefined,
      option: el.value || "",
      role: el.getAttribute("role"),
      widget,
      beisen: el.hasAttribute("data-fj-beisen"),
      phoenixForm: !!record,
      required: !!(
        el.required ||
        el.hasAttribute("data-fj-required") ||
        el.getAttribute("aria-required") === "true" ||
        item?.querySelector(".form-item__required")
      ),
      options:
        selectOptions?.map((o) => o.label) ??
        (type === "checkbox" && !widget ? ["是", "否"] : []),
      ...(type === "checkbox" && !widget
        ? { optionsStatus: "complete" as const }
        : {}),
      ...(selectOptions
        ? {
            optionsStatus: "complete" as const,
            hasSelection: selectOptions.some((o) => o.selected),
            selectIndices: selectOptions.map((o) => o.index),
          }
        : {}),
    });
  }
  const byToken = new Map(fields.map((f) => [f.token, f]));
  const byForm = new Map<HTMLFormElement | null, Map<string, string>>();
  const members = new Map<
    string,
    { token: string; label: string; checked: boolean }[]
  >();
  const merged = new Set<string>();
  for (const [radio, token] of nativeRadios) {
    const groups = byForm.get(radio.form) ?? new Map<string, string>();
    byForm.set(radio.form, groups);
    const first = (radio.name && groups.get(radio.name)) || token;
    if (radio.name) groups.set(radio.name, first);
    const field = byToken.get(first)!;
    if (first !== token) {
      field.required ||= byToken.get(token)!.required;
      merged.add(token);
    }
    const options = members.get(first) ?? [];
    const label =
      radio.getAttribute("aria-label") ||
      radio
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim())
        .filter(Boolean)
        .join(" ") ||
      Array.from(radio.labels ?? [], (l) => l.textContent?.trim())
        .filter(Boolean)
        .join(" ") ||
      radio.getAttribute("value") ||
      "";
    options.push({ token, label: label.trim(), checked: radio.checked });
    members.set(first, options);
  }
  return fields
    .filter((f) => !merged.has(f.token))
    .map((f) => {
      const radios = members.get(f.token);
      if (!radios) return f;
      const owner = document.querySelector<HTMLInputElement>(
        '[data-wangshen="' + f.token + '"]',
      )!.form;
      return {
        ...f,
        nativeRadios: radios,
        radioGroup: [
          owner
            ? owner.id || String(Array.from(document.forms).indexOf(owner))
            : "",
          document.querySelector<HTMLInputElement>(
            '[data-wangshen="' + f.token + '"]',
          )!.name,
        ],
        options: radios.map((r) => r.label).filter(Boolean),
        optionsStatus: radios.every((r) => r.label)
          ? ("complete" as const)
          : ("partial" as const),
      };
    });
}
async function moveTo(page: Page, locator: import("playwright").Locator) {
  const box = await locator.boundingBox();
  if (!box) throw Error("控件当前不可见");
  await humanHover(page, box.x + box.width / 2, box.y + box.height / 2);
}
export async function readFields(page: Page, includeLocked = false) {
  await page.evaluate(platformFormInPage);
  await page.evaluate(annotateBeisen);
  await page.evaluate(annotateWidgets);
  return page.evaluate(scanDocument, includeLocked);
}
const matchReasons = {
  field_unrecognized: "未识别网页字段，可关联到当前条目的档案字段",
  field_ambiguous: "网页字段可能对应多个档案字段，请确认映射",
  record_unbound: "网页上的这段经历尚未对应到档案条目",
  value_missing: "已识别字段，档案中缺少资料",
  value_conflict: "资料冲突，请核对该字段的有效值",
};

async function hasManualValue(
  page: Page,
  f: ReturnType<typeof scanDocument>[number],
) {
  if ("nativeRadios" in f && f.nativeRadios)
    return f.nativeRadios.some((radio) => radio.checked);
  if (f.type.startsWith("select")) return f.hasSelection;
  const control = page.locator('[data-wangshen="' + f.token + '"]');
  if (f.widget) {
    const read = f.beisen ? readBeisenValue : readWidgetValue;
    return !!(await read(control).catch(() => null))?.current;
  }
  if (["checkbox", "radio"].includes(f.type)) return control.isChecked();
  return !!(await control.inputValue().catch(() => "")).trim();
}

type ContextField = {
  id: string;
  label: string;
  type: string;
  required: boolean;
  status: "gap" | "filled" | "empty" | "unreadable";
  value: string | string[] | null;
};

async function gapSectionContexts(
  page: Page,
  fields: Awaited<ReturnType<typeof readFields>>,
  details: { id: string }[],
  gaps: { id: string; label: string }[],
) {
  const gapById = new Map(gaps.map((gap) => [gap.id, gap]));
  const byToken = new Map(fields.map((f, i) => [f.token, details[i]]));
  const affected = new Set(
    fields.filter((_, i) => gapById.has(details[i].id)).map((f) => f.section),
  );
  const sections = new Map<string, Map<number, ContextField[]>>();
  // A final scan includes visible locked siblings and observes current DOM order.
  // Keep previously diagnosed controls addressable if the page detached one.
  const latest = (await readFields(page, true)).filter((f) =>
    affected.has(f.section),
  );
  const currentTokens = new Set(latest.map((f) => f.token));
  const detachedGaps = fields.filter(
    (f, i) => gapById.has(details[i].id) && !currentTokens.has(f.token),
  );
  const selected = latest.concat(detachedGaps);
  const observed = await readFieldValues(page, selected);
  for (const [i, field] of selected.entries()) {
    let rows = sections.get(field.section);
    if (!rows) sections.set(field.section, (rows = new Map()));
    let row = rows.get(field.index);
    if (!row) rows.set(field.index, (row = []));
    const detail = byToken.get(field.token);
    const id = detail?.id ?? `context-${fieldId(page.url(), field)}-${i + 1}`;
    const gap = gapById.get(id);
    const reading = observed[i];
    row.push({
      id,
      label: gap?.label || field.name || "未识别字段",
      type: field.type,
      required: field.required,
      status: gap ? "gap" : reading.status,
      value: reading.value,
    });
  }
  return Array.from(sections, ([section, rows]) => ({
    section: section || "个人信息",
    rows: Array.from(rows, ([index, fields]) => ({ index, fields })),
  }));
}

export async function drive(page: Page, s: Store, task: string) {
  const origin = new URL(page.url()).origin;
  const taskRow = s.db.prepare("select url from tasks where id=?").get(task);
  const target = String(taskRow?.url ?? page.url());
  const onMoka = isMokaUrl(target);
  const targetKey = mokaKey(target);
  const samePage = () =>
    new URL(page.url()).origin === origin &&
    (!onMoka || (targetKey !== null && mokaKey(page.url()) === targetKey));
  const ruleScope = onMoka ? recruitingRuleScope(target) : origin;
  const expected = new Set<string>();
  const mokaWrites = new Map<string, string>();
  const pending = getPendingFieldEdits(s, task);
  const rejectPending = (reason: string) => {
    for (const edit of pending.splice(0)) {
      finishFieldEdit(s, edit.job, { status: "rejected", reason });
    }
  };
  const review = (reason: string) => {
    rejectPending("step_changed");
    return { state: "needs_review", reason, gaps: [] };
  };
  for (let step = 0; step < 24; step++) {
    if (!samePage()) return review("站点或岗位发生变化");
    const previewReview = await captureSubmissionPreview(page, s, task);
    if (previewReview) {
      rejectPending("step_changed");
      const body = await page.locator("body").innerText();
      const result = previewReview.differences
        ? review("最终预览与档案或官网草稿存在差异，请核对")
        : onMoka || [...expected].every((value) => body.includes(value))
          ? { state: "ready_for_review", gaps: [] }
          : review("预览未展示全部已填写内容，请核对");
      return { ...result, review: previewReview };
    }
    let allFields = await readFields(page, true);
    let fields = allFields.some((field) => field.moka)
      ? allFields.filter((field) => !field.locked)
      : await readFields(page);
    let addControls = await discoverAdds(page);
    if (step === 0 && !fields.length && !addControls.size) {
      // Client-rendered application pages may initially contain just the site header.
      await page
        .waitForFunction(
          () =>
            Array.from(
              document.querySelectorAll(
                "main input,textarea,select,input:not([type=hidden]),[role=combobox],[role=switch],.form-item,.ant-select,.ud__select",
              ),
            ).some(
              (el) =>
                !el.closest("header,nav,[role=search],[role=navigation]") &&
                el.getAttribute("placeholder") !== "搜索职位关键词" &&
                el.checkVisibility(),
            ),
          undefined,
          { timeout: 4500 },
        )
        .catch(() => {});
      if (!samePage()) return review("站点或岗位发生变化");
      allFields = await readFields(page, true);
      fields = allFields.some((field) => field.moka)
        ? allFields.filter((field) => !field.locked)
        : await readFields(page);
      addControls = await discoverAdds(page);
    }
    const moka = onMoka || allFields.some((field) => field.moka);
    const repeats = (section: string) => repeatable(section, moka);
    if (moka && !allFields.some((field) => field.moka))
      return review("未识别到可核对的 Moka 申请字段");
    if (allFields.some(privateField)) {
      rejectPending("step_changed");
      return { state: "login_required", gaps: [] };
    }
    const sources = new Map(
      [...new Set(fields.map((f) => f.section))].map(
        (section) =>
          [
            section,
            s.records(
              group(section || "个人信息"),
              fields.some((f) => f.section === section && f.phoenixForm),
            ),
          ] as const,
      ),
    );
    const recordDifferences: RecordDifference[] = [];
    const repeatableFields = allFields.filter((field) =>
      repeats(field.section),
    );
    const existingSections = [
      ...new Set(repeatableFields.map((field) => field.section)),
    ];
    for (const [buttonSection, controls] of addControls) {
      if (existingSections.includes(buttonSection)) continue;
      const peers = existingSections.filter(
        (section) => kindFor(section) === kindFor(buttonSection),
      );
      if (peers.length !== 1) continue;
      addControls.set(peers[0], [
        ...(addControls.get(peers[0]) ?? []),
        ...controls,
      ]);
      addControls.delete(buttonSection);
    }
    const repeatableSections = [
      ...new Set([...existingSections, ...addControls.keys()]),
    ];
    const ambiguousRecords = new Set<string>();
    let added = false;
    if (repeatableSections.length) {
      const scan = repeatableFields;
      const readings = await readFieldValues(page, scan);
      const pending = pendingAdds(s, task);
      for (const section of repeatableSections) {
        const controls = addControls.get(section) ?? [];
        const sectionFields = scan.filter((f) => f.section === section);
        const beisen =
          !!sectionFields.some((f) => f.phoenixForm) ||
          !!(await page.locator(".form-root").count());
        const candidates = recordCandidates(s, section, beisen, moka);
        const difference = reconcileRecords(
          s,
          task,
          page.url(),
          section,
          candidates,
          scan.flatMap((f, i) =>
            f.section === section ? [{ ...f, value: readings[i].value }] : [],
          ),
          controls.length === 1,
          beisen,
          moka,
        );
        recordDifferences.push(difference);
        const bound: string[] = [];
        for (const row of difference.rows) {
          if (row.recordId) bound[row.index] = row.recordId;
          else if (candidates.length)
            ambiguousRecords.add(JSON.stringify([group(section), row.index]));
        }
        sources.set(section, { section: group(section), records: bound });
        for (const request of pending.filter(
          (entry) => entry.section === section,
        )) {
          const candidate = difference.candidates.find(
            (entry) => entry.recordId === request.recordId,
          );
          if (request.url && request.url !== page.url()) continue;
          if (candidate?.status === "bound") {
            const row = difference.rows.find(
              (entry) => entry.recordId === request.recordId,
            );
            if (row)
              saveBinding(
                s,
                task,
                page.url(),
                section,
                request.recordId,
                sectionFields
                  .filter((field) => field.index === row.index)
                  .map((field) => field.token),
              );
            completeAdd(s, task, request);
            continue;
          }
          if (request.url) {
            const unmatched = difference.rows.filter(
              (entry) => !entry.recordId,
            );
            if (
              candidate &&
              request.beforeCount !== null &&
              difference.rows.length === request.beforeCount + 1 &&
              unmatched.length === 1 &&
              unmatched[0].status === "unbound"
            ) {
              s.profile.transaction(() => {
                saveBinding(
                  s,
                  task,
                  page.url(),
                  section,
                  request.recordId,
                  sectionFields
                    .filter((field) => field.index === unmatched[0].index)
                    .map((field) => field.token),
                );
                completeAdd(s, task, request);
              });
              added = true;
              break;
            }
            return { ...review("请核对上次新增操作"), recordDifferences };
          }
          if (candidate?.status !== "missing" || controls.length !== 1)
            continue;
          const before = difference.rows.length;
          const addUrl = page.url();
          if (!beginAdd(s, task, request, addUrl, before))
            return { ...review("新增操作已在处理中"), recordDifferences };
          const existing = new Set(sectionFields.map((f) => f.token));
          await controls[0].click().catch(() => {});
          let latest: typeof sectionFields;
          let slots: Set<number>;
          const deadline = Date.now() + 3500;
          do {
            if (page.url() !== addUrl)
              return { ...review("站点发生变化"), recordDifferences };
            latest = (await readFields(page, true)).filter(
              (f) => f.section === section,
            );
            slots = new Set(latest.map((f) => f.index));
            if (slots.size !== before) break;
            await page.waitForTimeout(80);
          } while (Date.now() < deadline);
          const original = new Set(
            latest.filter((f) => existing.has(f.token)).map((f) => f.index),
          );
          const newSlots = [...slots].filter((slot) => !original.has(slot));
          if (
            slots.size === before + 1 &&
            (original.size !== before || newSlots.length !== 1)
          ) {
            // A rerender replaced the existing nodes. Reconcile the checked
            // count with the pending action and current identity evidence.
            added = true;
            break;
          }
          if (slots.size !== before + 1)
            return {
              ...review("页面未确认新增一条" + section),
              recordDifferences,
            };
          s.profile.transaction(() => {
            saveBinding(
              s,
              task,
              page.url(),
              section,
              request.recordId,
              latest
                .filter((field) => field.index === newSlots[0])
                .map((field) => field.token),
            );
            completeAdd(s, task, request);
          });
          added = true;
          break;
        }
        if (added) break;
      }
    }
    if (added) continue;
    const recordStatus = recordDifferences.length ? { recordDifferences } : {};
    const hasRecordGaps = recordDifferences.some(({ candidates }) =>
      candidates.some(
        (candidate) => !candidate.skipped && candidate.status !== "bound",
      ),
    );
    for (const [section, source] of sources) {
      if (!section || repeats(section) || moka) continue;
      const count = () =>
        Math.max(
          -1,
          ...fields.filter((f) => f.section === section).map((f) => f.index),
        ) + 1;
      const kind = kindFor(section);
      const maxSkillRows = Math.max(
        1,
        Number(process.env.WANGSHEN_MAX_SKILL_ROWS) || 8,
      );
      const targetCount =
        kind === "skill"
          ? Math.min(source.records.length, maxSkillRows)
          : source.records.length;
      const sectionNames = [
        ...new Set([section, ...(descriptor(kind)?.sections ?? [])]),
      ];
      const escapedNames = sectionNames.map((s) =>
        s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      );
      const addPattern = new RegExp(
        `^(?:\\+\\s*)?(?:添加|新增)\\s*(?:${escapedNames.join("|")})$`,
      );
      const resolveAddControl = async () => {
        const exactName = "添加" + section;
        const exactBtn = page
          .getByRole("button", { name: exactName, exact: true })
          .filter({ visible: true });
        if ((await exactBtn.count()) === 1) return exactBtn;
        const exactText = page
          .locator(".form-root")
          .getByText(exactName, { exact: true })
          .filter({ visible: true });
        if ((await exactText.count()) === 1) return exactText;
        const aliasBtn = page
          .getByRole("button", { name: addPattern })
          .filter({ visible: true });
        if ((await aliasBtn.count()) === 1) return aliasBtn;
        const aliasRoot = page
          .locator(
            '.form-root button, .form-root [role="button"], .form-root a, .form-root span, .form-root [class*="add"]',
          )
          .filter({ hasText: addPattern, visible: true });
        const leaf = aliasRoot.filter({
          hasNot: page.locator('button, [role="button"], a, span'),
        });
        if ((await leaf.count()) === 1) return leaf;
        if ((await aliasRoot.count()) === 1) return aliasRoot;
        return null;
      };
      while (count() < targetCount) {
        const add = await resolveAddControl();
        if (!add || !(await add.isEnabled().catch(() => true))) break;
        const before = count();
        await add.click();
        const deadline = Date.now() + 3500;
        do {
          fields = await readFields(page);
          if (count() > before) break;
          await page.waitForTimeout(80);
        } while (Date.now() < deadline);
        if (count() === before && before >= 1) break;
        if (count() !== before + 1)
          return review("页面未确认新增一条" + section);
      }
    }
    const unboundSections = new Set<string>();
    for (const [section, source] of sources) {
      if (repeats(section)) continue;
      const bound = bindRows(
        s,
        task,
        page.url(),
        section,
        source.records,
        fields,
      );
      if (!bound) unboundSections.add(section);
      source.records = bound ?? [];
    }
    const gaps = [];
    let expanded = false;
    let usedWidget = false;
    const idFor = (f: (typeof fields)[number]) => {
      const id = fieldId(page.url(), f);
      const entity = sources.get(f.section)?.records[f.index];
      if (entity && repeats(f.section)) return fieldId(page.url(), f, entity);
      return entity &&
        s.db.prepare("select 1 from records where id=?").get(entity)
        ? hash(JSON.stringify([id, entity])).slice(0, 24)
        : id;
    };
    const ids = fields.map(idFor);
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    const ambiguousRows = new Set(ambiguousRecords);
    const rowKey = (f: (typeof fields)[number]) =>
      JSON.stringify([group(f.section || "个人信息"), f.index]);
    for (const [i, id] of ids.entries()) {
      if (seen.has(id)) {
        duplicates.add(id);
        const f = fields[i];
        // Identical fields in a repeating section may be separate records
        // that the scanner has collapsed into one row.
        if (kindFor(f.section || "个人信息") !== "person")
          ambiguousRows.add(rowKey(f));
      }
      seen.add(id);
    }
    const matches = fields.map((f) => {
      const source = sources.get(f.section)!;
      const name =
        f.moka && f.name === "职责" && kindFor(f.section) === "project"
          ? "项目角色"
          : f.name;
      return s.matchField(
        ruleScope,
        source.section,
        source.records[f.index] ?? "",
        name,
        f.phoenixForm,
      );
    });
    const fieldDetails = fields.map((f, position) => {
      const { section, records } = sources.get(f.section)!;
      const id = ids[position];
      return {
        // The position only distinguishes read-only diagnostics. Answers can
        // never be saved or replayed using this ID.
        id: duplicates.has(id) ? `manual-${id}-${position + 1}` : id,
        label: f.name,
        ...(matches[position].fieldKey && {
          fieldKey: matches[position].fieldKey,
        }),
        section,
        entity: records[f.index] ?? "",
        index: f.index,
        options: f.options,
        ...(f.optionsStatus && { optionsStatus: f.optionsStatus }),
        type: f.type,
        ...(f.type === "file" && {
          multiple: f.multiple,
          ...(f.accept && { accept: f.accept }),
        }),
        required: f.required,
      };
    });
    const { persistSnapshot, applyEdits } = formSnapshots(page, s, task, {
      readFields,
      fields,
      fieldDetails,
      idFor,
      rowKey,
      unboundSections,
      ambiguousRows,
      repeatableSections,
      moka,
      gaps,
    });
    await applyEdits(pending);
    for (const [position, f] of fields.entries()) {
      if (!samePage()) return review("站点或岗位发生变化");
      const field = fieldDetails[position];
      const { id } = field;
      const duplicate = duplicates.has(ids[position]);
      const unnamed = !f.name.trim() || /^(请输入|请选择)$/.test(f.name.trim());
      const unbound =
        unboundSections.has(f.section) || ambiguousRows.has(rowKey(f));
      if (duplicate || unnamed || unbound) {
        if (!(await hasManualValue(page, f))) {
          const issue = duplicate
            ? {
                reasonCode: "field_ambiguous",
                reason: "字段标识重复，无法确定写回位置",
              }
            : unbound
              ? {
                  reasonCode: "record_unbound",
                  reason: "这段经历无法唯一对应档案条目",
                }
              : {
                  reasonCode: "field_unrecognized",
                  reason: "无法确定控件的字段名",
                };
          gaps.push({
            ...field,
            entity: "",
            label: unnamed ? "未识别字段" : f.name,
            manual: true,
            ...issue,
            reason: `${issue.reason}，请在页面核对第 ${position + 1} 个控件`,
          });
        }
        continue;
      }
      if (f.type === "manual") {
        if (f.moka)
          gaps.push({
            ...field,
            manual: true,
            reasonCode: "control_unavailable",
            reason: "请在网页中核对这个控件",
          });
        continue;
      }
      const control = page.locator('[data-wangshen="' + f.token + '"]');
      if ((usedWidget || moka) && !(await control.count())) {
        expanded = true;
        break;
      }
      const findAnswer = s.db.prepare(
        "select payload from answers where task=? and field=?",
      );
      let ans = findAnswer.get(task, id);
      if (!ans && onMoka) {
        const legacy = fieldId(target, f, undefined, false);
        ans = field.entity
          ? findAnswer.get(
              task,
              hash(JSON.stringify([legacy, field.entity])).slice(0, 24),
            )
          : !repeats(f.section)
            ? findAnswer.get(task, legacy)
            : undefined;
      }
      if (!ans && field.entity && repeats(f.section)) {
        const difference = recordDifferences.find(
          (entry) => entry.section === f.section,
        );
        const previous = (difference?.rows ?? []).flatMap(({ index }) => {
          const legacy = fieldId(page.url(), { ...f, index });
          const saved = findAnswer.get(
            task,
            hash(JSON.stringify([legacy, field.entity])).slice(0, 24),
          );
          return saved ? [saved] : [];
        });
        if (previous.length === 1) ans = previous[0];
      }
      const match = matches[position];
      const facts = match.values;
      const value = ans
        ? JSON.parse(String(ans.payload)).value
        : facts.length === 1
          ? String(facts[0].value)
          : undefined;
      const reasonCode = match.reasonCode ?? "control_rejected";
      const missing = {
        reasonCode,
        reason: match.reasonCode
          ? matchReasons[match.reasonCode]
          : "控件未确认接受该值",
      };
      if (f.beisenUpload || f.mokaUpload) {
        try {
          const beisenWrapper = page.locator(
            '[data-fj-upload="' + f.token + '"]',
          );
          let effectiveValue = value;
          if (effectiveValue == null) {
            const existingNames = f.mokaUpload
              ? await readMokaFileNames(control).catch(() => null)
              : await readBeisenFileNames(beisenWrapper).catch(() => null);
            if (Array.isArray(existingNames) && existingNames.length === 0) {
              effectiveValue = resolveDefaultAttachment(
                s,
                f.section,
                f.name,
                f.accept,
              );
            }
          }
          const paths =
            effectiveValue == null
              ? []
              : validatedAttachmentPaths(s, effectiveValue, !!f.multiple);
          if (
            f.mokaUpload &&
            paths.some((path) => !attachmentMatchesAccept(path, f.accept))
          )
            throw Error("附件格式不符合网页上传栏要求");
          const issue = f.mokaUpload
            ? await checkMokaUpload(control, paths, f.required)
            : await checkBeisenUpload(beisenWrapper, paths, !!f.multiple, {
                db: s.db,
                task,
                field: id,
              });
          if (issue) gaps.push({ ...field, ...issue });
          if (f.mokaUpload && paths.length && !issue) {
            const refreshed = await readFields(page);
            if (
              refreshed.length !== fields.length ||
              refreshed.some(
                (next, i) =>
                  next.token !== fields[i].token ||
                  next.option !== fields[i].option,
              )
            ) {
              expanded = true;
              break;
            }
          }
        } catch (err) {
          gaps.push({
            ...field,
            reasonCode: "attachment_error",
            reason:
              err instanceof Error
                ? err.message.split("\n")[0]
                : "附件上传失败",
          });
        }
        continue;
      }
      if (f.widget) {
        usedWidget = true;
        const operate = f.beisen ? operateBeisen : operateWidget;
        try {
          const result = await operate(
            page,
            control,
            value,
            match.valueType,
            match.fieldKey,
          );
          if (result.reason || !result.current) {
            gaps.push({
              ...field,
              options: result.options,
              ...(result.multiple && { type: "picker-multiple" }),
              ...(result.optionsStatus && {
                optionsStatus: result.optionsStatus,
              }),
              ...((result.manual || result.optionsStatus === "unavailable") && {
                manual: true,
              }),
              ...(result.reason
                ? {
                    reason: result.reason,
                    reasonCode: result.reasonCode ?? "control_unavailable",
                  }
                : missing),
            });
          } else {
            if (!["check", "checkbox", "switch"].includes(f.type))
              expected.add(result.current);
            if (moka && value !== undefined && result.current)
              mokaWrites.set(id, result.current);
          }
        } catch {
          const choice = [
            "picker",
            "radio-group",
            "check",
            "checkbox",
            "switch",
          ].includes(f.type);
          gaps.push({
            ...field,
            ...(choice && { optionsStatus: "unavailable", manual: true }),
            reasonCode: "control_unavailable",
            reason: "控件已变化或未确认接受该值",
          });
        }
        continue;
      }
      if ("nativeRadios" in f && f.nativeRadios) {
        if (f.nativeRadios.some((radio) => radio.checked)) continue;
        if (!value) {
          gaps.push({ ...field, ...missing });
          continue;
        }
        const matches = f.nativeRadios.filter((radio) => radio.label === value);
        if (matches.length !== 1) {
          gaps.push({
            ...field,
            reasonCode: "option_incompatible",
            reason: "单选候选不存在或不唯一",
          });
          continue;
        }
        const target = page.locator(
          '[data-wangshen="' + matches[0].token + '"]',
        );
        try {
          await target.check();
          if (!(await target.isChecked())) throw Error();
          if (moka) mokaWrites.set(id, value);
        } catch {
          gaps.push({
            ...field,
            reasonCode: "control_rejected",
            reason: "控件未确认接受该值",
          });
        }
        continue;
      }
      const choice = ["checkbox", "radio"].includes(f.type);
      const placeholder = f.type.startsWith("select") && !f.hasSelection;
      const current = placeholder
        ? ""
        : choice
          ? (await control.isChecked())
            ? "checked"
            : ""
          : await control.inputValue().catch(() => "");
      if (current) {
        if (!choice && f.type !== "file") {
          expected.add(
            f.type.startsWith("select")
              ? (
                  await control.locator("option:checked").allTextContents()
                ).join(",")
              : current,
          );
        }
        continue;
      }
      const fileFallback =
        !value && f.type === "file"
          ? resolveDefaultAttachment(s, f.section, f.name, f.accept)
          : undefined;
      const effectiveValue = value ?? fileFallback;
      if (!effectiveValue) {
        gaps.push({ ...field, ...missing });
        continue;
      }
      if (f.type === "date" && /^\d{4}-\d{2}$/.test(effectiveValue)) {
        gaps.push({
          ...field,
          reasonCode: "date_precision",
          reason: "网页要求具体日期，现有材料仅精确到月",
        });
        continue;
      }
      try {
        if (f.type === "file") {
          const paths = validatedAttachmentPaths(
            s,
            effectiveValue,
            !!f.multiple,
          );
          await control.setInputFiles(paths);
        } else if (choice) {
          if (["是", "true", f.option, f.name].includes(value)) {
            await moveTo(page, control);
            await control.check();
          } else if (!["否", "false"].includes(value)) {
            gaps.push({
              ...field,
              reasonCode: "option_incompatible",
              reason: "此控件需要是或否",
            });
            continue;
          }
        } else if (f.type.startsWith("select")) {
          await humanPause(page);
          const choices =
            f.type === "select-multiple" ? value.split(/[,，]/) : [value];
          if (
            choices.some(
              (v: string) =>
                !f.options.includes(v) ||
                f.options.indexOf(v) !== f.options.lastIndexOf(v),
            )
          ) {
            gaps.push({
              ...field,
              reasonCode: "option_incompatible",
              reason: "网页选项中没有唯一匹配的值",
            });
            continue;
          }
          const targets = choices.map((v: string) => ({
            index: f.selectIndices![f.options.indexOf(v)],
          }));
          await control.selectOption(targets, { timeout: 2000 });
          if (
            (
              await control
                .locator("option:checked")
                .evaluateAll((opts) =>
                  opts.map((o) => (o as HTMLOptionElement).label),
                )
            )
              .sort()
              .join() !== choices.sort().join()
          )
            throw Error();
          if (moka)
            mokaWrites.set(
              id,
              targets
                .map(({ index }) => f.options[f.selectIndices!.indexOf(index)])
                .join(","),
            );
        } else {
          await moveTo(page, control);
          await humanPause(page);
          const text =
            f.type === "month" && /^\d{4}-\d{2}-\d{2}$/.test(value)
              ? value.slice(0, 7)
              : value;
          await control.fill(text);
          await control.blur();
          if ((await control.inputValue()) !== text) throw Error();
          expected.add(text);
          if (moka) mokaWrites.set(id, text);
          continue;
        }
        if (!choice && f.type !== "file") expected.add(value);
        if (moka && choice && ["是", "true", f.option, f.name].includes(value))
          mokaWrites.set(id, "是");
      } catch (error) {
        if (f.type === "file" && error instanceof Error) {
          gaps.push({
            ...field,
            reasonCode: "attachment_error",
            reason: error.message.split("\n")[0],
          });
        } else {
          gaps.push({
            ...field,
            reasonCode: "control_rejected",
            reason: "控件未确认接受该值",
          });
        }
      }
    }
    if (expanded) continue;
    if (usedWidget || moka) {
      const refreshed = await readFields(page);
      if (
        refreshed.length !== ids.length ||
        refreshed.some(
          (f, i) =>
            idFor(f) !== ids[i] ||
            (moka &&
              (f.token !== fields[i].token ||
                f.required !== fields[i].required)),
        )
      )
        continue;
      fields = refreshed;
    }
    if (moka) {
      const lockedRequired = allFields.filter(
        (field) => field.moka && field.locked && field.required,
      );
      const readings = await readFieldValues(page, [
        ...fields,
        ...lockedRequired,
      ]);
      const byId = new Map(gaps.map((gap) => [gap.id, gap]));
      for (const [i, field] of fields.entries()) {
        const detail = fieldDetails[i];
        const reading = readings[i];
        const invalid = field.mokaError;
        const written = mokaWrites.get(detail.id);
        const observed = Array.isArray(reading.value)
          ? reading.value.join(",")
          : reading.value;
        const changed = written !== undefined && written !== observed;
        const empty =
          reading.status !== "filled" ||
          (field.required &&
            ["checkbox", "check", "switch"].includes(field.type) &&
            reading.value === "否");
        if (
          invalid ||
          changed ||
          (field.required && empty && !byId.has(detail.id))
        ) {
          byId.set(detail.id, {
            ...detail,
            ...byId.get(detail.id),
            reasonCode: "control_rejected",
            reason:
              invalid ||
              (changed ? "填写后网页值发生变化，请核对" : "未能确认必填项的值"),
          });
        }
      }
      for (const [index, field] of lockedRequired.entries()) {
        if (
          readings[fields.length + index].status === "filled" &&
          !field.mokaError
        )
          continue;
        const id = "locked-" + fieldId(page.url(), field);
        byId.set(id, {
          id,
          label: field.name,
          section: group(field.section || "个人信息"),
          entity: "",
          index: field.index,
          type: field.type,
          options: field.options,
          required: true,
          manual: true,
          reasonCode: "control_unavailable",
          reason: field.mokaError || "必填控件当前尚不可填写",
        });
      }
      gaps.splice(0, gaps.length, ...byId.values());
      const requiredFields = {
        total:
          fields.filter((field) => field.required).length +
          lockedRequired.length,
        remaining: gaps.filter((gap) => gap.required).length,
      };
      await persistSnapshot();
      const draftReview = requiredFields.remaining
        ? undefined
        : submissionReview(s, task);
      return {
        state:
          requiredFields.remaining ||
          hasRecordGaps ||
          gaps.some((gap) => gap.reasonCode === "control_rejected")
            ? "needs_input"
            : draftReview?.differences
              ? "needs_review"
              : "ready_for_review",
        ...(draftReview?.differences && {
          reason: "官网表单与档案存在差异，请核对",
        }),
        requiredFields,
        ...recordStatus,
        gaps,
        ...(draftReview && { review: draftReview }),
        ...(gaps.length && {
          sectionContexts: await gapSectionContexts(
            page,
            fields,
            fieldDetails,
            gaps,
          ),
        }),
      };
    }
    if (fields.some((field) => field.phoenixForm)) {
      const marked = page.locator(".form-root .form-item:visible").filter({
        has: page.locator(
          '.form-item__required, [data-wangshen][required], [data-wangshen][aria-required="true"]',
        ),
      });
      const total = await marked.count();
      if (total) {
        const missingTokens = gaps
          .filter((g) => g.required)
          .map(
            (g) => fields[fieldDetails.findIndex((f) => f.id === g.id)].token,
          );
        const checks = await marked.evaluateAll(
          (items, { missing, tokens }) => {
            const scanned = new Set(tokens);
            return items.map((item) => {
              const controls = [
                item as HTMLElement,
                ...item.querySelectorAll<HTMLElement>("[data-wangshen]"),
              ].filter((el) =>
                scanned.has(el.getAttribute("data-wangshen") || ""),
              );
              const associated = controls.map((el) =>
                el.getAttribute("data-wangshen")!,
              );
              const el = controls[0];
              if (!el)
                return {
                  associated,
                  reasonCode: "control_unavailable",
                  reason: "控件已变化",
                };
              if (
                item.matches('[aria-invalid="true"]') ||
                item.querySelector('[aria-invalid="true"]')
              )
                return {
                  associated,
                  reasonCode: "control_rejected",
                  reason: "页面校验未通过，请在网页中核对",
                };
              if (el === item) {
                const file =
                  item.querySelector<HTMLInputElement>('input[type="file"]');
                return {
                  associated,
                  reasonCode: "control_unavailable",
                  reason: file?.files?.length
                    ? ""
                    : "控件未识别，请在网页中人工完成",
                };
              }
              if (associated.some((token) => missing.includes(token)))
                return { associated };
              if (
                el instanceof HTMLInputElement &&
                el.type === "file" &&
                el.closest("[data-fj-upload]")
              )
                return { associated };
              let empty = false;
              if (
                el instanceof HTMLInputElement ||
                el instanceof HTMLTextAreaElement ||
                el instanceof HTMLSelectElement
              ) {
                empty = !el.value.trim();
              } else if (el.matches(".phoenix-radio-group")) {
                empty = !el.querySelector(
                  '.phoenix-radio--checked,input:checked,[aria-checked="true"]',
                );
              } else if (el.matches(".phoenix-select")) {
                const until =
                  el.dataset.fjDateId &&
                  document.querySelector(
                    '[data-fj-date-until-now="' +
                      CSS.escape(el.dataset.fjDateId) +
                      '"]',
                  );
                const ongoing =
                  until &&
                  (until.matches(
                    '.phoenix-checkbox--checked,[aria-checked="true"]',
                  ) ||
                    until.querySelector(
                      'input:checked,[class*="realInput--checked"]',
                    ));
                empty =
                  !ongoing &&
                  (!!el.querySelector(".phoenix-select__placeHolder--show") ||
                    !(
                      el.querySelector("input")?.value.trim() ||
                      el.textContent?.trim()
                    ));
              }
              return {
                associated,
                reasonCode: "control_rejected",
                reason: empty ? "未能确认必填项的值，请在网页中核对" : "",
              };
            });
          },
          { missing: missingTokens, tokens: fields.map((f) => f.token) },
        );
        if (checks.some((check) => !check.associated.length)) continue;
        const detailsByToken = new Map(
          fields.map((f, i) => [f.token, fieldDetails[i]]),
        );
        const gapById = new Map(gaps.map((gap) => [gap.id, gap]));
        let remaining = 0;
        for (const { associated, reason, reasonCode } of checks) {
          const controls = associated.map((token) =>
            detailsByToken.get(token)!,
          );
          if (reason) {
            const field = controls[0];
            const existing = gapById.get(field.id);
            if (existing) {
              if (
                existing.reasonCode !== "attachment_error" &&
                existing.reasonCode !== "attachment_required"
              )
                Object.assign(existing, { manual: true, reason, reasonCode });
            } else gaps.push({ ...field, manual: true, reason, reasonCode });
          }
          if (reason || controls.some((f) => gapById.has(f.id))) remaining++;
        }
        const requiredFields = { total: checks.length, remaining };
        await persistSnapshot();
        const draftReview = remaining ? undefined : submissionReview(s, task);
        return {
          state: remaining
            ? "needs_input"
            : draftReview?.differences
              ? "needs_review"
              : "ready_for_review",
          ...(draftReview?.differences && {
            reason: "官网草稿与当前档案存在差异，请核对",
          }),
          requiredFields,
          ...(draftReview && { review: draftReview }),
          ...recordStatus,
          gaps,
          ...(gaps.length && {
            sectionContexts: await gapSectionContexts(
              page,
              fields,
              fieldDetails,
              gaps,
            ),
          }),
        };
      }
    }
    await persistSnapshot();
    if (gaps.length || hasRecordGaps)
      return {
        state: "needs_input",
        ...recordStatus,
        gaps,
        sectionContexts: await gapSectionContexts(
          page,
          fields,
          fieldDetails,
          gaps,
        ),
      };
    const next = page.getByRole("button", {
      name: /^(下一步|预览|保存草稿|Next|Preview)$/i,
    });
    if ((await next.count()) !== 1)
      return {
        ...review("请核对当前页面或手动前进"),
        ...recordStatus,
        review: submissionReview(s, task),
      };
    const signature = await page.locator("body").innerText();
    await moveTo(page, next);
    await next.click();
    try {
      await page.waitForFunction(
        (old) => document.body.innerText !== old,
        signature,
        { timeout: 2500 },
      );
      archiveFieldSnapshot(s, task);
    } catch {
      return review("页面未确认前进");
    }
  }
  return review("达到页面操作上限");
}
