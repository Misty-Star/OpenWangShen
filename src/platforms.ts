// Runs in the application page. Only inspect recruiting-form containers here:
// navigation and unrelated controls remain outside platform field groups.
export function platformFormInPage() {
  const text = (el: Element | null) =>
    el?.textContent?.replace(/\s+/g, " ").trim() || "";
  const pickerParts = [
    {
      root: ".ud__select, .atsx-select",
      trigger: ".ud__select__selector, .atsx-select-selection",
      selected:
        ".ud__select__selector__selectItem, .ud__tag__content, .atsx-select-selection__choice__content, .atsx-select-selection-selected-value",
      popup:
        ".ud__select__dropdown, .ud__select-dropdown, .atsx-select-dropdown",
      option:
        ".ud__select__list__item, .ud__tree__node, .atsx-select-dropdown-menu-item",
    },
    {
      root: ".ant-select",
      trigger: ".ant-select-selector, .ant-select-selection",
      selected:
        ".ant-select-selection-item, .ant-select-selection-selected-value, .ant-select-selection__choice__content",
      popup: ".ant-select-dropdown",
      option: ".ant-select-item-option, .ant-select-dropdown-menu-item",
    },
    {
      root: '[class*="sd-Select-container-"]',
      trigger: '[role="combobox"]',
      selected:
        '[aria-selected="true"], [class*="singleValue-"], [class*="single-value-"]',
      popup: '[class*="sd-Select-menu-"]',
      option: '[class*="sd-Select-common-item-"]',
    },
  ];

  const mokaAttributes = [
    "platform-label",
    "section",
    "index",
    "kind",
    "moka",
    "required",
    "moka-error",
    "moka-upload",
    "unsupported",
    "popup-selector",
    "option-selector",
    "selected-selector",
    "moka-date",
    "moka-date-part",
    "moka-date-ongoing",
  ];
  for (const node of document.querySelectorAll("[data-fj-moka]"))
    for (const attribute of mokaAttributes)
      node.removeAttribute("data-fj-" + attribute);
  const bilingual = (label: string) =>
    label.replace(/\s*\/\s*[A-Za-z][A-Za-z\s().,'&-]*$/, "").trim();

  function field(
    area: Element,
    label: string,
    section: string,
    index: number,
    moka?: { required: boolean; error: string },
  ) {
    label = label.replace(/^\s*[*＊]\s*/, "").trim();
    if (!label) return;
    const assign = (el: HTMLElement, kind?: string, name = label) => {
      el.dataset.fjPlatformLabel = name;
      el.dataset.fjSection = section;
      el.dataset.fjIndex = String(index);
      if (kind) el.dataset.fjKind = kind;
      if (moka) {
        el.dataset.fjMoka = "";
        if (moka.required) el.dataset.fjRequired = "";
        if (moka.error) el.dataset.fjMokaError = moka.error;
        if (kind === "file") el.dataset.fjMokaUpload = "";
        if (kind === "manual") el.dataset.fjUnsupported = "";
      }
    };
    for (const parts of pickerParts) {
      for (const picker of area.querySelectorAll<HTMLElement>(parts.root)) {
        assign(picker, "picker");
        picker.dataset.fjPopupSelector = parts.popup;
        picker.dataset.fjOptionSelector = parts.option;
        picker.dataset.fjSelectedSelector = parts.selected;
        if (moka) {
          picker.dataset.fjPopupSelector += ',[class*="sd-Dropdown-dropdown-"]';
          picker.dataset.fjOptionSelector +=
            ',[class*="sd-Menu-content-item-"]';
          picker.dataset.fjSelectedSelector +=
            ',span[class*="sd-Input-display-value-"]';
        } else {
          picker
            .querySelector(parts.trigger)
            ?.setAttribute("data-fj-trigger", "");
          for (const selection of picker.querySelectorAll(parts.selected))
            selection.setAttribute("data-fj-selected", "");
        }
      }
    }
    const controls = Array.from(
      area.querySelectorAll<HTMLElement>(
        'input:not([type="hidden"]):not([type="button"]):not([type="submit"]),textarea,select',
      ),
    ).filter((el) => !el.closest('[data-fj-kind="picker"]'));
    const pickers = area.querySelectorAll<HTMLElement>(
      '[data-fj-kind="picker"]',
    );
    if (
      controls.length === 1 &&
      pickers.length === 1 &&
      /手机|电话|phone|mobile/i.test(label)
    ) {
      assign(pickers[0], "picker", label + "（区号）");
    }
    if (
      moka &&
      controls.length === 1 &&
      pickers.length === 1 &&
      /^(证件号码|证件号|身份证号码)$/.test(label)
    ) {
      assign(pickers[0], "picker", "证件类型");
    }
    if (moka && pickers.length > 1) {
      const dateLabels =
        pickers.length === 4 && /起止时间|就读时间/.test(label)
          ? ["开始时间", "结束时间"]
          : pickers.length === 2 &&
              /就读时间|获奖时间|毕业时间|毕业日期/.test(label)
            ? [label === "获奖时间" ? "获奖日期" : label]
            : null;
      if (dateLabels) {
        for (const [index, dateLabel] of dateLabels.entries()) {
          const year = pickers[index * 2];
          year.dataset.fjMokaDate = String(index);
          year.dataset.fjPlatformLabel = dateLabel;
          pickers[index * 2 + 1].dataset.fjMokaDatePart = String(index);
        }
        if (pickers.length === 4) {
          for (const control of controls) {
            if (
              control.matches('input[type="checkbox"]') &&
              /^(至今|Present)$/i.test(
                text(control.closest('[class*="sd-Checkbox-container-"]')),
              )
            ) {
              control.dataset.fjMoka = "";
              control.dataset.fjMokaDatePart = "ongoing";
              control.dataset.fjMokaDateOngoing = "";
            }
          }
        }
      } else {
        for (const picker of pickers) {
          const childLabel = picker.querySelector("input")?.placeholder.trim();
          if (childLabel && !/^(请选择|请输入)$/.test(childLabel))
            assign(picker, "picker", label + "（" + childLabel + "）");
        }
      }
    }
    if (
      controls.length === 2 &&
      controls.every((el) =>
        el.closest(
          ".throne-biz-date-range-picker-wrapper" +
            (moka
              ? ',[class*="sd-picker-input"],[class*="sd-picker-range"]'
              : ""),
        ),
      )
    ) {
      assign(controls[0], "date", label + "（开始）");
      assign(controls[1], "date", label + "（结束）");
      return;
    }
    if (
      controls.length &&
      controls.every((el) => el.matches('input[type="radio"]'))
    ) {
      assign(area as HTMLElement, "radio-group");
      return;
    }
    for (const el of controls) {
      if (el.hasAttribute("data-fj-moka-date-ongoing")) continue;
      const kind = el.matches('input[type="file"]')
        ? "file"
        : moka && el.closest('[class*="sd-picker-input"]')
          ? "date"
          : undefined;
      assign(el, kind);
    }
    if (moka?.required && !controls.length && !pickers.length)
      assign(area as HTMLElement, "manual");
  }

  // Moka uses CSS-module suffixes. A section title precedes the record groups.
  const mokaTitle = '[class*="blockTitle-"]';
  const mokaGroup = '[class*="apply-fields-"]';
  for (const block of document.querySelectorAll(
    '[class*="apply-blocks-"], [data-nav-id="block-uploadInfo"]',
  )) {
    const groupsByTitle = new Map<Element | null, Element[]>();
    const titles = Array.from(block.querySelectorAll(mokaTitle));
    for (const item of block.querySelectorAll('[class*="apply-field-"]')) {
      if (![...item.classList].some((c) => c.startsWith("apply-field-")))
        continue;
      const title =
        titles
          .filter(
            (t) =>
              t.compareDocumentPosition(item) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          )
          .at(-1) || null;
      const section =
        bilingual(text(title?.querySelector('[class*="text-"]') ?? title)) ||
        (block.matches('[data-nav-id="block-uploadInfo"]') ? "附件" : "");
      const record = item.closest(mokaGroup) || block;
      const groups = groupsByTitle.get(title) || [];
      if (!groups.includes(record)) groups.push(record);
      groupsByTitle.set(title, groups);
      const label = item.querySelector('[class*="title-"]');
      const titleCopy = label?.cloneNode(true) as Element | undefined;
      titleCopy
        ?.querySelectorAll('[class*="required-asterisk-"]')
        .forEach((node) => node.remove());
      const error = [
        ...item.querySelectorAll<HTMLElement>(
          '[role="alert"],[class*="error-message-"],[class*="errorMessage-"]',
        ),
      ].find((node) => node.checkVisibility() && text(node));
      field(
        item.querySelector('[class*="ctrl-"]') || item,
        bilingual(text(titleCopy || null)),
        section,
        groups.indexOf(record),
        {
          required:
            !!label?.querySelector('[class*="required-asterisk-"]') ||
            /^\s*[*＊]/.test(text(label)),
          error: text(error || null),
        },
      );
    }
  }
  const mokaScopes = new Set<Element>();
  for (const block of document.querySelectorAll('[class*="apply-blocks-"]'))
    mokaScopes.add(block.closest("form") || block.parentElement || block);
  for (const scope of mokaScopes) {
    for (const input of scope.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    )) {
      if (input.closest('[class*="apply-field-"]')) continue;
      const label =
        [...(input.labels || [])].map(text).join(" ") ||
        text(input.closest('[class*="sd-Spacing-spacing-inline-"]'));
      if (
        !/^(我(?:已阅读并)?同意|我已阅读|本人(?:已阅读并)?同意|已阅读并同意|i (?:have read and )?agree)/i.test(
          label,
        ) ||
        !/隐私|privacy/i.test(label)
      )
        continue;
      const component =
        input.closest<HTMLElement>('[class*="sd-Checkbox-container-"]') ||
        input;
      component.dataset.fjPlatformLabel = label;
      component.dataset.fjSection = "申请确认";
      component.dataset.fjIndex = "0";
      component.dataset.fjMoka = "";
      component.dataset.fjKind = "check";
      // The agreement must be explicit before this application can be reviewed.
      component.dataset.fjRequired = "";
    }
  }

  // Feishu ATS and ByteDance share the same resume section and array-card family.
  const cloudField =
    ".atsx-form-item, .ud-formily-item[data-form-field-id], .ud-formily-item[data-form-field-name], .ud-formily-item[data-form-field-i18n-name]";
  for (const heading of document.querySelectorAll(
    ".createFormSection-left, .applyFormModuleWrapper-left",
  )) {
    const container = heading.parentElement!;
    const section = text(
      heading.querySelector(
        ".createFormSection-text, .applyFormModuleWrapper-text",
      ),
    );
    const cards = Array.from(
      container.querySelectorAll(
        '[class*="apply-form-array-card__"], .resumeEditForm-item',
      ),
    );
    for (const item of container.querySelectorAll(cloudField)) {
      const index = cards.findIndex((card) => card.contains(item));
      const label =
        item.getAttribute("data-form-field-i18n-name") ||
        text(
          item.querySelector(
            ".atsx-form-item-label label, .ud-formily-item-label-content, .atsx-form-item-label",
          ),
        );
      field(item, label, section, Math.max(index, 0));
    }
  }

  for (const section of document.querySelectorAll(
    ".resume-content-wrap form.ant-form > .form-cell",
  )) {
    const sectionName = text(section.querySelector(".tit-wrap .tit p"));
    const groups = Array.from(
      section.querySelectorAll(":scope > .form-cell-right > .form-cell-inner"),
    );
    const recordKeys = new Set<string>();
    for (const [index, group] of groups.entries()) {
      for (const item of group.querySelectorAll(":scope > [id]")) {
        const title = item
          .querySelector(".ant-form-item-label label")
          ?.cloneNode(true) as Element | undefined;
        title
          ?.querySelectorAll(".labelRequired, .remarkShow")
          .forEach((el) => el.remove());
        const suffix = item.id.match(/_(\d+)$/)?.[1];
        if (suffix) recordKeys.add(suffix);
        field(
          item,
          text(title || null),
          sectionName,
          suffix ? Array.from(recordKeys).indexOf(suffix) : index,
        );
      }
    }
  }
}
