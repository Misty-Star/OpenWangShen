import type { Locator, Page } from "playwright";

// Browser-side component roots and label signals from Zhiwukong's browserCollectFields.
export function annotateWidgets() {
  for (const el of document.querySelectorAll("[data-fj-label]"))
    el.removeAttribute("data-fj-label");
  for (const el of document.querySelectorAll("[data-fj-generic-kind]")) {
    el.removeAttribute("data-fj-generic-kind");
    if (!el.matches("[data-fj-platform-label],[data-fj-beisen]"))
      el.removeAttribute("data-fj-kind");
  }
  const selectors = [
    [
      "radio-group",
      '.el-radio-group,.ant-radio-group,.ivu-radio-group,[role="radiogroup"]',
    ],
    [
      "picker",
      '.el-select,.ant-select,.ivu-select,[class*="sd-Dropdown-container"],[role="combobox"]:not(select)',
    ],
    [
      "date",
      '.el-date-editor,.ant-picker,.ivu-date-picker,[class*="sd-picker-input"]',
    ],
    ["switch", '.el-switch,.ant-switch,.ivu-switch,[role="switch"]'],
    [
      "check",
      '.el-checkbox,.ant-checkbox-wrapper,.ivu-checkbox-wrapper,[role="checkbox"]',
    ],
    [
      "text",
      '.el-input,.el-input-number,.ant-input-affix-wrapper,.ant-input-number,.ivu-input-wrapper,.ivu-input-number,[class*="sd-Input-container"],[contenteditable="true"]',
    ],
  ];
  for (const [kind, selector] of selectors) {
    for (const root of document.querySelectorAll<HTMLElement>(selector)) {
      if (
        root.closest("[data-fj-kind]") ||
        root.querySelector("[data-fj-kind]")
      )
        continue;
      const control = root.matches("input,textarea")
        ? root
        : root.querySelector<HTMLElement>("input:not([type=hidden]),textarea");
      const target = kind === "text" && control ? control : root;
      const formItem = root.closest(
        ".el-form-item,.ant-form-item,.ivu-form-item",
      );
      const labels =
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement
          ? control.labels
          : undefined;
      const labelElement =
        labels?.[0] ??
        root.closest("label") ??
        formItem?.querySelector("label");
      const labelCopy = labelElement?.cloneNode(true) as Element | undefined;
      labelCopy
        ?.querySelectorAll(
          "input,textarea,select,button,[role=combobox],.ant-select,.ivu-select,.el-select",
        )
        .forEach((el) => el.remove());
      const labelledBy =
        root.getAttribute("aria-labelledby") ??
        control?.getAttribute("aria-labelledby");
      const label =
        root.getAttribute("aria-label") ||
        control?.getAttribute("aria-label") ||
        labelledBy
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent)
          .filter(Boolean)
          .join(" ") ||
        labelCopy?.textContent?.trim();
      target.setAttribute("data-fj-kind", kind);
      target.setAttribute("data-fj-generic-kind", "");
      if (label) target.setAttribute("data-fj-label", label);
    }
  }
  const fieldSelector =
    "input:not([type=hidden]),select,textarea,[data-fj-kind]";
  for (const field of document.querySelectorAll(fieldSelector)) {
    if (
      field.matches(
        "[data-fj-label],[data-fj-platform-label],[aria-label],[aria-labelledby]",
      ) ||
      field.parentElement?.closest("[data-fj-kind]") ||
      (field as HTMLInputElement).labels?.length
    )
      continue;
    let branch: Element | null = field;
    for (
      let depth = 0;
      branch?.parentElement && depth < 4;
      depth++, branch = branch.parentElement
    ) {
      const parent = branch.parentElement;
      if (
        parent.matches("form,main,body,fieldset,section,header,nav") ||
        [...parent.querySelectorAll(fieldSelector)].some(
          (other) => !field.contains(other),
        )
      )
        break;
      const siblings = [...parent.childNodes].filter((node) => node !== branch);
      const candidates = siblings
        .filter(
          (node) =>
            node.nodeType === Node.TEXT_NODE ||
            (node instanceof HTMLElement &&
              node.checkVisibility() &&
              node.matches("label,span,div,strong,p,b,em") &&
              !node.matches("[role=alert],[aria-live]") &&
              !node.querySelector("button,a,small,[role=alert]")),
        )
        .map((node) => node.textContent?.replace(/\s+/g, " ").trim())
        .filter(
          (label): label is string =>
            !!label &&
            label.length <= 60 &&
            !/^(?:[\s*＊:：]+|请输入|请选择|必填)$/.test(label),
        );
      if (candidates.length === 1) {
        field.setAttribute("data-fj-label", candidates[0]);
        break;
      }
      if (candidates.length > 1) break;
    }
  }
}

