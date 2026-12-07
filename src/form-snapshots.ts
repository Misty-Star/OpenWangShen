import type { Page } from "playwright";
import type { scanDocument as scan, readFields } from "./browser.ts";
import { mokaKey } from "./moka-navigation.ts";
import { officialAd } from "./submission-review.ts";
import { readFieldValues } from "./field-readback.ts";
import {
  finishFieldEdit,
  getFieldSnapshot,
  getPendingFieldEdits,
  saveFieldSnapshot,
  startFieldEdit,
  type SnapshotField,
} from "./page-fields.ts";
import {
  reconcileRecords,
  recordCandidates,
  repeatable,
} from "./repeatable-records.ts";
import { group, hash, type Store } from "./store.ts";

type Field = ReturnType<typeof scan>[number];
type Detail = Pick<SnapshotField, "id" | "label" | "fieldKey" | "entity">;

export function fieldId(
  url: string,
  f: Field,
  entity?: string,
  canonical = true,
) {
  return hash(
    JSON.stringify([
      (canonical && mokaKey(url)) || url,
      group(f.section || "个人信息"),
      entity ?? f.index,
      f.name,
      f.type,
      f.type === "checkbox" ||
      (f.type === "radio" && (!("radioGroup" in f) || !f.radioGroup[1]))
        ? f.option
        : "",
      ...("radioGroup" in f ? f.radioGroup : []),
      ...(f.manualOrder === undefined ? [] : [f.manualOrder]),
    ]),
  ).slice(0, 24);
}

export const privateField = (f: Field) =>
  f.type === "password" ||
  /密码|验证码|captcha|verification code|one.time.code|sms.?code|pass(?:word|code)|otp/i.test(
    f.name,
  );

function matchesEditedValue(
  field: SnapshotField,
  desired: string,
  observed: string,
) {
  if (observed === desired) return true;
  const decimal = /^[-+]?\d+(?:\.\d+)?$/;
  if (
    (field.type !== "number" &&
      !/薪资|薪酬|工资|年薪|月薪|salary/i.test(field.label)) ||
    !decimal.test(desired) ||
    !decimal.test(observed)
  )
    return false;
  const normalize = (value: string) => {
    const [whole, fraction = ""] = value.replace(/^[-+]/, "").split(".");
    const magnitude =
      whole.replace(/^0+(?=\d)/, "") + "." + fraction.replace(/0+$/, "");
    return value.startsWith("-") && magnitude !== "0."
      ? "-" + magnitude
      : magnitude;
  };
  return normalize(desired) === normalize(observed);
}

