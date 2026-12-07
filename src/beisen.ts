import { randomUUID } from "node:crypto";
import type { Locator, Page } from "playwright";
import { operateArea } from "./beisen-area.ts";
import type { ControlReasonCode } from "./widgets.ts";

// Phoenix selectors follow the Beisen 0.0.20 workflow distributed with 职悟空.
export function annotateBeisen() {
  let dateIndex = 0;
  for (const marked of document.querySelectorAll("[data-fj-date-until-now]"))
    marked.removeAttribute("data-fj-date-until-now");
  for (const root of document.querySelectorAll(
    ".form-item .phoenix-select,.phoenix-radio-group",
  )) {
    const item = root.closest(".form-item");
    const name =
      item?.querySelector(".form-item__text")?.textContent?.trim() ?? "";
    const calendar = item?.querySelector(
      '.phoenix-calendar-input,[data-picker="month"],[data-picker="date"],svg [id*="calendar" i],svg use[href*="calendar" i]',
    );
    const kind = root.classList.contains("phoenix-radio-group")
      ? "radio-group"
      : calendar ||
          /日期|年月|^((工作)?(开始|结束)|入学|毕业|出生|获奖)时间$/.test(name)
        ? "date"
        : "picker";
    root.setAttribute("data-fj-kind", kind);
    root.setAttribute("data-fj-beisen", "");
    root.removeAttribute("data-fj-date-id");
    if (item && kind !== "radio-group") {
      const record = item.closest(".ux-standard-form");
      const endings = record
        ? [...record.querySelectorAll(".form-item__text")].filter((label) =>
            /结束|截止|离职/.test(label.textContent ?? ""),
          )
        : [];
      // A tenant may put the checkbox outside its form-item or column.
      const adjacent = item.nextElementSibling;
      const scopes = [
        item,
        adjacent?.matches(".phoenix-checkbox") ? adjacent : null,
        item.closest(".fields-col")?.querySelectorAll(".form-item").length === 1
          ? item.closest(".fields-col")
          : null,
        endings.length === 1 && endings[0].closest(".form-item") === item
          ? record
          : null,
      ];
      for (const scope of scopes) {
        if (!scope) continue;
        const boxes = (
          scope.matches(".phoenix-checkbox")
            ? [scope]
            : [...scope.querySelectorAll(".phoenix-checkbox")]
        ).filter(
          (box) =>
            box.textContent?.trim() === "至今" &&
            box.checkVisibility() &&
            (!box.closest(".form-item") || box.closest(".form-item") === item),
        );
        if (boxes.length !== 1) continue;
        const id = String(++dateIndex);
        boxes[0].setAttribute("data-fj-date-until-now", id);
        root.setAttribute("data-fj-date-id", id);
        break;
      }
    }
  }
}

interface Operation {
  current: string;
  options: string[];
  optionsStatus?: "complete" | "partial" | "unavailable";
  manual?: boolean;
  reason?: string;
  reasonCode?: ControlReasonCode;
  areaPopup?: string;
}