export type ControlReasonCode =
  | "date_precision"
  | "option_incompatible"
  | "control_rejected"
  | "control_unavailable"
  | "value_invalid";

type WidgetResult = {
  current: string;
  options: string[];
  reason?: string;
  reasonCode?: ControlReasonCode;
  manual?: boolean;
  optionsStatus?: "complete" | "partial" | "unavailable";
  multiple?: boolean;
  activation?: string;
};

// Runs in the target frame. No application state is inferred from a search input.
async function interact(
  root: HTMLElement,
  {
    value,
    valueType,
    readOnly,
    datePart,
    replaceSelection,
  }: {
    value?: string;
    valueType?: string;
    readOnly?: boolean;
    datePart?: "year" | "month";
    replaceSelection?: boolean;
  },
): Promise<WidgetResult> {
  const scannedKind = root.getAttribute("data-fj-kind");
  const input = root.matches("input,textarea")
    ? (root as HTMLInputElement)
    : root.querySelector<HTMLInputElement>(
        'input:not([type="hidden"]),textarea',
      );
  // A calendar may expose the same ARIA combobox as a searchable list.
  const dateInput =
    input?.type === "date" ||
    input?.type === "month" ||
    /yyyy[-/]mm/i.test(input?.placeholder || "") ||
    [root, input].some((el) => el?.matches('[aria-haspopup="grid"]'));
  const kind =
    scannedKind === "picker" && valueType === "date" && dateInput
      ? "date"
      : scannedKind;
  const clean = (s: string | null | undefined) =>
    (s ?? "").replace(/\s+/g, " ").trim();
  const comparable = (s: string) => {
    const label = clean(s.normalize("NFKC")).toLowerCase();
    if (datePart === "year") return label.replace(/^(\d{4})年$/, "$1");
    if (datePart === "month") return label.replace(/^0?(\d{1,2})月?$/, "$1");
    return label;
  };
  const usableLabel = (s: string) =>
    !!s && !/^(请选择(?:一项)?|please select|select an option)$/i.test(s);
  let optionsStatus: WidgetResult["optionsStatus"] = [
    "picker",
    "radio-group",
    "check",
    "checkbox",
    "switch",
  ].includes(kind ?? "")
    ? "unavailable"
    : undefined;
  const visible = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    !el.closest('[hidden],[aria-hidden="true"]');
  const wait = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  const until = async (predicate: () => boolean, ms = 900) => {
    const deadline = Date.now() + ms;
    while (!predicate() && Date.now() < deadline && root.isConnected)
      await wait(35);
    return predicate();
  };
  const click = (el: HTMLElement) => {
    el.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    el.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true }),
    );
    el.click();
  };
  const edit = (
    target: HTMLInputElement | HTMLTextAreaElement,
    text: string,
  ) => {
    const proto =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(target, text);
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const error = (
    reasonCode: ControlReasonCode,
    reason: string,
    options: string[] = [],
  ): WidgetResult => ({
    current: "",
    options,
    optionsStatus,
    reason,
    reasonCode,
  });
  if (
    !visible(root) ||
    ((!readOnly || !root.hasAttribute("data-fj-moka")) &&
      (root.matches(":disabled,[aria-disabled=true]") || input?.disabled))
  )
    return error("control_unavailable", "控件已隐藏或禁用");

  if (kind === "radio-group") {
    const selector =
      '[data-fj-option],.ant-radio-wrapper,.el-radio,.ivu-radio-wrapper,[role="radio"],label:has(input[type=radio]),input[type=radio]';
    const controls = [...root.querySelectorAll<HTMLElement>(selector)].filter(
      (el) => !el.parentElement?.closest(selector) && visible(el),
    );
    const label = (el: HTMLElement) =>
      clean(
        el.getAttribute("aria-label") ||
          el.textContent ||
          (el as HTMLInputElement).value,
      );
    const checked = (el: HTMLElement) =>
      el.matches(":checked,[aria-checked=true]") ||
      Boolean(el.querySelector(":checked,[aria-checked=true]"));
    const current = () => controls.filter(checked).map(label).join(", ");
    const enabled = controls.filter(
      (el) =>
        !el.closest(
          ':disabled,[aria-disabled=true],.is-disabled,[class*="-disabled"]',
        ) &&
        !el.querySelector("input:disabled,[aria-disabled=true]") &&
        usableLabel(label(el)),
    );
    const options = enabled.map(label);
    optionsStatus = "complete";
    if (current() || value === undefined)
      return { current: current(), options, optionsStatus };
    const matches = enabled.filter(
      (el) => comparable(label(el)) === comparable(value),
    );
    if (matches.length !== 1)
      return error("option_incompatible", "单选项缺失或不唯一", options);
    const target = matches[0];
    if (
      target.matches(":disabled,[aria-disabled=true]") ||
      target.querySelector(":disabled")
    )
      return error("option_incompatible", "候选项已禁用", options);
    click(target);
    return (await until(() => current() === label(target)))
      ? { current: current(), options }
      : error("control_rejected", "控件未确认接受该值", options);
  }
  if (["switch", "check", "checkbox"].includes(kind ?? "")) {
    const toggle = root.matches("[aria-checked],input[type=checkbox]")
      ? root
      : (root.querySelector<HTMLElement>(
          "input[type=checkbox],[aria-checked]",
        ) ?? root);
    const checked = () =>
      toggle instanceof HTMLInputElement
        ? toggle.checked
        : toggle.getAttribute("aria-checked") === "true";
    const options = ["是", "否"];
    optionsStatus = "complete";
    if (checked() || value === undefined)
      return { current: checked() ? "是" : "", options, optionsStatus };
    if (!/^(是|否|true|false|yes|no|0|1)$/i.test(value))
      return error("option_incompatible", "需要是或否", options);
    const desired = /^(是|true|yes|1)$/i.test(value);
    if (desired !== checked()) {
      if (
        root.hasAttribute("data-fj-moka") &&
        toggle instanceof HTMLInputElement
      )
        toggle.click();
      else click(root);
    }
    return (await until(() => desired === checked()))
      ? { current: desired ? "是" : "否", options }
      : error("control_rejected", "控件未确认接受该值", options);
  }
  if (kind === "text" || kind === "date") {
    const current = () =>
      clean(input?.value ?? (root.isContentEditable ? root.textContent : ""));
    if (current() || value === undefined)
      return { current: current(), options: [] };
    let formatted = value;
    if (kind === "date") {
      const parts = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value);
      if (
        /^\d{4}$/.test(value) &&
        (input?.type === "month" || input?.type === "date")
      )
        return error(
          "date_precision",
          input.type === "month"
            ? "网页要求年月，现有材料仅精确到年"
            : "网页要求具体日期，现有材料仅精确到年",
        );
      if (parts) {
        const year = Number(parts[1]),
          month = Number(parts[2]),
          day = Number(parts[3] ?? 1);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (
          date.getUTCFullYear() !== year ||
          date.getUTCMonth() !== month - 1 ||
          date.getUTCDate() !== day
        )
          return error("value_invalid", "日期无效");
        const format = [
          input?.placeholder,
          root.getAttribute("data-format"),
        ].join(" ");
        if (
          !parts[3] &&
          (input?.type === "date" || /yyyy[-/]mm[-/]dd/i.test(format))
        )
          return error(
            "date_precision",
            "网页要求具体日期，现有材料仅精确到月",
          );
        if (input?.type === "month" || /\bmonth\b|yyyy-mm(?!-dd)/i.test(format))
          formatted = value.slice(0, 7);
      }
      if (
        input?.readOnly ||
        !input ||
        (scannedKind === "picker" &&
          input.type !== "month" &&
          input.type !== "date")
      ) {
        const sd =
          root.matches('[class*="sd-picker-input"]') ||
          !!root.querySelector('[class*="sd-picker-input"]');
        const panelSelector =
          '[data-fj-popup],.el-picker-panel,.ant-picker-dropdown,.ant-picker-panel,.ivu-date-picker-transfer,.ivu-date-picker-cells,[class*="sd-basic-container"],[class*="sd-picker-panel"]';
        const initial = new Set(
          [...document.querySelectorAll(panelSelector)].filter(visible),
        );
        const ids = (
          input?.getAttribute("aria-controls") ||
          root.getAttribute("aria-controls") ||
          ""
        )
          .split(/\s+/)
          .filter(Boolean);
        const panels = () => {
          if (ids.length)
            return ids
              .map((id) => document.getElementById(id))
              .filter((el): el is HTMLElement => !!el && visible(el));
          const open = [...document.querySelectorAll(panelSelector)].filter(
            (el) => visible(el) && !initial.has(el),
          );
          return open.filter(
            (el) => !open.some((other) => el !== other && other.contains(el)),
          );
        };
        const trigger =
          root.querySelector<HTMLElement>("[data-fj-trigger]") ?? input ?? root;
        if (sd)
          trigger.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              pointerType: "mouse",
              isPrimary: true,
            }),
          );
        click(trigger);
        try {
          await until(() => panels().length > 0);
          const panel = panels();
          if (panel.length !== 1)
            return error("control_unavailable", "无法定位当前日历");
          if (sd && parts) {
            const year = Number(parts[1]),
              month = Number(parts[2]);
            const header = panel[0].querySelector<HTMLElement>(
              '[class*="sd-basic-selector-year"]',
            );
            if (!header)
              return error("control_unavailable", "无法定位年份选择器");
            click(header);
            const items = () =>
              [
                ...panel[0].querySelectorAll<HTMLElement>(
                  '[class*="sd-basic-year-container"] [class*="sd-basic-year-item"]',
                ),
              ].filter(visible);
            let yearChosen = false;
            for (let attempt = 0; attempt < 24; attempt++) {
              const years = items();
              const match = years.find(
                (el) => Number(el.textContent?.match(/\d{4}/)?.[0]) === year,
              );
              if (match) {
                click(match);
                yearChosen = true;
                break;
              }
              const numbers = years
                .map((el) => Number(el.textContent?.match(/\d{4}/)?.[0]))
                .filter(Number.isFinite);
              if (!numbers.length) break;
              const direction =
                year < Math.min(...numbers)
                  ? "Left"
                  : year > Math.max(...numbers)
                    ? "Right"
                    : "";
              const arrow =
                direction &&
                panel[0].querySelector<HTMLElement>(
                  '[class*="sd-Icon-icondouble' + direction + '"]',
                );
              if (!arrow) break;
              click(arrow);
              if (
                !(await until(
                  () => items()[0]?.textContent !== years[0]?.textContent,
                  200,
                ))
              )
                break;
            }
            if (!yearChosen || !(await until(() => items().length === 12)))
              return error("control_unavailable", "无法定位日历中的目标年月");
            click(items()[month - 1]);
            formatted = value.slice(0, 7);
            return (await until(() => current() === formatted))
              ? { current: current(), options: [] }
              : error("control_rejected", "控件未确认接受该年月");
          }
          const cells = [
            ...panel[0].querySelectorAll<HTMLElement>(
              "[title],[aria-label],[data-date]",
            ),
          ].filter(
            (el) =>
              visible(el) &&
              !el.closest(
                "[aria-disabled=true],:disabled,.is-disabled,.ant-picker-cell-disabled",
              ),
          );
          const labelsOf = (el: HTMLElement) => [
            el.title,
            el.getAttribute("aria-label"),
            el.dataset.date,
          ];
          const matches = cells.filter((el) =>
            labelsOf(el).includes(formatted),
          );
          if (
            !matches.length &&
            parts &&
            !parts[3] &&
            cells.some((el) =>
              labelsOf(el).some(
                (label) => label && /^\d{4}-\d{2}-\d{2}$/.test(label),
              ),
            )
          )
            return error(
              "date_precision",
              "网页要求具体日期，现有材料仅精确到月",
            );
          if (matches.length !== 1)
            return error("option_incompatible", "当前日历中没有唯一的对应日期");
          click(matches[0]);
          return (await until(() => current() === formatted))
            ? { current: current(), options: [] }
            : error("control_rejected", "控件未确认接受该日期");
        } finally {
          trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              code: "Escape",
              bubbles: true,
            }),
          );
          trigger.blur();
        }
      }
    }
    if (input && !input.readOnly) {
      input.focus();
      edit(input, formatted);
      if (kind === "date")
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            bubbles: true,
          }),
        );
      input.blur();
    } else if (root.isContentEditable) {
      root.textContent = value;
      root.dispatchEvent(new Event("input", { bubbles: true }));
      root.blur();
    } else
      return error("control_unavailable", "日期控件需要选择日历中的有效日期");
    await wait(45);
    return current() === formatted
      ? { current: current(), options: [] }
      : error("control_rejected", "控件未确认接受该值");
  }
  if (kind !== "picker") return error("control_unavailable", "暂不支持此控件");

  const popupSelector = [
    root.dataset.fjPopupSelector,
    '[data-fj-popup],[role=listbox],.el-select-dropdown,.ant-select-dropdown,.ivu-select-dropdown,[class*="sd-Dropdown-menu"],[class*="sd-Dropdown-list"],[class*="sd-Dropdown-panel"],[class*="sd-Dropdown-content"],[class*="sd-Menu-container"]',
  ]
    .filter(Boolean)
    .join(",");
  const optionSelector = [
    root.dataset.fjOptionSelector,
    '[data-fj-option],[role=option],.el-select-dropdown__item,.ant-select-item-option,.ivu-select-item,.ivu-select-dropdown li,[class*="sd-Dropdown-item"],[class*="sd-Option"]',
  ]
    .filter(Boolean)
    .join(",");
  const selectedSelector = [
    root.dataset.fjSelectedSelector,
    '[data-fj-selected],.el-select__selected-item:not(.el-select__input-wrapper):not(.is-transparent),.ant-select-selection-item,.ivu-select-selected-value,[class*="sd-Select-singleValue"],[class*="sd-Dropdown-selectedValue"]',
  ]
    .filter(Boolean)
    .join(",");
  const text = (el: Element) =>
    clean(
      el.getAttribute("aria-label") ||
        el.textContent ||
        el.getAttribute("title"),
    );
  const explicitIds = () =>
    [root, ...root.querySelectorAll("[aria-controls],[aria-owns]")].flatMap(
      (el) =>
        [
          el.getAttribute("aria-controls"),
          el.getAttribute("aria-owns"),
        ].flatMap((ids) => ids?.split(/\s+/).filter(Boolean) ?? []),
    );
  const linked = () =>
    explicitIds()
      .map((id) => document.getElementById(id))
      .filter((x): x is HTMLElement => !!x);
  const selected = () => {
    const display = [...root.querySelectorAll(selectedSelector)]
      .filter(visible)
      .map(text)
      .filter(
        (s) =>
          s &&
          !/^(请选择|please select|select an option)$/i.test(s) &&
          s !== input?.placeholder,
      )
      .join(", ");
    if (display) return display;
    const marked = linked().flatMap((el) => [
      ...el.querySelectorAll("[role=option][aria-selected=true]"),
    ]);
    if (marked.length === 1) return text(marked[0]);
    return input?.readOnly ? clean(input.value) : "";
  };
  const moka = root.hasAttribute("data-fj-moka");
  const explicitlyMultiple = () =>
    moka &&
    [
      root,
      ...root.querySelectorAll('[aria-multiselectable="true"]'),
      ...linked(),
    ].some(
      (element) => element.getAttribute("aria-multiselectable") === "true",
    );
  const current = selected();
  if (readOnly || (current && (!moka || value === undefined)))
    return { current, options: [] };
  const originalQuery = input?.value ?? "";
  const initialPopups = new Set(
    [...document.querySelectorAll(popupSelector)].filter(visible),
  );
  const initialOptions = new Set(
    [...document.querySelectorAll(optionSelector)].filter(visible),
  );
  const options = (): HTMLElement[] => {
    const owned = linked();
    let scope: Element[] = [
      root,
      ...owned.map(
        (el) =>
          el.closest(
            ".ant-select-dropdown,.el-select-dropdown,.ivu-select-dropdown",
          ) ?? el,
      ),
    ];
    if (!explicitIds().length) {
      const fresh = [...document.querySelectorAll(popupSelector)].filter(
        (el) => visible(el) && !initialPopups.has(el),
      );
      const outer = fresh.filter(
        (el) => !fresh.some((other) => el !== other && other.contains(el)),
      );
      if (outer.length === 1) scope.push(outer[0]);
      else if (outer.length > 1) return [];
    }
    let elements = scope.flatMap((el) => [
      ...el.querySelectorAll<HTMLElement>(optionSelector),
    ]);
    if (!elements.length && !explicitIds().length) {
      const fresh = [
        ...document.querySelectorAll<HTMLElement>(optionSelector),
      ].filter(
        (el) =>
          visible(el) && !initialOptions.has(el) && !el.closest(popupSelector),
      );
      if (new Set(fresh.map((el) => el.parentElement)).size === 1)
        elements = fresh;
    }
    const distinct = [...new Set(elements)].filter(
      (el) =>
        visible(el) &&
        usableLabel(text(el)) &&
        !el.closest(
          '[aria-disabled="true"],[disabled],.is-disabled,.ant-select-item-option-disabled,.ivu-select-item-disabled',
        ),
    );
    return distinct.filter(
      (el) => !distinct.some((other) => el !== other && other.contains(el)),
    );
  };
  const selectedLabels = () =>
    selected()
      .split(/[,，、;；]\s*/)
      .filter(Boolean)
      .map(comparable);
  const optionCheckboxes = (option: Element) =>
    option.matches('[role="checkbox"],input[type="checkbox"]') ||
    !!option.querySelector(
      '[role="checkbox"],input[type="checkbox"],[class*="sd-Select-checkbox-"]',
    );
  const optionChecked = (option: HTMLElement) =>
    option.matches('[aria-selected="true"],[aria-checked="true"],:checked') ||
    !!option.querySelector(
      '[aria-checked="true"],input[type="checkbox"]:checked',
    );
  const trigger =
    root.querySelector<HTMLElement>(
      "[data-fj-trigger],.ivu-select-selection,.ant-select-selector,.el-select__wrapper",
    ) ??
    (input && visible(input) ? input : null) ??
    (root.hasAttribute("data-fj-moka") ? root.querySelector("button") : null) ??
    root;
  let clicked: HTMLElement | undefined;
  let activation: string | undefined;
  const isOpen = () =>
    root.matches('[aria-expanded="true"]') ||
    !!root.querySelector('[aria-expanded="true"]') ||
    options().length > 0;
  let opened = false;
  try {
    if (!isOpen()) {
      click(trigger);
      opened = true;
    }
    await until(() => options().length > 0, value === undefined ? 650 : 180);
    const initial = options();
    const virtualOrSearch =
      (!!input && !input.readOnly) ||
      initial.some(
        (el) =>
          !!el.closest(
            '[class*="virtual"],[role=tree],[role=treeitem],[data-virtualized]',
          ) || Number(el.getAttribute("aria-setsize")) > initial.length,
      );
    optionsStatus = virtualOrSearch
      ? "partial"
      : initial.length
        ? "complete"
        : "unavailable";
    const multiple =
      explicitlyMultiple() ||
      (moka && initial.length > 0 && initial.every(optionCheckboxes));
    if (value === undefined)
      return {
        current: selected(),
        options: initial.map(text),
        optionsStatus,
        multiple,
      };
    if (multiple) {
      const wanted = value
        .split(/[,，、;；]\s*/)
        .map(comparable)
        .filter(Boolean);
      const choices = initial.map(text);
      const existing = selectedLabels();
      const matches = (label: string) =>
        options().filter((option) => comparable(text(option)) === label);
      if (
        !wanted.length ||
        new Set(wanted).size !== wanted.length ||
        wanted.some(
          (label) => !existing.includes(label) && matches(label).length !== 1,
        )
      )
        return error("option_incompatible", "多选候选缺失或不唯一", choices);
      const confirmed = [...existing];
      for (const label of wanted) {
        const exact = matches(label);
        if (
          confirmed.includes(label) ||
          (exact.length === 1 && optionChecked(exact[0]))
        )
          continue;
        if (exact.length !== 1)
          return error("control_rejected", "多选候选已变化，请复查", choices);
        clicked = exact[0];
        click(clicked);
        if (
          !(await until(
            () =>
              selectedLabels().includes(label) ||
              (matches(label).length === 1 && optionChecked(matches(label)[0])),
          ))
        )
          return error("control_rejected", "控件未确认接受多选项", choices);
        confirmed.push(label);
      }
      const final = selectedLabels();
      if ([...existing, ...wanted].some((label) => !final.includes(label)))
        return error(
          "control_rejected",
          "控件未回读全部原有和新增多选值",
          choices,
        );
      return { current: selected(), options: choices, optionsStatus };
    }
    if (current && !replaceSelection) return { current, options: [] };
    const exact = () =>
      options().filter((el) => comparable(text(el)) === comparable(value));
    if (!exact().length && input && !input.readOnly) {
      optionsStatus = "partial";
      edit(input, value);
    }
    await until(() => exact().length > 0);
    const choices = options().map(text);
    if (!choices.length && optionsStatus !== "partial")
      optionsStatus = "unavailable";
    const matches = exact();
    if (matches.length !== 1)
      return error(
        optionsStatus === "unavailable"
          ? "control_unavailable"
          : "option_incompatible",
        matches.length ? "候选项不唯一" : "没有匹配的候选项",
        choices,
      );
    clicked = matches[0];
    const label = text(clicked);
    if (moka && root.querySelector('span[class*="sd-Input-display-value-"]')) {
      activation = crypto.randomUUID?.() || Math.random().toString(36).slice(2);
      clicked.dataset.fjPickerActivation = activation;
      return { current: label, options: choices, optionsStatus, activation };
    }
    click(clicked);
    const confirmed = () =>
      comparable(selected()) === comparable(label) ||
      clicked?.getAttribute("aria-selected") === "true";
    if (!(await until(confirmed)))
      return error("control_rejected", "控件未确认接受该值", choices);
    return { current: label, options: choices };
  } finally {
    if (
      !activation &&
      input &&
      !input.readOnly &&
      !selected() &&
      input.value !== originalQuery &&
      !clicked?.matches('[aria-selected="true"]')
    )
      edit(input, originalQuery);
    if (!activation && opened && isOpen()) {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
        }),
      );
      trigger.blur();
      if (isOpen())
        document.body.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true }),
        );
    }
  }
}

