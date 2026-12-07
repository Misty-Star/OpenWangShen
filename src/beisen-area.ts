import type { ControlReasonCode } from "./widgets.ts";

// Phoenix renders the area chooser in a portal. Evaluated inside the form page.
export async function operateArea(
  root: HTMLElement,
  { requested, popupToken }: { requested?: string; popupToken: string },
) {
  const text = (el: Element | null) =>
    el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  const visible = (el: Element) =>
    el.isConnected &&
    el.getClientRects().length > 0 &&
    el.checkVisibility({ visibilityProperty: true });
  const all = (scope: ParentNode, selector: string) =>
    Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter(visible);
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  async function wait<T>(read: () => T, ms = 1200) {
    const end = performance.now() + ms;
    let result = read();
    while (!result && performance.now() < end) {
      await pause(40);
      result = read();
    }
    return result;
  }
  function click(el: Element) {
    el.scrollIntoView({ block: "nearest" });
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const EventType = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      el.dispatchEvent(
        new EventType(type, {
          bubbles: true,
          cancelable: true,
          buttons: type.endsWith("down") ? 1 : 0,
        }),
      );
    }
    if (el instanceof HTMLElement) el.click();
    else
      el.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
  }
  function readValue() {
    const tags = Array.from(root.querySelectorAll(".phoenix-select__tag"))
      .filter(visible)
      .map(text)
      .filter(Boolean);
    if (tags.length) return tags.join("；");
    if (root.querySelector(".phoenix-select__placeHolder--show")) return "";
    const values = Array.from(
      root.querySelectorAll(
        '.phoenix-select__selection,.phoenix-select__single-value,[class*="selectedValue"],[class*="selectedItem"],[class*="multiValue"],.phoenix-select__calcEle,.phoenix-button__content',
      ),
    ).map(text);
    return values.find((value) => value && value !== "请选择") || "";
  }
  const areaSelector = ".area-selector-container";
  const trigger =
    root.querySelector<HTMLElement>(".phoenix-select__input") ?? root;
  const popup = document.querySelector<HTMLElement>(
    `${areaSelector}[data-fj-area-popup="${CSS.escape(popupToken)}"]`,
  );
  if (!popup || !visible(popup)) {
    popup?.removeAttribute("data-fj-area-popup");
    return {
      current: "",
      options: [],
      optionsStatus: "unavailable" as const,
      reason: "未识别此控件的地区弹层",
      reasonCode: "control_unavailable" as const,
    };
  }
  popup.removeAttribute("data-fj-area-popup");
  const area = popup;
  const rows = () =>
    all(area, ".area-item-container").filter(
      (e) => !e.closest("[aria-disabled=true], [disabled]"),
    );
  const nameOf = (row: HTMLElement) =>
    text(row.querySelector(".area-text-label"));
  const pathOf = (row: HTMLElement) =>
    text(row.querySelector(".area-item-path"));
  const candidates = () => [
    ...new Set(
      rows()
        .map((row) => pathOf(row) || nameOf(row) || text(row))
        .filter(Boolean),
    ),
  ];
  const fail = (reasonCode: ControlReasonCode, reason: string) => ({
    current: "",
    options: candidates(),
    optionsStatus: rows().length
      ? ("partial" as const)
      : ("unavailable" as const),
    reason,
    reasonCode,
  });
  const button = (name: string) =>
    all(
      area,
      ".area-footer-button .phoenix-button,button,[role=button],.phoenix-button",
    ).find(
      (e) => text(e) === name && !e.matches(":disabled,[aria-disabled=true]"),
    );
  const split = (value: string): string[] => {
    const cleaned = value.normalize("NFKC").trim();
    const delimited = cleaned
      .split(/[;；>\/\\·,，\-—–\s()（）]+/)
      .filter((s) => s && !["中国", "全国"].includes(s));
    if (delimited.length !== 1) return delimited;
    let rest = delimited[0];
    const result: string[] = [];
    const province = rest.match(
      /^(?:北京市|天津市|上海市|重庆市|内蒙古自治区|广西壮族自治区|西藏自治区|宁夏回族自治区|新疆维吾尔自治区|香港特别行政区|澳门特别行政区|[^省市区县]+省)/,
    )?.[0];
    if (province) {
      result.push(province);
      rest = rest.slice(province.length);
    }
    const city = rest.match(/^.+?(?:自治州|地区|市|盟)/)?.[0];
    if (city) {
      result.push(city);
      rest = rest.slice(city.length);
    }
    if (rest) result.push(rest);
    return result;
  };
  const canonical = (name: string) =>
    name.replace(
      /(?:壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|省|市|县|区)$/,
      "",
    );
  function parts(el: HTMLElement) {
    const name = nameOf(el);
    if (!name) return split(text(el)).map(canonical);
    return [...split(pathOf(el)), name].map(canonical);
  }
  async function selectPath(path: string[]) {
    const leaf = path.at(-1);
    if (!leaf) return fail("value_invalid", "缺少地区名称");
    const target = canonical(leaf);
    const pathKeys = path.map(canonical);
    const lookup = area.querySelector<HTMLInputElement>(
      '.area-search-input input,input[placeholder*="搜索"]',
    );
    let option: HTMLElement | undefined;
    if (lookup && visible(lookup)) {
      const search = (v: string) => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(lookup, v);
        lookup.dispatchEvent(new Event("input", { bubbles: true }));
      };
      search(leaf);
      const searchResults = () =>
        rows().filter((e) => parts(e).at(-1) === target);
      await wait(() => searchResults().length, 1500);
      const hits = searchResults().filter((e) =>
        pathKeys.every((key) => parts(e).includes(key)),
      );
      if (hits.length > 1)
        return fail("option_incompatible", "地区候选不唯一，请补全省市区");
      option = hits[0];
      if (!option) {
        search("");
        await pause(110);
      }
    }
    if (!option) {
      for (const [index, part] of pathKeys.entries()) {
        const matches = () => rows().filter((n) => parts(n).at(-1) === part);
        await wait(() => matches().length);
        const next = matches();
        if (!next.length)
          return fail("option_incompatible", "未找到对应的省市区");
        if (next.length !== 1)
          return fail("option_incompatible", "地区候选不唯一，请补全省市区");
        if (index === pathKeys.length - 1) option = next[0];
        else {
          click(next[0].querySelector(".area-text-label") ?? next[0]);
          await pause(80);
        }
      }
    }
    if (!option) return fail("option_incompatible", "未找到对应的省市区");
    const checked = () =>
      rows().some(
        (e) =>
          parts(e).at(-1) === target &&
          (e.matches("[aria-checked=true]") ||
            e.querySelector(
              ".area-icon-RadioChecked,.area-icon-CheckboxChecked,[aria-checked=true]",
            )),
      ) ||
      all(
        area,
        '.right-container .select-area-text-label,.right-container .select-data-container:not(:has(.select-area-text-label)),.right-container [class*="selected"]',
      ).some((el) => parts(el).at(-1) === target);
    const icon = option.querySelector(
      '.icon-container .area-icon-RadioUnchecked,.icon-container .area-icon-CheckboxUnchecked,.icon-container [role="radio"],.icon-container [role="checkbox"],.icon-container svg',
    );
    if (!checked()) click(icon ?? option);
    if (icon && !(await wait(() => !visible(area) || checked())))
      return fail("control_rejected", "页面未选中该地区");
  }
  try {
    if (!requested?.trim()) {
      await wait(() => rows().length, 600);
      const options = candidates();
      return {
        current: "",
        options,
        optionsStatus: options.length
          ? ("partial" as const)
          : ("unavailable" as const),
      };
    }
    // Expected cities use a fullwidth semicolon between choices and an ASCII one
    // within a path. Single-address fields can use either separator between levels.
    const label = text(
      root.closest(".form-item")?.querySelector(".form-item__text") ?? null,
    );
    const limitLabel = area.querySelector(".select-data-num-limit");
    const limit = Number(/^\/(\d+)$/.exec(text(limitLabel))?.[1]);
    const hasCheckbox = !!area.querySelector(
      ".area-icon-CheckboxUnchecked,.area-icon-CheckboxChecked,[role=checkbox]",
    );
    const paths =
      limit > 1 || hasCheckbox || label.endsWith("期望工作城市")
        ? requested.split("；").map(split)
        : [split(requested)];
    if (paths.some((path) => !path.length))
      return fail("value_invalid", "缺少地区名称");
    if (paths.length > 1) {
      if (
        limit === 1 ||
        area.querySelector(".area-icon-RadioUnchecked,.area-icon-RadioChecked")
      )
        return fail(
          "option_incompatible",
          "该字段只能选择一个地区，请确认本次意向城市",
        );
      if (limit && paths.length > limit)
        return fail(
          "option_incompatible",
          `该字段最多选择 ${limit} 个地区，请确认本次意向城市`,
        );
      if (!limitLabel && !hasCheckbox)
        return fail(
          "control_unavailable",
          "无法确认该地区字段支持多选，请核对本次意向城市",
        );
    }
    for (const path of paths) {
      const failure = await selectPath(path);
      if (failure) return failure;
    }
    if (
      paths.length > 1 &&
      all(area, ".right-container .select-area-text-label").length !==
        paths.length
    )
      return fail("control_rejected", "页面未保留全部意向地区");
    if (visible(area)) {
      const confirm = button("确定");
      if (!confirm) return fail("control_unavailable", "地区弹层缺少确认按钮");
      click(
        confirm.querySelector(
          ".phoenix-button__content,.phoenix-button__wraper",
        ) ?? confirm,
      );
    }
    const committed = await wait(() => {
      const value = readValue();
      const accepted = split(value).map(canonical);
      return (
        !visible(area) &&
        value &&
        paths.every((path) => accepted.includes(canonical(path.at(-1)!))) &&
        value
      );
    });
    return committed
      ? { current: committed, options: [] }
      : fail("control_rejected", "地区控件未确认接受该值");
  } finally {
    if (visible(area)) {
      const cancel = button("取消");
      click(cancel ?? trigger);
      if (visible(area)) document.body.click();
    }
  }
}
