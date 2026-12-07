import type { Locator, Page } from "playwright";
import { kindFor, norm, resolveField } from "./fields.ts";
import type { Store } from "./store.ts";
import { recruitingRuleScope } from "./moka-navigation.ts";

export type AddRowRequest = { section: string; recordId: string };
type Evidence = { label: string; value: string; candidateRecordIds: string[] };
type Row = {
  index: number;
  recordId?: string;
  status: "matched" | "inferred" | "conflict" | "unbound";
  evidence: Evidence[];
  candidateRecordIds: string[];
  unavailableRecordIds: string[];
};
export type RecordDifference = {
  section: string;
  rows: Row[];
  candidates: {
    recordId: string;
    status: "missing" | "uncertain" | "bound";
    supplementalRecordIds?: string[];
    conflictingRecordIds?: string[];
    skipped?: true;
    fields: { fieldKey: string; values: string[] }[];
  }[];
  canAdd: boolean;
};

export function repeatable(section: string, moka = false) {
  const kind = kindFor(section);
  return (
    ["family", "campus"].includes(kind) ||
    (moka &&
      [
        "education",
        "employment",
        "project",
        "award",
        "语言能力",
        "skill",
        "certificate",
      ].includes(kind))
  );
}

function importedIdentities(s: Store, id: string) {
  return s.db
    .prepare("select section,entity from legacy_records where record=?")
    .all(id)
    .flatMap(({ section, entity }) => {
      if (entity === "")
        return s.db
          .prepare(
            "select distinct o.metadata from facts f join origins o on o.fact=f.rowid where f.section=? and f.entity=''",
          )
          .all(section)
          .flatMap(({ metadata }) => {
            try {
              const row = JSON.parse(String(metadata));
              return row.平台
                ? [{ platform: row.平台, number: row.条目序号 }]
                : [];
            } catch {
              return [];
            }
          });
      try {
        const parts = JSON.parse(String(entity));
        if (parts?.[2] === section)
          return [{ platform: parts[0], number: parts[3] }];
      } catch {}
      return [];
    });
}

export function recordCandidates(
  s: Store,
  section: string,
  beisen: boolean,
  moka = false,
) {
  return s.profile
    .list(kindFor(section))
    .map(({ id }) => String(id))
    .filter((id) => {
      if (moka && kindFor(section) === "employment") {
        const internships = s.profile
          .lookup(id, "employment_type")
          .some(({ value }) => /^(实习|internship)$/i.test(value));
        if (internships !== /实习/.test(section)) return false;
      }
      const identities = importedIdentities(s, id);
      return (
        !identities.length ||
        identities.some(
          ({ platform, number }) =>
            (platform === "通用材料" || (beisen && platform === "北森")) &&
            String(number ?? "").trim(),
        )
      );
    });
}

const relationships = new Map([
  ["爸爸", "父亲"],
  ["父", "父亲"],
  ["father", "父亲"],
  ["妈妈", "母亲"],
  ["母", "母亲"],
  ["mother", "母亲"],
]);

export function familySupplements(s: Store, recordId: string) {
  const father = (id: string) => {
    const values = s.profile.lookup(id, "relationship");
    return (
      values.length === 1 &&
      comparable("relationship", values[0].value) === "父亲"
    );
  };
  if (!father(recordId)) return [];
  const numberedFathers = recordCandidates(s, "家庭成员", true).filter(father);
  if (numberedFathers.length !== 1 || numberedFathers[0] !== recordId)
    return [];
  return s.profile
    .list("family")
    .map(({ id }) => String(id))
    .filter(
      (id) =>
        father(id) &&
        (() => {
          const identities = importedIdentities(s, id);
          return (
            identities.length > 0 &&
            identities.every(
              ({ platform, number }) =>
                platform === "北森" && !String(number ?? "").trim(),
            )
          );
        })(),
    );
}

function comparable(key: string, value: string) {
  const normalized = norm(value);
  return key === "relationship"
    ? (relationships.get(normalized) ?? normalized)
    : normalized;
}

function init(s: Store) {
  s.db.exec(`create table if not exists repeatable_add_rows(
    task text, section text, record text, url text, before_count integer,
    complete integer not null default 0, primary key(task,section,record)
  );
  create table if not exists repeatable_skip_rows(
    task text, section text, record text,
    primary key(task,section,record)
  );
  create table if not exists repeatable_binding_tokens(
    task text, url text, section text, record text, token text,
    primary key(task,url,section,record,token)
  )`);
}