export function formSnapshots(
  page: Page,
  s: Store,
  task: string,
  context: {
    readFields: typeof readFields;
    fields: Field[];
    fieldDetails: Detail[];
    idFor: (field: Field) => string;
    rowKey: (field: Field) => string;
    unboundSections: Set<string>;
    ambiguousRows: Set<string>;
    repeatableSections: string[];
    moka: boolean;
    gaps: { id: string }[];
  },
) {
  const {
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
  } = context;
  const detailsByToken = new Map(
    fields.map((f, i) => [f.token, fieldDetails[i]]),
  );
  const detailsById = new Map(
    fieldDetails.map((detail) => [detail.id, detail]),
  );
  const observePage = async (verifyBindings = false) => {
    const current = (await readFields(page, true)).filter(
      (f) => !privateField(f),
    );
    const location = new URL(page.url());
    const url = location.origin + location.pathname;
    const readings = await readFieldValues(page, current);
    const liveRecords = new Map<string, Map<number, string>>();
    if (verifyBindings) {
      for (const section of repeatableSections) {
        const observed = current.flatMap((f, i) =>
          f.section === section ? [{ ...f, value: readings[i].value }] : [],
        );
        const beisen = observed.some((f) => f.phoenixForm);
        const difference = reconcileRecords(
          s,
          task,
          location.href,
          section,
          recordCandidates(s, section, beisen, moka),
          observed,
          moka,
          beisen,
          moka,
        );
        liveRecords.set(
          section,
          new Map(
            difference.rows.flatMap((row) =>
              row.recordId ? [[row.index, row.recordId]] : [],
            ),
          ),
        );
      }
    }
    const sections = new Map<string, Map<number, SnapshotField[]>>();
    const live = new Map<
      string,
      { field: SnapshotField; control: (typeof current)[number] }
    >();
    for (const [i, f] of current.entries()) {
      const liveSection = liveRecords.get(f.section);
      const liveRecord = liveSection?.get(f.index);
      const detail =
        !f.locked &&
        (liveSection
          ? liveRecord && detailsById.get(fieldId(location.href, f, liveRecord))
          : (detailsByToken.get(f.token) ?? detailsById.get(idFor(f))));
      const id =
        detail?.id ??
        (f.locked ? "locked-" : "read-only-") + fieldId(page.url(), f);
      const bound =
        detail &&
        !detail.id.startsWith("manual-") &&
        !unboundSections.has(f.section) &&
        !ambiguousRows.has(rowKey(f));
      const access = f.locked
        ? "locked"
        : f.type === "manual"
          ? "synthetic"
          : bound &&
              f.name.trim() &&
              !/^(请输入|请选择)$/.test(f.name.trim()) &&
              !f.widget &&
              [
                "text",
                "textarea",
                "number",
                "date",
                "month",
                "email",
                "tel",
                "url",
                "search",
              ].includes(f.type) &&
              readings[i].status !== "unreadable"
            ? "editable"
            : "read_only";
      const field: SnapshotField = {
        id,
        label: detail?.label || f.name || "未识别字段",
        type: f.type,
        required: f.required,
        access,
        ...readings[i],
        ...(gaps.some((gap) => gap.id === id) && { status: "gap" as const }),
        ...(detail?.fieldKey && { fieldKey: detail.fieldKey }),
        ...(detail?.entity && { entity: detail.entity }),
      };
      const duplicate = live.get(id);
      if (duplicate) {
        if (duplicate.field.access === "editable")
          duplicate.field.access = "read_only";
        if (field.access === "editable") field.access = "read_only";
        field.id = id + "-" + (i + 1);
      }
      live.set(field.id, { field, control: f });
      const name = f.section || "个人信息";
      let rows = sections.get(name);
      if (!rows) sections.set(name, (rows = new Map()));
      let row = rows.get(f.index);
      if (!row) rows.set(f.index, (row = []));
      row.push(field);
    }
    const active = await page
      .locator(
        '[aria-current="step"]:visible, [aria-current="page"]:visible, h1:visible, main h2:visible',
      )
      .allTextContents();
    const jobHeadings = (
      await page
        .locator("h1:visible,h2:visible,h3:visible,[role=heading]:visible")
        .allInnerTexts()
    )
      .map((text) =>
        /^(.{1,120}?)\s*[（(]\s*(J\d+)\s*[)）]$/i.exec(text.trim()),
      )
      .filter(Boolean);
    const step = hash(
      JSON.stringify([
        location.href,
        active,
        [
          ...new Set(
            current
              .filter((field) => !repeatable(field.section, moka))
              .map((field) =>
                JSON.stringify([group(field.section), field.name, field.type]),
              ),
          ),
        ].sort(),
      ]),
    );
    const jobAdId = officialAd(location);
    return {
      live,
      href: location.href,
      ...(jobHeadings.length === 1 && {
        jobHeading: {
          title: jobHeadings[0]![1].trim(),
          code: jobHeadings[0]![2],
        },
      }),
      ...(jobAdId && { jobAdId }),
      step,
      url,
      sections: Array.from(sections, ([section, rows]) => ({
        section,
        rows: Array.from(rows, ([index, fields]) => ({ index, fields })),
      })),
    };
  };
  const persistSnapshot = async () => {
    const { live, href: _href, ...observed } = await observePage(moka);
    if (live.size) saveFieldSnapshot(s, task, observed);
  };
  const applyEdits = async (
    pending: ReturnType<typeof getPendingFieldEdits>,
  ) => {
    if (!pending.length) return;
    const revision = getFieldSnapshot(s, task)?.revision;
    for (const edit of pending.splice(0)) {
      if (edit.revision !== revision) {
        finishFieldEdit(s, edit.job, {
          status: "rejected",
          reason: "stale_revision",
        });
        continue;
      }
      const observed = await observePage(true);
      const target = observed.live.get(edit.id);
      if (observed.step !== edit.step || target?.field.access !== "editable") {
        finishFieldEdit(s, edit.job, {
          status: "rejected",
          reason: "step_changed",
        });
        continue;
      }
      if (target.field.value !== edit.expectedOldValue) {
        if (
          edit.started &&
          typeof target.field.value === "string" &&
          matchesEditedValue(target.field, edit.newValue, target.field.value)
        ) {
          finishFieldEdit(s, edit.job, {
            status: "applied",
            value: target.field.value,
          });
          continue;
        }
        finishFieldEdit(s, edit.job, {
          status: "rejected",
          reason: "value_changed",
          value: target.field.value,
        });
        continue;
      }
      try {
        const control = page.locator(
          '[data-wangshen="' + target.control.token + '"]',
        );
        startFieldEdit(s, edit.job);
        const failure = await control.evaluate(
          (element, { expected, next, url }) => {
            if (
              location.href !== url ||
              !element.checkVisibility({ visibilityProperty: true }) ||
              element.closest('[aria-disabled="true"],[aria-hidden="true"]') ||
              !(
                element instanceof HTMLInputElement ||
                element instanceof HTMLTextAreaElement
              ) ||
              element.matches(":disabled") ||
              element.readOnly
            )
              return "step_changed";
            element.focus();
            if (
              !element.isConnected ||
              element.matches(":disabled") ||
              element.readOnly
            )
              return "step_changed";
            if ((element.value.trim() ? element.value : null) !== expected)
              return "value_changed";
            const trial = element.cloneNode(false) as typeof element;
            trial.value = next;
            if (
              !trial.value ||
              (element.maxLength >= 0 && next.length > element.maxLength)
            )
              return "control_rejected";
            const prototype =
              element instanceof HTMLInputElement
                ? HTMLInputElement.prototype
                : HTMLTextAreaElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
              element,
              trial.value,
            );
            element.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                composed: true,
                inputType: "insertReplacementText",
                data: trial.value,
              }),
            );
            if (element.isConnected) {
              element.dispatchEvent(new Event("change", { bubbles: true }));
              element.blur();
            }
            return null;
          },
          {
            expected: edit.expectedOldValue,
            next: edit.newValue,
            url: observed.href,
          },
          { timeout: 2000 },
        );
        if (failure) {
          finishFieldEdit(s, edit.job, {
            status: "rejected",
            reason: failure,
          });
          continue;
        }
        const live = await observePage();
        const value = live.live.get(edit.id)?.field.value;
        if (
          live.step !== observed.step ||
          typeof value !== "string" ||
          !matchesEditedValue(target.field, edit.newValue, value)
        )
          throw Error("控件未确认接受该值");
        finishFieldEdit(s, edit.job, { status: "applied", value });
      } catch {
        finishFieldEdit(s, edit.job, {
          status: "rejected",
          reason: "control_rejected",
        });
      }
    }
    await persistSnapshot();
  };
  return { persistSnapshot, applyEdits };
}
