import type { Page } from "playwright";
import { readBeisenValue } from "./beisen.ts";
import { readBeisenFileNames } from "./beisen-upload.ts";
import type { scanDocument } from "./browser.ts";
import { readMokaFileNames } from "./moka-upload.ts";
import { readWidgetValue } from "./widgets.ts";

type Field = ReturnType<typeof scanDocument>[number];
type Reading = {
  status: "filled" | "empty" | "unreadable";
  value: string | string[] | null;
};

function readNativeFields(fields: Field[]): Reading[] {
  const byToken = new Map(
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-wangshen]"),
      (el) => [el.dataset.wangshen, el] as const,
    ),
  );
  const unreadable: Reading = { status: "unreadable", value: null };
  const empty: Reading = { status: "empty", value: null };
  const result = (value: string | string[]): Reading =>
    (Array.isArray(value) ? value.length : value.trim())
      ? { status: "filled", value }
      : empty;
  return fields.map((field) => {
    const control = byToken.get(field.token);
    if (!control || field.type === "password" || field.type === "manual")
      return unreadable;
    if (["switch", "check", "checkbox"].includes(field.type)) {
      const selector = 'input[type="checkbox"],[aria-checked]';
      const toggle = control.matches(selector)
        ? control
        : control.querySelector(selector);
      if (toggle instanceof HTMLInputElement && toggle.type === "checkbox")
        return toggle.indeterminate
          ? unreadable
          : result(toggle.checked ? "是" : "否");
      const checked = toggle?.getAttribute("aria-checked");
      if (checked === "true") return result("是");
      if (checked === "false") return result("否");
      return unreadable;
    }
    if (field.widget) return unreadable;
    if ("nativeRadios" in field && field.nativeRadios) {
      for (const radio of field.nativeRadios) {
        const member = byToken.get(radio.token);
        if (!(member instanceof HTMLInputElement)) return unreadable;
        if (member.checked)
          return radio.label ? result(radio.label) : unreadable;
      }
      return empty;
    }
    if (control instanceof HTMLSelectElement) {
      const selected = Array.from(control.selectedOptions)
        .filter(
          (option) =>
            option.value.trim() &&
            option.label.trim() &&
            !/^(?:[-—\s]*请选择(?:一项)?[-—\s]*|please select|select an option)$/i.test(
              option.label.trim(),
            ),
        )
        .map((option) => option.label);
      return result(control.multiple ? selected : (selected[0] ?? ""));
    }
    if (control instanceof HTMLInputElement) {
      if (control.type === "file") {
        if (field.beisenUpload || field.mokaUpload) return unreadable;
        return result(Array.from(control.files ?? [], (f) => f.name));
      }
    }
    if (
      control instanceof HTMLInputElement ||
      control instanceof HTMLTextAreaElement
    )
      return result(control.value);
    return unreadable;
  });
}

export async function readFieldValues(
  page: Page,
  fields: Field[],
): Promise<Reading[]> {
  const readings = await page.evaluate(readNativeFields, fields);

  await Promise.all(
    fields.map(async (field, index) => {
      if (field.beisenUpload) {
        const wrapper = page.locator('[data-fj-upload="' + field.token + '"]');
        const names = await readBeisenFileNames(wrapper).catch(() => null);
        if (names)
          readings[index] = names.length
            ? { status: "filled", value: names }
            : { status: "empty", value: null };
        return;
      }
      if (field.mokaUpload) {
        const root = page.locator('[data-wangshen="' + field.token + '"]');
        const names = await readMokaFileNames(root);
        if (names)
          readings[index] = names.length
            ? { status: "filled", value: names }
            : { status: "empty", value: null };
        return;
      }
      if (!field.widget || ["switch", "check", "checkbox"].includes(field.type))
        return;
      const root = page.locator('[data-wangshen="' + field.token + '"]');
      if (!(await root.count())) return;
      const read = field.beisen ? readBeisenValue : readWidgetValue;
      const observed = await read(root).catch(() => null);
      if (observed && !observed.reason) {
        readings[index] = observed.current
          ? { status: "filled", value: observed.current }
          : { status: "empty", value: null };
      }
    }),
  );
  return readings;
}