export function queueAddRows(
  s: Store,
  task: string,
  requests: AddRowRequest[],
  differences: RecordDifference[] = [],
) {
  if (!Array.isArray(requests)) throw Error("addRows 必须是数组");
  init(s);
  for (const request of requests) {
    if (
      !request ||
      typeof request.section !== "string" ||
      typeof request.recordId !== "string"
    )
      throw Error("addRows 需要 section 和 recordId");
    const { section, recordId } = request;
    const difference = differences.find((entry) => entry.section === section);
    const candidate = difference?.candidates.find(
      (entry) => entry.recordId === recordId,
    );
    if (candidate?.status === "bound") continue;
    if (!difference?.canAdd || candidate?.status !== "missing")
      throw Error("无法新增未确认缺失的档案条目");
    s.db
      .prepare(
        "delete from repeatable_skip_rows where task=? and section=? and record=?",
      )
      .run(task, section, recordId);
    s.db
      .prepare(
        "insert or ignore into repeatable_add_rows(task,section,record) values(?,?,?)",
      )
      .run(task, section, recordId);
  }
}

export function skipRows(
  s: Store,
  task: string,
  requests: AddRowRequest[],
  differences: RecordDifference[] = [],
) {
  if (!Array.isArray(requests)) throw Error("skipRows 必须是数组");
  init(s);
  for (const request of requests) {
    if (
      !request ||
      typeof request.section !== "string" ||
      typeof request.recordId !== "string"
    )
      throw Error("skipRows 需要 section 和 recordId");
    const { section, recordId } = request;
    const candidate = differences
      .find((entry) => entry.section === section)
      ?.candidates.find((entry) => entry.recordId === recordId);
    if (!candidate) throw Error("无法跳过未知档案条目");
    if (candidate.status === "bound") continue;
    const started = s.db
      .prepare(
        "select 1 from repeatable_add_rows where task=? and section=? and record=? and url is not null and complete=0",
      )
      .get(task, section, recordId);
    if (started) throw Error("无法跳过尚未核对的新增操作");
    s.db
      .prepare(
        "delete from repeatable_add_rows where task=? and section=? and record=? and url is null and complete=0",
      )
      .run(task, section, recordId);
    s.db
      .prepare("insert or ignore into repeatable_skip_rows values(?,?,?)")
      .run(task, section, recordId);
  }
}

export function pendingAdds(s: Store, task: string) {
  init(s);
  return s.db
    .prepare(
      "select section,record,url,before_count from repeatable_add_rows where task=? and complete=0 order by rowid",
    )
    .all(task)
    .map((row) => ({
      section: String(row.section),
      recordId: String(row.record),
      url: row.url === null ? null : String(row.url),
      beforeCount: row.before_count === null ? null : Number(row.before_count),
    }));
}

export function beginAdd(
  s: Store,
  task: string,
  request: AddRowRequest,
  url: string,
  count: number,
) {
  return !!s.db
    .prepare(
      "update repeatable_add_rows set url=?, before_count=? where task=? and section=? and record=? and url is null",
    )
    .run(url, count, task, request.section, request.recordId).changes;
}

export function completeAdd(s: Store, task: string, request: AddRowRequest) {
  s.db
    .prepare(
      "update repeatable_add_rows set complete=1 where task=? and section=? and record=?",
    )
    .run(task, request.section, request.recordId);
}

export function saveBinding(
  s: Store,
  task: string,
  url: string,
  section: string,
  id: string,
  tokens: string[],
) {
  const insert = s.db.prepare(
    "insert or ignore into repeatable_binding_tokens values(?,?,?,?,?)",
  );
  for (const token of tokens) insert.run(task, url, section, id, token);
}

type ObservedField = {
  token: string;
  index: number;
  name: string;
  value: string | string[] | null;
};
const anchors: Record<string, string[]> = {
  family: ["name", "relationship", "phone"],
  campus: ["organization", "role", "start_date", "end_date"],
  education: ["school", "major", "start_date", "end_date"],
  employment: ["organization", "role", "start_date", "end_date"],
  project: ["name", "role", "start_date", "end_date"],
  award: ["name", "award_date"],
  语言能力: ["语言类型"],
  skill: ["name", "level"],
  certificate: ["name", "issue_date"],
};
const primaryAnchors: Record<string, string[]> = {
  family: ["name", "relationship"],
  campus: ["organization"],
  education: ["school"],
  employment: ["organization"],
  project: ["name"],
  award: ["name"],
  语言能力: ["语言类型"],
  skill: ["name"],
  certificate: ["name"],
};

