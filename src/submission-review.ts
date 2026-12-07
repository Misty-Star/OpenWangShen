import type { Page } from "playwright";
import { display } from "./profile.ts";
import { fieldKey, kindFor, norm } from "./fields.ts";
import { getTaskFactSnapshots } from "./page-fields.ts";
import type { Store } from "./store.ts";
import { jobTarget } from "./beisen-navigation.ts";
import { mokaKey, parseMokaJob } from "./moka-navigation.ts";
import { readFieldValues } from "./field-readback.ts";
import type { readFields as scanFields } from "./browser.ts";

type Field = {
  label: string;
  value: string | string[] | null;
  status?: string;
  entity?: string;
  fieldKey?: string;
  access?: string;
};
type Section = { section: string; rows: { index: number; fields: Field[] }[] };
type Preview = { url: string; sections: Section[] };
type Reading = {
  value: string | null;
  source: string;
  label: string;
  normalized: string | null;
  unreadable?: boolean;
};
type Entry = {
  key: string;
  record: string;
  unit?: string;
  otherProfileValues?: Reading[];
  candidateProfileValues?: Reading[];
  profile: Reading[];
  draft: Reading[];
  preview: Reading[];
};
const periods = { monthly_salary: "元/月", annual_salary: "元/年" };

function reviewKey(kind: string, name: string) {
  const label = norm(name);
  if (
    /^(?:税前|税后)?(?:期望|期待|预期|意向)/.test(label) &&
    /薪|工资|待遇/.test(label)
  ) {
    if (/月/.test(label) && !/年/.test(label)) return "monthly_salary";
    if (/年/.test(label) && !/月/.test(label)) return "annual_salary";
    return "salary_unit_unknown";
  }
  if (/^(最高学位|学位)$/.test(label)) return "academic_degree";
  if (/^(?:最高)?学历$/.test(label) || label === "degree")
    return kind === "education" ? "education_degree" : "highest_education";
  if (/^(学习形式|受教育类型|学习方式)$/.test(label)) return "study_mode";
  if (/^(预计)?毕业(日期|时间|年月)$/.test(label)) return "graduation_date";
  const key = fieldKey(kind, name);
  if (kind === "education" && key === "end_date") return "graduation_date";
  if (kind === "employment") {
    if (/^(工作内容|职责描述|实习职责|工作职责简述|职责)$/.test(label))
      return "description";
    if (["start_date", "end_date", "description"].includes(key)) return key;
    return;
  }
  if (
    kind === "project" &&
    ["start_date", "end_date", "description"].includes(key)
  )
    return key;
  if (["education", "project", "family", "campus"].includes(kind)) return;
  if (/^(应聘|投递|申请|目标)?(岗位|职位)(名称|名)?$/.test(label))
    return "job_title";
  if (/^(应聘|投递|申请|目标)?(岗位|职位)(编号|编码|代码)$/.test(label))
    return "job_code";
}