// This callback runs in the page; all DOM helpers must stay inside it.
async function usePhoenix(
  root: HTMLElement,
  {
    requested,
    valueType,
    fieldKey,
    readOnly,
    areaToken,
  }: {
    requested?: string;
    valueType?: string;
    fieldKey?: string;
    readOnly?: boolean;
    areaToken?: string;
  },
): Promise<Operation> {
  const visible = (el: Element) =>
    el.isConnected &&
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    el.getClientRects().length > 0;
  const elements = (scope: Element | Document, selector: string) =>
    [...scope.querySelectorAll<HTMLElement>(selector)].filter(visible);
  const text = (el: Element | null) =>
    el?.textContent?.replace(/\s+/g, " ").trim() || "";
  function click(el: Element) {
    el.scrollIntoView({ block: "nearest" });
    el.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerType: "mouse",
        buttons: 1,
      }),
    );
    el.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        buttons: 1,
      }),
    );
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    el.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        pointerType: "mouse",
      }),
    );
    el.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true }),
    );
    if (el instanceof HTMLElement) el.click();
    else
      el.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
  }
  const normalize = (v: string) =>
    v.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
  const wait = async <T>(
    read: () => T,
    timeout = 1000,
  ): Promise<T | undefined> => {
    const end = performance.now() + timeout;
    do {
      const result = read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 35));
    } while (performance.now() < end);
  };
  const input = root.querySelector<HTMLInputElement>(".phoenix-select__input");
  const scannedKind = root.getAttribute("data-fj-kind");
  const kind =
    scannedKind === "picker" && valueType === "date" ? "date" : scannedKind;
  const nowId =
    kind === "date" && (!fieldKey || fieldKey === "end_date")
      ? root.dataset.fjDateId
      : undefined;
  const untilNow = nowId
    ? document.querySelector<HTMLElement>(
        `[data-fj-date-until-now="${CSS.escape(nowId)}"]`,
      )
    : null;
  const isPresent = () =>
    Boolean(
      untilNow &&
      (untilNow.matches('[aria-checked="true"],.phoenix-checkbox--checked') ||
        untilNow.querySelector(
          'input:checked,[aria-checked="true"],[class*="realInput--checked"]',
        )),
    );
  const radioSelector = ".phoenix-radio-group__radioItem";
  const selectedRadio =
    'input:checked,[aria-checked="true"],.phoenix-radio--checked,.phoenix-radio--selected,.phoenix-radio__circle--checked,.phoenix-radio__dot--checked';
  const readValue = () => {
    if (isPresent()) return "至今";
    if (root.matches(".phoenix-radio-group"))
      return text(
        elements(root, radioSelector).find(
          (el) => el.matches(selectedRadio) || el.querySelector(selectedRadio),
        ) ?? null,
      );
    const tags = elements(root, ".phoenix-select__tag")
      .map(text)
      .filter(Boolean);
    if (tags.length) return tags.join("；");
    const placeholder = root.querySelector(".phoenix-select__placeHolder");
    if (placeholder?.classList.contains("phoenix-select__placeHolder--show"))
      return "";
    const value = [
      ...root.querySelectorAll(
        '.phoenix-select__single-value,.phoenix-select__value,.phoenix-select__selection,[class*="selectedValue"],[class*="selectedItem"],[class*="multiValue"],.phoenix-select__calcEle',
      ),
    ]
      .map(text)
      .find((s) => s && !/^请选择/.test(s));
    return (
      value ||
      (placeholder && !root.contains(document.activeElement)
        ? input?.value.trim()
        : "") ||
      ""
    );
  };
  const current = readValue();
  if (current || readOnly) return { current, options: [] };
  const target = requested?.trim();
  const fieldName =
    fieldKey ||
    text(root.closest(".form-item")?.querySelector(".form-item__text") ?? null);
  const canonical = (s: string) => {
    const key = normalize(s);
    if (fieldName === "已获得offer数") {
      if (/^(?:还没有offer|0(?:个|份)?(?:offer)?)$/.test(key)) return "0";
      if (/^5个以上offer$/.test(key)) return "5+";
      const count = /^(\d+)(?:个|份)?(?:offer)?$/.exec(key);
      if (count) return String(Number(count[1]));
    }
    if (fieldName === "学习形式") {
      const mode =
        /^(?:全国普通高等院校(非?全日制)|(非?全日制)(?:统招(?:统分|学历|教育)?|统分统招|普通高等教育))$/.exec(
          key,
        );
      if (mode) return mode[1] || mode[2];
    }
    if (/^(?:大学英语|英语|外语)(?:等级|水平)$/.test(fieldName)) {
      const certificate = (part: string) => {
        if (/^(?:cet-?4|(?:大学)?英语(?:四|4)级|四级)$/.test(part))
          return "cet4";
        if (/^(?:cet-?6|(?:大学)?英语(?:六|6)级|六级)$/.test(part))
          return "cet6";
        if (/^(?:tem-?4|(?:英语专业|专业英语|专)(?:四|4)级?)$/.test(part))
          return "tem4";
        if (/^(?:tem-?8|(?:英语专业|专业英语|专)(?:八|8)级?)$/.test(part))
          return "tem8";
      };
      const parts = /^([^()]+)(?:\(([^()]+)\))?$/.exec(key);
      if (parts) {
        const code = certificate(parts[1]);
        if (code && (!parts[2] || certificate(parts[2]) === code)) return code;
      }
    }
    if (fieldName !== "degree" && !/^(最高)?学历$/.test(fieldName)) return key;
    return (
      (
        {
          硕士研究生: "硕士",
          博士研究生: "博士",
          大学本科: "本科",
          大学专科: "大专",
          专科: "大专",
        } as Record<string, string>
      )[key] ?? key
    );
  };
  const candidates = (nodes: HTMLElement[]) => {
    const exact = nodes.filter(
      (n) => normalize(text(n)) === normalize(target ?? ""),
    );
    if (exact.length) return exact;
    const wanted = canonical(target ?? "");
    const equal = nodes.filter((n) => canonical(text(n)) === wanted);
    if (
      fieldName === "已获得offer数" &&
      !equal.length &&
      /^\d+$/.test(wanted) &&
      Number(wanted) >= 5
    )
      return nodes.filter((n) => canonical(text(n)) === "5+");
    if (
      !equal.length &&
      target &&
      target.includes("/") &&
      /(?:城市|地点|居住地|所在地|籍贯|生源地|站点)/.test(fieldName)
    ) {
      const leaf = target
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean)
        .pop();
      if (leaf) {
        const leafNorm = normalize(leaf);
        const byLeaf = nodes.filter((n) => {
          const itemNorm = normalize(text(n));
          return (
            itemNorm === leafNorm ||
            itemNorm.replace(/市$/, "") === leafNorm.replace(/市$/, "")
          );
        });
        if (byLeaf.length === 1) return byLeaf;
      }
    }
    return equal;
  };
  let optionsStatus: Operation["optionsStatus"] =
    kind === "date" ? undefined : "unavailable";
  const usable = (el: HTMLElement) =>
    !el.closest(
      ':disabled,[aria-disabled=true],[class*="--disabled"],[hidden],[aria-hidden=true]',
    ) &&
    !el.querySelector('input:disabled,[role="radio"][aria-disabled=true]') &&
    !!text(el) &&
    !/^(?:请选择(?:一项)?|please select|select an option)$/i.test(text(el));
  const failure = (
    reasonCode: ControlReasonCode,
    options: string[],
    reason: string,
  ) => ({
    current: "",
    options,
    optionsStatus,
    reason,
    reasonCode,
  });
  const verify = async (expected: string, options: string[]) => {
    const isMulti = root.classList.contains("phoenix-select--multi");
    const committed = await wait(() => {
      const v = readValue();
      if (!v) return false;
      if (normalize(v) === normalize(expected)) return v;
      if (
        isMulti &&
        v.split("；").some((part) => normalize(part) === normalize(expected))
      )
        return v;
      return false;
    });
    return committed
      ? { current: committed, options, optionsStatus }
      : failure("control_rejected", options, "控件未确认接受该值");
  };
  if (kind === "radio-group") {
    const items = elements(root, radioSelector).filter(usable);
    optionsStatus = "complete";
    const options = items.map(text);
    if (!target) return { current, options, optionsStatus };
    const match = candidates(items);
    if (match.length !== 1)
      return failure("option_incompatible", options, "单选候选不存在或不唯一");
    click(
      match[0].querySelector<HTMLElement>(
        ".phoenix-radio__wrapper,.phoenix-radio",
      ) ?? match[0],
    );
    return verify(text(match[0]), options);
  }
  if (kind === "date" && target && /^(至今|目前|现在|当前)$/.test(target)) {
    if (!untilNow)
      return failure(
        "option_incompatible",
        [],
        "此结束日期没有可选择的「至今」，请核对日期",
      );
    click(untilNow);
    return verify("至今", ["至今"]);
  }
  if (!target && kind === "date")
    return { current, options: untilNow ? ["至今"] : [] };

  const listSelector =
    ".phoenix-selectList,.phoenix-calendar,.area-selector-container,.list-data-container-nobreadcrump,.phoenix-lookup-list,.phoenix-lookup-advanced__mainContainer";
  const previous = new Set(elements(document, listSelector));
  const ownedLists = (lists: HTMLElement[]) => {
    const ownedIds = [root, input].flatMap((el) =>
      [
        el?.getAttribute("aria-controls"),
        el?.getAttribute("aria-owns"),
      ].flatMap((ids) => (ids || "").split(/\s+/).filter(Boolean)),
    );
    return lists.filter((el) =>
      ownedIds.some((id) => {
        const owner = document.getElementById(id);
        return owner && (owner.contains(el) || el.contains(owner));
      }),
    );
  };
  const singlePopup = (opened: HTMLElement[]) => {
    const top = opened.filter(
      (el) => !opened.some((parent) => parent !== el && parent.contains(el)),
    );
    return top.length === 1 ? top[0] : undefined;
  };
  const resolvePopup = () => {
    const visibleLists = elements(document, listSelector);
    const linked = ownedLists(visibleLists);
    return singlePopup(
      linked.length ? linked : visibleLists.filter((el) => !previous.has(el)),
    );
  };
  let popup = singlePopup(ownedLists([...previous]));
  if (!popup) {
    click(root);
    popup = await wait(resolvePopup, 1100);
  }
  if (!popup) {
    // An unrecognized overlay still belongs to this control; dismiss with an outside click.
    click(document.body);
    return {
      ...failure("control_unavailable", [], "未识别此控件的弹层"),
      manual: true,
    };
  }
  const area = popup.matches(".area-selector-container")
    ? popup
    : elements(popup, ".area-selector-container")[0];
  if (area && areaToken) {
    area.setAttribute("data-fj-area-popup", areaToken);
    return { current: "", options: [], areaPopup: areaToken };
  }
  const scope =
    popup.closest<HTMLElement>(
      '.constant-main-selector-container,.phoenix-lookup,[role="dialog"]',
    ) ?? popup;
  const button = (name: string) =>
    elements(
      scope,
      'button,[role="button"],.phoenix-button__wraper,.phoenix-button',
    ).find(
      (el) =>
        text(el) === name &&
        !el.closest(
          ':disabled,[aria-disabled="true"],[class*="__wraper--disabled"]',
        ),
    );
  try {
    if (popup.matches(".phoenix-calendar")) {
      if (!target) return { current, options: [] };
      const parseDate = (value: string) => {
        const date =
          /^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?[月日]?$/.exec(value);
        if (!date) return;
        const year = Number(date[1]),
          month = Number(date[2]),
          day = Number(date[3] || 1);
        const check = new Date(Date.UTC(year, month - 1, day));
        if (
          check.getUTCFullYear() === year &&
          check.getUTCMonth() + 1 === month &&
          check.getUTCDate() === day
        )
          return { year, month, day: date[3] ? day : undefined };
      };
      const date = parseDate(target);
      if (/^\d{4}年?$/.test(target))
        return failure(
          "date_precision",
          [],
          "日历要求至少提供月份，现有材料仅精确到年",
        );
      if (!date) return failure("value_invalid", [], "日期格式无效");
      if (
        !date.day &&
        elements(popup, ".phoenix-calendar-cell .phoenix-calendar-date").length
      )
        return failure(
          "date_precision",
          [],
          "网页要求具体日期，现有材料仅精确到月",
        );
      const period = (part: string) => {
        const active = resolvePopup();
        if (!active?.matches(".phoenix-calendar")) return 0;
        popup = active;
        const header =
          (part === "year" &&
            elements(
              popup,
              ".phoenix-calendar-month-panel-year-select-content",
            )[0]) ||
          elements(popup, ".phoenix-calendar-" + part + "-select")[0];
        if (header) return Number(text(header).match(/\d+/)?.[0]);
        if (part === "year") {
          const year = elements(popup, "*").find(
            (el) => !el.childElementCount && /^\d{4}年?$/.test(text(el)),
          );
          return Number(text(year ?? null).match(/\d+/)?.[0]);
        }
        return 0;
      };
      const navigate = async (part: string, goal: number, max: number) => {
        let number = period(part);
        if (!number || Math.abs(number - goal) > max) return false;
        for (let step = 0; number !== goal && step < max; step++) {
          const direction = number > goal ? "prev" : "next";
          const selector =
            ".phoenix-calendar-" + direction + "-" + part + "-btn";
          const arrow =
            (part === "year" &&
              elements(
                popup!,
                ".phoenix-calendar-month-panel-" + direction + "-year-btn",
              )[0]) ||
            elements(popup!, selector)[0] ||
            (part === "year" &&
              elements(
                popup!,
                direction === "prev"
                  ? "[data-calendar-previous]"
                  : "[data-calendar-next]",
              )[0]);
          if (!arrow) return false;
          click(arrow);
          const next = await wait(
            () => period(part) !== number && period(part),
          );
          if (!next) return false;
          number = next;
        }
        return number === goal;
      };
      if (!(await navigate("year", date.year, 100)))
        return failure("control_unavailable", [], "日历未定位到目标年份");
      const months = elements(popup, "*").filter(
        (el) =>
          el.childElementCount === 0 &&
          /^\d{1,2}月$/.test(text(el)) &&
          !el.closest(".phoenix-calendar-month-select"),
      );
      const monthPicker = months.length >= 6;
      if (monthPicker) {
        const month = months.find(
          (el) => Number(text(el).replace("月", "")) === date.month,
        );
        if (!month) return failure("option_incompatible", [], "未找到目标月份");
        click(month);
      } else {
        if (!date.day)
          return failure(
            "date_precision",
            [],
            "网页要求具体日期，现有材料仅精确到月",
          );
        if (!(await navigate("month", date.month, 12)))
          return failure("control_unavailable", [], "日历未定位到目标月份");
        const days = elements(
          popup,
          '.phoenix-calendar-cell:not(.phoenix-calendar-last-month-cell):not(.phoenix-calendar-next-month-cell):not(.phoenix-calendar-next-month-btn-day) .phoenix-calendar-date:not([aria-disabled="true"])',
        );
        const matches = days.filter((el) => Number(text(el)) === date.day);
        if (matches.length !== 1)
          return failure("option_incompatible", [], "未找到可选的目标日期");
        click(matches[0]);
      }
      const committed = await wait(() => {
        const value = readValue(),
          actual = parseDate(value);
        return (
          actual?.year === date.year &&
          actual.month === date.month &&
          (monthPicker || actual.day === date.day) &&
          value
        );
      });
      return committed
        ? { current: committed, options: [] }
        : failure("control_rejected", [], "日期控件未确认接受该值");
    }
    const items = () =>
      elements(
        popup,
        '.phoenix-selectList__listItem,.list-item-container,.phoenix-lookup-list__item,tr,[role="row"]',
      ).filter(
        (el) =>
          usable(el) &&
          !el.closest("thead") &&
          !el.querySelector("th,[role=columnheader]"),
      );
    const isLookup = popup.matches(
      ".list-data-container-nobreadcrump,.phoenix-lookup-list,.phoenix-lookup-advanced__mainContainer",
    );
    await wait(() => items().length, 280);
    const options = () =>
      Array.from(new Set(items().map(text).filter(Boolean)));
    const initialLabels = options();
    const holder = popup.querySelector<HTMLElement>(
      ".phoenix-selectList__virtualList-holder",
    );
    const virtual = holder && holder.scrollHeight > holder.clientHeight;
    const searchable = !!scope.querySelector(
      "input:not([readonly]):not([disabled]):not([type=hidden]):not([type=radio]):not([type=checkbox])",
    );
    optionsStatus =
      isLookup || virtual || searchable
        ? "partial"
        : initialLabels.length
          ? "complete"
          : "unavailable";
    if (!target) return { current, options: initialLabels, optionsStatus };
    let match = candidates(items());
    if (!match.length && holder && holder.clientHeight) {
      const original = holder.scrollTop;
      const max = holder.scrollHeight - holder.clientHeight;
      const step = Math.max(80, Math.floor(holder.clientHeight * 0.8));
      for (
        let offset = 0;
        offset < max + step && offset / step < 100;
        offset += step
      ) {
        holder.scrollTop = Math.min(max, offset);
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        match = candidates(items());
        if (match.length) break;
      }
      if (!match.length) holder.scrollTop = original;
    }
    if (match.length === 0) {
      const search = elements(
        scope,
        'input:not([type="checkbox"]):not([type="radio"])',
      ).find(
        (e): e is HTMLInputElement =>
          e instanceof HTMLInputElement && !e.disabled && !e.readOnly,
      );
      if (search) {
        optionsStatus = "partial";
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(search, target);
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(() => candidates(items()).length, 1500);
        match = candidates(items());
      }
    }
    const labels = Array.from(new Set([...initialLabels, ...options()]));
    if (!labels.length && optionsStatus !== "partial")
      optionsStatus = "unavailable";
    if (match.length !== 1)
      return failure(
        optionsStatus === "unavailable"
          ? "control_unavailable"
          : "option_incompatible",
        labels,
        match.length ? "候选项不唯一" : "未找到匹配的候选项",
      );
    const selected = text(match[0]);
    const selection = match[0];
    const checked = () => {
      const row = items().find((item) => text(item) === selected);
      return Boolean(
        row?.matches('[aria-checked="true"],[aria-selected="true"]') ||
        row?.querySelector(
          ':checked,[aria-checked="true"],.RadioChecked,.CheckboxChecked,.phoenix-radio__circle--checked,.phoenix-checkbox--checked,[class*="checkbox--checked"]',
        ) ||
        elements(
          scope,
          ".select-data-container,.phoenix-lookup-advanced__selected,.phoenix-lookup__selectedWrapper",
        ).some(
          (el) =>
            text(el) === selected ||
            text(el)
              .split(/[；;,，\s]+/)
              .some((part) => normalize(part) === normalize(selected)),
        ),
      );
    };
    if (!isLookup || !checked()) {
      click(
        selection.querySelector(
          ".icon-container .RadioUnchecked,.icon-container .CheckboxUnchecked,.phoenix-radio__wrapper,.phoenix-checkbox__wrapper,.phoenix-checkbox",
        ) ?? selection,
      );
    }
    if (isLookup && visible(popup)) {
      if (!(await wait(() => !visible(popup) || checked())))
        return failure("control_rejected", labels, "页面未选中该候选项");
      if (visible(popup)) {
        const confirm = await wait(() => button("确定") || button("OK"));
        if (!confirm)
          return failure(
            "control_unavailable",
            labels,
            "选项弹层缺少可用的确认按钮",
          );
        click(confirm.querySelector(".phoenix-button__content") ?? confirm);
      }
    }
    return verify(selected, labels);
  } finally {
    if (visible(popup)) {
      const cancel = button("取消");
      if (cancel) click(cancel);
      else {
        click(input ?? root);
        if (visible(popup)) click(document.body);
      }
    }
  }
}

export async function operateBeisen(
  _page: Page,
  root: Locator,
  value?: string,
  valueType?: string,
  fieldKey?: string,
): Promise<Operation> {
  const result = await root.evaluate(usePhoenix, {
    requested: value,
    valueType,
    fieldKey,
    areaToken: randomUUID(),
  });
  if (!result.areaPopup) return result;
  return root.evaluate(operateArea, {
    requested: value,
    popupToken: result.areaPopup,
  });
}

export function readBeisenValue(root: Locator) {
  return root.evaluate(usePhoenix, { readOnly: true });
}