export async function operateWidget(
  page: Page,
  root: Locator,
  value?: string,
  valueType?: string,
): Promise<WidgetResult> {
  const date = await root.getAttribute("data-fj-moka-date", { timeout: 1000 });
  if (date !== null) return operateMokaDate(root, date, value, page);
  return activatePicker(page, root, { value, valueType });
}

async function activatePicker(
  page: Page,
  root: Locator,
  options: Parameters<typeof interact>[1],
): Promise<WidgetResult> {
  const result = await root.evaluate(interact, options);
  if (!result.activation) return result;
  const { activation, ...expected } = result;
  const choice = page.locator(
    '[data-fj-picker-activation="' + activation + '"]',
  );
  try {
    await choice.click({ timeout: 1700 });
    const observed = await root.evaluate(interact, { readOnly: true });
    if (observed.current === expected.current) return expected;
  } catch {
    // Treat disappearing or replaced candidates as an unconfirmed write.
  } finally {
    await choice
      .evaluate(
        (node) => node.removeAttribute("data-fj-picker-activation"),
        undefined,
        { timeout: 200 },
      )
      .catch(() => {});
    const input = root.locator("input").first();
    if (await input.count())
      await input.press("Escape", { timeout: 350 }).catch(() => {});
  }
  return {
    ...expected,
    current: "",
    reasonCode: "control_rejected",
    reason: "控件未确认接受该值",
  };
}