function normalize(key: string, label: string, raw: string) {
  const value = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (key === "salary_unit_unknown") return null;
  if (key in periods) {
    if (/税后|美元|港币|USD|HKD|\$/i.test(label + value)) return null;
    const match =
      /^(?:人民币|[¥￥])?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(万)?(?:元)?(?:\s*[/／]\s*(月|年))?$/.exec(
        value,
      );
    if (
      !match ||
      (match[3] && match[3] !== (key === "monthly_salary" ? "月" : "年"))
    )
      return null;
    return String(
      Number(match[1].replaceAll(",", "")) *
        (match[2] || /万元|万\//.test(label) ? 10000 : 1),
    );
  }
  if (key.endsWith("_date")) {
    const date = /^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?[月日]?$/.exec(
      value,
    );
    if (date)
      return [
        date[1],
        ...date
          .slice(2)
          .filter(Boolean)
          .map((n) => n.padStart(2, "0")),
      ].join("-");
  }
  return value;
}

function reading(
  key: string,
  label: string,
  raw: Field["value"],
  source: string,
  unreadable = false,
): Reading {
  const value = (Array.isArray(raw) ? raw.join("、") : raw)?.trim() || null;
  return {
    label,
    value,
    source,
    normalized: value && normalize(key, label, value),
    ...(unreadable && { unreadable }),
  };
}

export function officialAd(url: URL) {
  return (
    parseMokaJob(url.href)?.jobId ||
    url.searchParams.get("jobAdId") ||
    /\/zpdetail\/(\d+)\/?$/i.exec(url.pathname)?.[1]
  );
}

function validatePreview(s: Store, task: string, input: unknown): Preview {
  const invalid = (): never => {
    throw Error(
      "预览需要同站点 url 和有效的 sections、rows、fields，每个字段须含 label 和字符串或 null 的 value",
    );
  };
  const p = input as Preview;
  if (!p || typeof p.url !== "string" || !Array.isArray(p.sections)) invalid();
  for (const part of p.sections) {
    if (!part || typeof part.section !== "string" || !Array.isArray(part.rows))
      invalid();
    for (const row of part.rows) {
      if (
        !row ||
        !Number.isSafeInteger(row.index) ||
        row.index < 0 ||
        !Array.isArray(row.fields)
      )
        invalid();
      for (const f of row.fields)
        if (
          !f ||
          typeof f.label !== "string" ||
          !f.label.trim() ||
          !(typeof f.value === "string" || f.value === null)
        )
          invalid();
    }
  }
  const url = URL.parse(p.url);
  if (!url || url.username || url.password) return invalid();
  const row = s.db.prepare("select url from tasks where id=?").get(task);
  if (row) {
    const target = new URL(jobTarget(String(row.url)) || String(row.url));
    const targetId = officialAd(target);
    const previewId = officialAd(url);
    const moka = mokaKey(target.href);
    if (
      url.origin !== target.origin ||
      (moka && mokaKey(url.href) !== moka) ||
      (targetId && previewId && targetId !== previewId)
    )
      throw Error("预览地址与任务站点或岗位不匹配");
  }
  // Persist only the official identifier from the URL. Applicant links can carry session tokens.
  const moka = parseMokaJob(url.href);
  const ad = officialAd(url);
  url.search = "";
  url.hash = "";
  if (moka)
    url.hash = "/job/" + moka.jobId + (moka.route === "apply" ? "/apply" : "");
  else if (ad) url.searchParams.set("jobAdId", ad);
  // Input represents visible labels and values only. Record IDs and mappings are local bindings.
  return {
    url: url.href,
    sections: p.sections.map((part) => ({
      section: part.section,
      rows: part.rows.map((row) => ({
        index: row.index,
        fields: row.fields
          .filter(
            (f) =>
              reviewKey(kindFor(part.section), f.label) ||
              /^(任职公司全称|公司全称|公司名称|实习公司|单位名称|实习单位|学校|毕业院校|学校名称|就读院校|项目名称)$/.test(
                norm(f.label),
              ),
          )
          .map(({ label, value, status }) => ({
            label,
            value,
            ...(status === "unreadable" && { status }),
          })),
      })),
    })),
  };
}

function setup(s: Store) {
  s.db.exec(
    "create table if not exists submission_previews(task text primary key, payload text not null, draft_revisions text not null, observed_at text not null)",
  );
}

export function submissionReview(
  s: Store,
  task: string,
  manual?: unknown,
  liveForm?: Preview,
) {
  setup(s);
  const snapshots = getTaskFactSnapshots(s, task);
  const revisions = JSON.stringify(snapshots.map((snap) => snap.revision));
  const saved = s.db
    .prepare(
      "select * from submission_previews where task=? and draft_revisions=?",
    )
    .get(task, revisions);
  const preview: Preview | undefined =
    liveForm ??
    (manual !== undefined
      ? validatePreview(s, task, manual)
      : saved && JSON.parse(String(saved.payload)));
  const entries = new Map<string, Entry>();
  function entry(key: string, record = "") {
    const id = JSON.stringify([key, record]);
    if (!entries.has(id))
      entries.set(id, {
        key,
        record,
        ...(Object.hasOwn(periods, key) && {
          unit: periods[key as keyof typeof periods],
        }),
        profile: [],
        draft: [],
        preview: [],
      });
    return entries.get(id)!;
  }
  // These checks remain visible even on a preview which omits all of their labels.
  for (const key of [
    "job_title",
    "job_code",
    "monthly_salary",
    "annual_salary",
    "graduation_date",
    "academic_degree",
    "study_mode",
  ])
    entry(key);
  const relevant = new Set(
    s.db
      .prepare(
        "select distinct v.record,r.kind,v.key from field_values v join records r on v.record=r.id where r.archived=0 and v.status<>'superseded'",
      )
      .all()
      .filter((v) => reviewKey(String(v.kind), String(v.key)))
      .map((v) => String(v.record)),
  );
  const records = s.profile
    .list()
    .filter((row) => relevant.has(String(row.id)))
    .map((row) => ({
      ...s.profile.show(String(row.id)),
      id: String(row.id),
      kind: String(row.kind),
    }));
  const recordName = (record: (typeof records)[number]) =>
    String(
      record.fields.organization ??
        record.fields.school ??
        record.fields.name ??
        "",
    );
  const titles = s.db
    .prepare("select title,job_id from task_jobs where task_id=?")
    .get(task);
  const taskUrl = s.db
    .prepare("select url from tasks where id=?")
    .get(task)?.url;
  const moka = Boolean(mokaKey(String(taskUrl ?? "")));
  if (taskUrl) {
    const target = jobTarget(String(taskUrl));
    const ad = target && officialAd(new URL(target));
    if (ad)
      entry("job_ad_id").profile.push(
        reading("job_ad_id", "官网岗位 ID", ad, "任务官网地址"),
      );
  }
  if (titles?.title) {
    const title = String(titles.title);
    const code = /[（(]\s*(J\d+)\s*[)）]$/i.exec(title);
    entry("job_title").profile.push(
      reading(
        "job_title",
        "岗位名称",
        code ? title.slice(0, code.index).trim() : title,
        "任务岗位快照",
      ),
    );
    if (code)
      entry("job_code").profile.push(
        reading("job_code", "官网岗位编号", code[1], "任务岗位名称"),
      );
  }
  for (const record of records) {
    if (record.kind === "employment") {
      for (const key of ["start_date", "end_date", "description"])
        entry(key, record.id);
    }
    for (const item of record.values) {
      if (item.status === "superseded") continue;
      const key = reviewKey(record.kind, item.key);
      if (!key || key.startsWith("job_")) continue;
      const bound = ["education", "employment", "project"].includes(record.kind)
        ? String(record.id)
        : "";
      const target = entry(key, bound);
      const evidence = item.evidence
        .map((e) => String(e.name) + " #" + e.passage)
        .join("、");
      const source = item.evidence.some((e) => e.kind === "user")
        ? "用户确认"
        : "档案材料";
      const destination =
        item.status === "candidate"
          ? (target.candidateProfileValues ??= [])
          : target.profile;
      destination.push(
        reading(
          key,
          item.key,
          display(item.value),
          source + " · " + record.id + (evidence ? " · " + evidence : ""),
        ),
      );
    }
  }
  // An explicitly confirmed fact takes priority over imported aliases within the same field and record.
  for (const item of entries.values()) {
    const confirmed = item.profile.filter((v) =>
      v.source.startsWith("用户确认"),
    );
    if (confirmed.length) {
      item.otherProfileValues = item.profile.filter(
        (v) => !confirmed.includes(v),
      );
      item.profile = confirmed;
    }
  }
  function observe(
    sections: Section[],
    stage: "draft" | "preview",
    source: string,
  ) {
    for (const section of sections) {
      const kind = kindFor(section.section);
      for (const row of section.rows) {
        let record = "";
        if (["education", "employment", "project"].includes(kind)) {
          const anchorKey =
            kind === "employment"
              ? "organization"
              : kind === "education"
                ? "school"
                : "name";
          const anchor = row.fields.find(
            (f) =>
              fieldKey(kind, f.label) === anchorKey ||
              (anchorKey === "organization" &&
                /^(任职公司全称|公司全称|公司名称|实习公司)$/.test(
                  norm(f.label),
                )),
          )?.value;
          const sameKind = records.filter((r) => r.kind === kind);
          const explicit = sameKind.filter((r) =>
            row.fields.some((f) => f.entity === r.id),
          );
          const matches = explicit.length
            ? explicit.filter((r) => !anchor || recordName(r) === anchor)
            : sameKind.filter((r) => anchor && recordName(r) === anchor);
          const begin = row.fields.find(
            (f) => fieldKey(kind, f.label) === "start_date",
          )?.value;
          const withDate =
            matches.length > 1 && typeof begin === "string"
              ? matches.filter(
                  (r) =>
                    normalize(
                      "start_date",
                      "",
                      r.fields.start_date === undefined
                        ? ""
                        : display(r.fields.start_date),
                    ).slice(0, 7) ===
                    normalize("start_date", "", begin)?.slice(0, 7),
                )
              : matches;
          record =
            withDate.length === 1
              ? String(withDate[0].id)
              : [stage, section.section, anchor || row.index].join(" · ");
        }
        for (const f of row.fields) {
          const key =
            reviewKey(kind, f.label) ??
            (f.fieldKey && reviewKey(kind, f.fieldKey));
          if (!key) continue;
          const value = reading(
            key,
            f.label,
            f.value,
            source + " · " + section.section + " #" + (row.index + 1),
            f.status === "unreadable" || f.access === "synthetic",
          );
          entry(key, record)[stage].push(value);
        }
      }
    }
  }
  for (const snap of snapshots) {
    if (snap.jobHeading) {
      entry("job_title").draft.push(
        reading(
          "job_title",
          "官网岗位名称",
          snap.jobHeading.title,
          "官网草稿标题 @" + snap.revision,
        ),
      );
      entry("job_code").draft.push(
        reading(
          "job_code",
          "官网岗位编号",
          snap.jobHeading.code,
          "官网草稿标题 @" + snap.revision,
        ),
      );
    }
    if (snap.jobAdId)
      entry("job_ad_id").draft.push(
        reading(
          "job_ad_id",
          "官网岗位 ID",
          snap.jobAdId,
          "官网草稿地址 @" + snap.revision,
        ),
      );
    observe(
      snap.sections,
      "draft",
      "官网草稿 " + snap.url + " @" + snap.revision,
    );
  }
  if (preview) {
    const url = URL.parse(preview.url);
    const ad = url && officialAd(url);
    if (ad)
      entry("job_ad_id").preview.push(
        reading(
          "job_ad_id",
          "官网岗位 ID",
          ad,
          liveForm
            ? "官网编辑页地址"
            : manual === undefined
              ? "官网预览地址"
              : "手工抄录预览地址",
        ),
      );
    observe(
      preview.sections,
      "preview",
      (liveForm
        ? "官网编辑页"
        : manual === undefined
          ? "官网预览"
          : "手工抄录预览") +
        " " +
        preview.url,
    );
  }

  const fields = Array.from(entries.values(), (item) => {
    const issues = new Set<string>();
    if (item.candidateProfileValues?.length)
      issues.add("profile_candidate_pending");
    if (
      item.otherProfileValues?.some(
        (other) => !item.profile.some((v) => v.normalized === other.normalized),
      )
    )
      issues.add("other_profile_conflict");
    const comparisons = [
      ["profile", "draft"],
      ["profile", "preview"],
      ["draft", "preview"],
    ] as const;
    for (const [left, right] of comparisons) {
      const a = item[left],
        b = item[right];
      if (!a.length || !b.length) continue;
      const av = new Set(a.map((v) => v.normalized)),
        bv = new Set(b.map((v) => v.normalized));
      if (av.size !== 1 || bv.size !== 1) {
        issues.add("ambiguous_" + (av.size !== 1 ? left : right));
        continue;
      }
      if (
        a.some((v) => v.unreadable || (v.value && v.normalized === null)) ||
        b.some((v) => v.unreadable || (v.value && v.normalized === null))
      ) {
        issues.add("unverified_" + right);
        continue;
      }
      const avalue = a[0].normalized;
      const bvalue = b[0].normalized;
      const monthPrecision =
        moka &&
        item.key.endsWith("_date") &&
        avalue !== null &&
        bvalue !== null &&
        /^\d{4}-\d{2}(?:-\d{2})?$/.test(avalue) &&
        /^\d{4}-\d{2}(?:-\d{2})?$/.test(bvalue) &&
        avalue.length > bvalue.length &&
        avalue.slice(0, 7) === bvalue.slice(0, 7);
      if (monthPrecision) issues.add("date_precision_" + right);
      else if (avalue !== bvalue)
        issues.add(
          !b[0].value ? right + "_cleared" : left + "_" + right + "_mismatch",
        );
    }
    for (const stage of ["profile", "draft", "preview"] as const) {
      if (!item[stage].length) issues.add(stage + "_not_observed");
      else if (new Set(item[stage].map((v) => v.normalized)).size > 1)
        issues.add("ambiguous_" + stage);
      else if (
        item[stage].some(
          (v) => v.unreadable || (v.value && v.normalized === null),
        )
      )
        issues.add("unverified_" + stage);
    }
    const record = records.find((r) => r.id === item.record);
    return {
      ...item,
      ...(record && { recordName: recordName(record) }),
      issues: [...issues],
    };
  });
  const differences = fields.filter((f) =>
    f.issues.some((i) => /mismatch|cleared/.test(i)),
  ).length;
  return {
    task,
    status: differences
      ? "differences"
      : !fields.length ||
          !preview ||
          liveForm ||
          fields.some((f) => f.issues.length)
        ? "incomplete"
        : "matched",
    differences,
    draftRevisions: snapshots.map((s) => s.revision),
    previewUrl: preview?.url ?? null,
    previewSource: liveForm
      ? "website_form"
      : preview
        ? manual !== undefined
          ? "manual"
          : "website"
        : null,
    observedAt: liveForm
      ? new Date().toISOString()
      : manual === undefined
        ? (saved?.observed_at ?? null)
        : null,
    listingId: titles?.job_id ?? null,
    fields,
  };
}

// Runs in the page. Only labelled, visible values inside the active preview are evidence.
function readPreviewDocument(moka = false): Preview | null {
  const visible = (e: Element) =>
    !e.closest('[hidden],[aria-hidden="true"]') &&
    e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const markers = Array.from(
    document.querySelectorAll(
      "h1,h2,h3,h4,[role=heading],.dialog-title,.modal-title,[class*=dialog__title],[class*=modal-title]",
    ),
  );
  const marker = markers.find(
    (e) =>
      visible(e) &&
      /^(申请预览|投递预览|简历预览|预览并提交|确认投递信息|预览|Application preview)$/i.test(
        e.textContent?.trim() || "",
      ),
  );
  const dialog = "[role=dialog],dialog,.modal,[class*=dialog__wrapper]";
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>(
      "button,[role=button],input[type=button],input[type=submit],a",
    ),
  ).filter(visible);
  const caption = (el: HTMLElement) =>
    (el instanceof HTMLInputElement ? el.value : el.innerText).trim();
  const back = controls.filter((el) =>
    /^(返回修改|Return to Modify)$/i.test(caption(el)),
  );
  const confirm = controls.find(
    (el) =>
      /^(确认投递|確認投遞|Confirm Application)$/i.test(caption(el)) &&
      back.some((button) => button.closest(dialog) === el.closest(dialog)),
  );

  const mokaPreviews = moka
    ? Array.from(document.querySelectorAll(".apply-form-preview")).filter(
        (el) =>
          visible(el) &&
          !!el.querySelector(".btn-ok") &&
          visible(el.querySelector(".btn-ok")!) &&
          !!el.querySelector(".btn-cancel") &&
          visible(el.querySelector(".btn-cancel")!),
      )
    : [];
  if (moka ? mokaPreviews.length !== 1 : !marker && !confirm) return null;
  const root =
    mokaPreviews[0] ||
    confirm?.closest(dialog) ||
    marker?.closest(dialog) ||
    confirm?.closest("main") ||
    marker?.closest("main") ||
    document.body;
  const sections = new Map<string, { index: number; fields: Field[] }[]>();
  const sectionTitle = (text: string) =>
    /^(基本信息|个人信息|求职意向|申请信息|教育经历|教育背景|工作经历|实习经历|项目经历|项目经验|校园经历|岗位信息|职位信息)$/.test(
      text,
    );
  let section = "个人信息";
  let row = { index: 0, fields: [] as Field[] };
  sections.set(section, [row]);
  const anchor =
    /^(任职公司全称|公司全称|实习公司|公司名称|单位名称|实习单位|学校|毕业院校|学校名称|就读院校)$/;
  function append(label: string, value: string | null) {
    label = label.trim().replace(/[：:*＊\s]+$/, "");
    if (
      !label ||
      label.length > 50 ||
      !/薪|工资|待遇|学位|学历|学习形式|学习方式|受教育类型|毕业|日期|时间|年月|月[份]|内容|职责|描述|职位|岗位|公司|单位名称|实习单位|学校|院校/.test(
        label,
      )
    )
      return;
    if (
      (anchor.test(label) ||
        ["开始时间", "开始日期", "工作开始时间", "实习开始时间"].includes(
          label,
        )) &&
      row.fields.some((f) => f.label === label)
    ) {
      const rows = sections.get(section)!;
      row = { index: rows.length, fields: [] };
      rows.push(row);
    }
    row.fields.push({ label, value });
  }
  const textOf = (el: Element) => (el as HTMLElement).innerText?.trim() || "";
  const rowHeaders = new Set<Element>();
  if (moka) {
    // The two resume templates place an unlabelled identity and period together
    // in the first child of each experience row, in either order.
    const period =
      /^(\d{4}[-/.年]\d{1,2}月?)\s+[-–—~至]\s+(\d{4}[-/.年]\d{1,2}月?|至今|present)(?:\s*\/\s*(?:present|至今))?$/i;
    for (const heading of root.querySelectorAll("div")) {
      const name = textOf(heading);
      if (!visible(heading) || !sectionTitle(name)) continue;
      const label = /教育/.test(name)
        ? "学校"
        : /工作|实习/.test(name)
          ? "公司名称"
          : /项目/.test(name)
            ? "项目名称"
            : null;
      if (!label) continue;
      const siblings: Element[] = [];
      for (
        let element = heading.nextElementSibling;
        element;
        element = element.nextElementSibling
      )
        if (visible(element) && textOf(element)) siblings.push(element);
      if (siblings.length !== 1) continue;
      const records = Array.from(siblings[0].children).filter(visible);
      const observed = records.map((record) => {
        const cells = Array.from(
          record.firstElementChild?.children ?? [],
        ).filter(visible);
        if (cells.length !== 2) return null;
        const dates = cells.map(textOf).map((text) => period.exec(text));
        const dateIndex = dates.findIndex(Boolean);
        const identity = dateIndex < 0 ? "" : textOf(cells[1 - dateIndex]);
        if (!identity || dates.every(Boolean)) return null;
        const [, startDate, endDate] = dates[dateIndex]!;
        const fields: Field[] = [
          { label, value: identity },
          { label: "开始时间", value: startDate },
          {
            label: "结束时间",
            value: endDate.toLowerCase() === "present" ? "至今" : endDate,
          },
        ];
        for (const element of record.querySelectorAll("div")) {
          const [title, value] = Array.from(element.children);
          if (
            element.children.length === 2 &&
            title.childElementCount === 0 &&
            visible(title) &&
            visible(value) &&
            /^(?:学历|学位|专业|工作内容|实习内容|职责描述|职责|工作职责|项目描述|学习形式|受教育类型|期望月薪|期望年薪)$/.test(
              textOf(title),
            )
          )
            fields.push({ label: textOf(title), value: textOf(value) || null });
        }
        return { record, fields };
      });
      if (!observed.length || observed.some((entry) => !entry)) continue;
      const rows = observed.map((entry, index) => {
        rowHeaders.add(entry!.record);
        return { index, fields: entry!.fields };
      });
      rowHeaders.add(heading);
      sections.set(name, rows);
    }
  }
  for (const e of root.querySelectorAll<HTMLElement>("*")) {
    if (!visible(e) || e.closest("button,header nav,script,style")) continue;
    if (moka) {
      let insideRow = false;
      for (
        let item: Element | null = e;
        item && item !== root;
        item = item.parentElement
      )
        if (rowHeaders.has(item)) {
          insideRow = true;
          break;
        }
      if (insideRow) continue;
    }
    if (
      e.childElementCount &&
      !e.matches(
        "h1,h2,h3,h4,legend,dt,th,label,[class*=label i],.form-item__text",
      )
    )
      continue;
    const text = e.innerText?.trim() || "";
    if (e.matches("h1,h2,h3,h4,[role=heading]")) {
      const heading = /^(.{1,120}?)\s*[（(]\s*(J\d+)\s*[)）]$/i.exec(text);
      if (heading) {
        const rows = sections.get("岗位信息") ?? [];
        rows.push({
          index: rows.length,
          fields: [
            { label: "岗位名称", value: heading[1].trim() },
            { label: "岗位编号", value: heading[2] },
          ],
        });
        sections.set("岗位信息", rows);
        continue;
      }
    }
    if (
      (e.childElementCount === 0 || e.matches("h1,h2,h3,h4,legend")) &&
      sectionTitle(text)
    ) {
      section = text;
      const rows = sections.get(section) ?? [];
      row = { index: rows.length, fields: [] };
      rows.push(row);
      sections.set(section, rows);
      continue;
    }
    if (
      e.matches("dt,th,label,[class*=label i],.form-item__text") ||
      !e.childElementCount
    ) {
      const inline = /^([^：:\n]{1,50})[：:]\s*(.+)$/s.exec(text);
      if (inline && !e.childElementCount) {
        append(inline[1], inline[2]);
        continue;
      }
      const control = e instanceof HTMLLabelElement ? e.control : null;
      if (
        control &&
        visible(control) &&
        (control instanceof HTMLInputElement ||
          control instanceof HTMLTextAreaElement ||
          control instanceof HTMLSelectElement)
      ) {
        if (
          control instanceof HTMLInputElement &&
          !["text", "number", "month", "date", "search"].includes(control.type)
        )
          continue;
        append(
          text,
          control instanceof HTMLSelectElement
            ? control.value
              ? (control.selectedOptions[0]?.label ?? null)
              : null
            : control.value,
        );
        continue;
      }
      const next = e.nextElementSibling as HTMLElement | null;
      if (!next || !visible(next)) continue;
      if (
        (e.matches("dt") && next.matches("dd")) ||
        (e.matches("th") && next.matches("td")) ||
        (e.parentElement?.childElementCount === 2 &&
          e.parentElement.firstElementChild === e &&
          !next.matches("button,input,select,textarea") &&
          !next.querySelector("input,select,textarea,button"))
      ) {
        append(text, next.innerText?.trim() || null);
      }
    }
  }
  return {
    url: location.href,
    sections: Array.from(sections, ([section, rows]) => ({
      section,
      rows: rows.filter((r) => r.fields.length),
    })).filter((s) => s.rows.length),
  };
}