export function reconcileRecords(
  s: Store,
  task: string,
  url: string,
  section: string,
  ids: string[],
  fields: ObservedField[],
  canAdd: boolean,
  beisen = false,
  moka = false,
): RecordDifference {
  init(s);
  const kind = kindFor(section);
  const scope = recruitingRuleScope(url);
  const rows: Row[] = [...new Set(fields.map((field) => field.index))]
    .sort((a, b) => a - b)
    .map((index) => {
      const evidence = fields
        .filter((field) => field.index === index)
        .flatMap(({ name, value }) => {
          const key = resolveField(kind, name).fieldKey;
          if (
            !key ||
            !anchors[kind]?.includes(key) ||
            typeof value !== "string" ||
            !value.trim()
          )
            return [];
          const candidateRecordIds: string[] = [];
          const unavailableRecordIds: string[] = [];
          for (const id of ids) {
            const match = s.matchField(scope, section, id, name, beisen);
            if (!match.values.length) unavailableRecordIds.push(id);
            if (
              match.values.length === 1 &&
              (comparable(key, match.values[0].value) ===
                comparable(key, value) ||
                (/^(start_date|end_date|award_date)$/.test(key) &&
                  /^\d{4}-\d{2}$/.test(value) &&
                  match.values[0].value.startsWith(value + "-")))
            )
              candidateRecordIds.push(id);
          }
          return [
            { label: name, value, candidateRecordIds, unavailableRecordIds },
          ];
        });
      const candidateRecordIds = ids.filter((id) =>
        evidence.every(
          (clue) =>
            clue.candidateRecordIds.includes(id) ||
            clue.unavailableRecordIds.includes(id),
        ),
      );
      return {
        index,
        evidence,
        candidateRecordIds,
        status: evidence.length ? "conflict" : "unbound",
      };
    });
  const primary = primaryAnchors[kind] ?? [];
  const used = new Set<string>();
  for (const row of rows) {
    if (
      row.candidateRecordIds.length !== 1 ||
      !row.evidence.some(
        ({ label, candidateRecordIds }) =>
          primary.includes(resolveField(kind, label).fieldKey ?? "") &&
          candidateRecordIds.includes(row.candidateRecordIds[0]),
      )
    )
      continue;
    const [id] = row.candidateRecordIds;
    if (
      rows.some(
        (other) =>
          other !== row &&
          other.evidence.length &&
          other.candidateRecordIds.includes(id),
      )
    )
      continue;
    row.recordId = id;
    row.status = "matched";
    used.add(id);
  }
  const previous = s.db
    .prepare(
      "select token,record from repeatable_binding_tokens where task=? and url=? and section=?",
    )
    .all(task, url, section);
  const blank = rows.filter((row) => row.status === "unbound");
  for (const row of blank) {
    const tokens = new Set(
      fields
        .filter((field) => field.index === row.index)
        .map((field) => field.token),
    );
    const matching = [
      ...new Set(
        previous
          .filter((binding) => tokens.has(String(binding.token)))
          .map((binding) => String(binding.record)),
      ),
    ];
    if (matching.length !== 1) continue;
    const [id] = matching;
    if (
      !ids.includes(id) ||
      used.has(id) ||
      rows.some(
        (other) =>
          other.status === "conflict" && other.candidateRecordIds.includes(id),
      )
    )
      continue;
    row.recordId = id;
    row.status = "inferred";
    used.add(id);
  }
  const potentialDuplicates = new Map<string, string[]>();
  if (kind === "campus" || (moka && primary.length)) {
    const identityKeys =
      kind === "campus" || kind === "employment"
        ? ["organization", "role", "start_date", "end_date"]
        : anchors[kind];
    const mandatoryKeys =
      kind === "campus" ? ["organization", "role"] : primary;
    const values = (id: string, key: string) =>
      s.profile.lookup(id, key).map(({ value }) => comparable(key, value));
    for (const id of ids) {
      const duplicateIds = ids.filter((peer) => {
        if (peer === id) return false;
        return identityKeys.every((key) => {
          const left = values(id, key),
            right = values(peer, key);
          return mandatoryKeys.includes(key)
            ? left.some((value) => right.includes(value))
            : !left.length ||
                !right.length ||
                left.some((value) => right.includes(value));
        });
      });
      if (duplicateIds.length) potentialDuplicates.set(id, duplicateIds);
    }
  }
  const unmatched = rows.filter((row) => !row.recordId);
  const remaining = ids.filter((id) => !used.has(id));
  const singleBlank =
    unmatched.length === 1 &&
    unmatched[0].status === "unbound" &&
    fields
      .filter((field) => field.index === unmatched[0].index)
      .every((field) => field.value === null || field.value === "");
  if (
    unmatched.length === 1 &&
    unmatched[0].status === "unbound" &&
    ((remaining.length === 1 && (!moka || singleBlank)) ||
      (canAdd &&
        rows.length === 1 &&
        singleBlank &&
        remaining.length > 0 &&
        !potentialDuplicates.has(remaining[0])))
  ) {
    unmatched[0].recordId = remaining[0];
    unmatched[0].status = "inferred";
    used.add(remaining[0]);
  }
  const skipped = new Set(
    s.db
      .prepare(
        "select record from repeatable_skip_rows where task=? and section=?",
      )
      .all(task, section)
      .map((row) => String(row.record)),
  );
  return {
    section,
    rows,
    canAdd,
    candidates: ids.map((recordId) => ({
      recordId,
      ...(skipped.has(recordId) &&
        !used.has(recordId) && { skipped: true as const }),
      ...(potentialDuplicates.has(recordId) && {
        conflictingRecordIds: potentialDuplicates.get(recordId),
      }),
      fields: (anchors[kind] ?? [])
        .map((fieldKey) => ({
          fieldKey,
          values: s
            .matchField(scope, section, recordId, fieldKey, beisen)
            .values.map(({ value }) => value),
        }))
        .filter(({ values }) => values.length),
      ...(beisen &&
        kind === "family" && {
          supplementalRecordIds: familySupplements(s, recordId),
        }),
      status: used.has(recordId)
        ? "bound"
        : potentialDuplicates.has(recordId) || rows.some((row) => !row.recordId)
          ? "uncertain"
          : "missing",
    })),
  };
}