export async function readWidgetValue(root: Locator) {
  const date = await root.getAttribute("data-fj-moka-date", { timeout: 1000 });
  if (date !== null) return operateMokaDate(root, date);
  return root.evaluate(interact, { readOnly: true });
}

async function operateMokaDate(
  root: Locator,
  pair: string,
  value?: string,
  page?: Page,
): Promise<WidgetResult> {
  const field = root.locator(
    'xpath=ancestor::*[contains(@class,"apply-field-")][1]',
  );
  const month = field.locator('[data-fj-moka-date-part="' + pair + '"]');
  const ongoing = field.locator("input[data-fj-moka-date-ongoing]");
  const result = (current = "") => ({ current, options: [] });
  const problem = (
    reasonCode: ControlReasonCode,
    reason: string,
    current = "",
  ) => ({ ...result(current), reasonCode, reason });
  if (pair === "1" && (await ongoing.count()) === 1) {
    if (await ongoing.isChecked()) return result("至今");
    if (value === "至今") {
      try {
        await ongoing.evaluate(
          (input: HTMLInputElement) => input.click(),
          undefined,
          { timeout: 1500 },
        );
        if (await ongoing.isChecked()) return result("至今");
      } catch {
        // The exact form control must confirm the selection.
      }
      return problem("control_rejected", "至今选项未确认接受该值");
    }
  }
  if ((await month.count()) !== 1)
    return problem("control_unavailable", "日期控件不完整");
  const observe = () =>
    Promise.all([
      root.evaluate(interact, { readOnly: true }),
      month.evaluate(interact, { readOnly: true }),
    ]);
  const [yearReading, monthReading] = await observe();
  const yearLabel = yearReading.current.replace(/年$/, "");
  const monthLabel = monthReading.current.replace(/月$/, "").padStart(2, "0");
  if (yearLabel === "至今") return result("至今");
  if (/^\d{4}$/.test(yearLabel) && /^(0[1-9]|1[0-2])$/.test(monthLabel))
    return result(yearLabel + "-" + monthLabel);
  if (value === undefined || !page) {
    if (yearReading.current || monthReading.current)
      return problem("control_rejected", "日期只填写了部分信息");
    return result();
  }
  const wanted = /^(\d{4})-(0[1-9]|1[0-2])(?:-\d{2})?$/.exec(value);
  if (value !== "至今" && !wanted)
    return problem("date_precision", "网页要求年月");
  const yearValue = wanted?.[1] ?? value;
  if (
    (yearLabel && yearLabel !== yearValue) ||
    (monthReading.current && monthLabel !== wanted?.[2])
  )
    return problem("control_rejected", "日期控件已有不同值，请核对");
  if (!yearLabel) {
    const selected = await activatePicker(page, root, {
      value: yearValue,
      datePart: "year",
    });
    if (selected.reason)
      return problem(
        selected.reasonCode ?? "control_rejected",
        selected.reason,
      );
  }
  if (wanted && !monthReading.current) {
    const selected = await activatePicker(page, month, {
      value: wanted[2],
      datePart: "month",
      replaceSelection: !monthReading.current,
    });
    if (selected.reason)
      return problem(
        selected.reasonCode ?? "control_rejected",
        selected.reason,
      );
  }
  const confirmed = await operateMokaDate(root, pair);
  const expected = wanted ? wanted[1] + "-" + wanted[2] : yearValue;
  return confirmed.current === expected
    ? confirmed
    : problem("control_rejected", "日期控件未确认接受该值");
}