export async function captureSubmissionPreview(
  page: Page,
  s: Store,
  task: string,
) {
  const taskUrl = s.db
    .prepare("select url from tasks where id=?")
    .get(task)?.url;
  const expected = mokaKey(String(taskUrl ?? ""));
  const url = page.url();
  if (
    expected &&
    (mokaKey(url) !== expected || parseMokaJob(url)?.route !== "apply")
  )
    return null;
  const observed = await page.evaluate(readPreviewDocument, Boolean(expected));
  if (!observed) return null;
  const preview = validatePreview(s, task, observed);
  setup(s);
  const revisions = JSON.stringify(
    getTaskFactSnapshots(s, task).map((snap) => snap.revision),
  );
  s.db
    .prepare(
      "insert into submission_previews values(?,?,?,?) on conflict(task) do update set payload=excluded.payload,draft_revisions=excluded.draft_revisions,observed_at=excluded.observed_at",
    )
    .run(task, JSON.stringify(preview), revisions, new Date().toISOString());
  return submissionReview(s, task);
}

export async function captureLiveSubmissionReview(
  page: Page,
  s: Store,
  task: string,
  readFields: typeof scanFields,
) {
  const preview = await captureSubmissionPreview(page, s, task);
  if (preview) return preview;
  const url = page.url();
  const target = s.db.prepare("select url from tasks where id=?").get(task);
  const expected = mokaKey(String(target?.url ?? ""));
  if (
    !expected ||
    mokaKey(url) !== expected ||
    parseMokaJob(url)?.route !== "apply"
  )
    return null;
  const form = page.locator(
    '[data-nav-id="block-basicInfo"]:visible,[data-nav-id="block-uploadInfo"]:visible,[class*="apply-blocks-"]:visible',
  );
  if (!(await form.count())) return null;
  const fields = (await readFields(page, true)).filter(
    (field) =>
      field.moka &&
      Boolean(field.name.trim()) &&
      field.type !== "password" &&
      !/密码|验证码|captcha|verification code|one.time.code|sms.?code|pass(?:word|code)|otp/i.test(
        field.name,
      ),
  );
  if (!fields.length) return null;
  const readings = await readFieldValues(page, fields);
  if (page.url() !== url) return null;
  const sections = new Map<string, Map<number, Field[]>>();
  for (const [index, field] of fields.entries()) {
    const name = field.section || "个人信息";
    const rows = sections.get(name) ?? new Map<number, Field[]>();
    sections.set(name, rows);
    const row = rows.get(field.index) ?? [];
    rows.set(field.index, row);
    const { value } = readings[index];
    row.push({
      label: field.name,
      value: Array.isArray(value) ? value.join("、") : value,
      status: readings[index].status,
    });
  }
  const liveForm = validatePreview(s, task, {
    url,
    sections: [...sections].map(([section, rows]) => ({
      section,
      rows: [...rows].map(([index, fields]) => ({ index, fields })),
    })),
  });
  return submissionReview(s, task, undefined, liveForm);
}