export async function discoverAdds(page: Page) {
  const controls = await page.evaluate(() => {
    const buttons = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button,[role="button"],.form-root a,.form-root span,.form-root [class*="add"]',
      ),
    ).filter(
      (el) =>
        el.checkVisibility() &&
        !el.closest(':disabled,[aria-disabled="true"],[aria-hidden="true"]'),
    );
    const result: {
      section: string;
      heading?: string;
      token: string;
      moka: boolean;
    }[] = [];
    for (const el of buttons) {
      const title = (el.getAttribute("aria-label") || el.innerText).trim();
      const named = /^(?:添加|新增)\s*(.+)$/.exec(title);
      const scope =
        el.closest("fieldset,section,[role=group]") || el.parentElement;
      const mokaBlock = el.closest('[data-nav-id^="block-"]');
      const mokaTitle = el.closest('[class*="blockTitle-"]');
      const moka = !!(
        (mokaTitle && mokaTitle.closest('[class*="apply-blocks-"]')) ||
        (mokaBlock &&
          (mokaBlock.closest('[class*="apply-blocks-"]') ||
            mokaBlock.querySelector('[class*="blockTitle-"]')))
      );
      if (
        !moka &&
        el.querySelector('button,[role="button"],a,span,[class*="add"]')
      )
        continue;
      if (moka && !el.matches('button,[role="button"]')) continue;
      const heading =
        (moka &&
          (mokaTitle || mokaBlock?.querySelector('[class*="blockTitle-"]'))
            ?.querySelector('[class*="text-"]')
            ?.textContent?.trim()) ||
        scope
          ?.querySelector(":scope > legend,:scope > h2,:scope > h3,:scope > h4")
          ?.textContent?.trim() ||
        scope?.getAttribute("aria-label");
      // A generic 添加 button carries no section identity without a heading.
      const section =
        named?.[1] || (/^(?:\+\s*)?(添加|新增|Add)$/i.test(title) && heading);
      if (!section) continue;
      const token =
        crypto.randomUUID?.() || Math.random().toString(36).slice(2);
      el.setAttribute("data-fj-add", token);
      result.push({ section, heading: heading || undefined, token, moka });
    }
    return result;
  });
  const result = new Map<string, Locator[]>();
  for (const { section: label, heading, token, moka } of controls) {
    if (!repeatable(label, moka)) continue;
    const section =
      heading && kindFor(heading) === kindFor(label) ? heading : label;
    const entries = result.get(section) ?? [];
    entries.push(page.locator(`[data-fj-add="${token}"]`));
    result.set(section, entries);
  }
  return result;
}
