import { Store, group, hash, label } from "./store.ts";
import {
  attachmentMatchesAccept,
  validatedAttachmentPaths,
} from "./attachment-paths.ts";
import {
  isMokaUrl,
  platformRuleScope,
  recruitingRuleScope,
} from "./moka-navigation.ts";
import { queueFieldEdits } from "./page-fields.ts";
import { queueAddRows, skipRows } from "./repeatable-records.ts";
import { migrateFacts } from "./profile-migration.ts";
import { display, encode, fieldKey, kindFor } from "./profile.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { extname } from "node:path";
export function indexText(s: Store, path: string, text: string) {
  let count = 0;
  const chunks = text.split("\f");
  s.db.exec("begin immediate");
  try {
    const source = s.profile.source("document", path, hash(text));
    for (const [i, page] of chunks.entries())
      for (const body of page
        .split(/\n\s*\n/)
        .map((x) => x.trim())
        .filter(Boolean)) {
        s.profile.passage(source, count, path, i + 1, body);
        count++;
      }
    if (!count) throw Error("材料没有可检索文字");
    s.db.exec("commit");
    return { id: source, passages: count };
  } catch (e) {
    s.db.exec("rollback");
    throw e;
  }
}
export function addMaterial(s: Store, p: string) {
  const path = realpathSync(p),
    ext = extname(path).toLowerCase();
  if (![".pdf", ".md", ".txt"].includes(ext)) throw Error("支持 PDF、MD、TXT");
  const text =
    ext === ".pdf"
      ? execFileSync("pdftotext", ["-layout", path, "-"], {
          encoding: "utf8",
          maxBuffer: 16000000,
        })
      : readFileSync(path, "utf8");
  return indexText(s, path, text);
}
export function search(s: Store, q: string) {
  if (!q?.trim()) throw Error("请输入关键词");
  return s.db
    .prepare(
      "select d.* from docs d where instr(body,?)>0 and exists(select 1 from source_passages p join sources s on s.id=p.source where p.passage=d.id and s.kind='document') limit 20",
    )
    .all(q);
}
function pendingTask(s: Store, task: string, allowReview = false) {
  const row = s.db
    .prepare("select result,state,url from tasks where id=?")
    .get(task);
  if (
    !row ||
    s.applications.outcome(task) ||
    !(
      ["needs_input", "ready_for_review"].includes(String(row.state)) ||
      (allowReview && row.state === "needs_review")
    )
  )
    throw Error("无效的缺项：任务当前不接受答案");
  return { url: String(row.url), result: JSON.parse(String(row.result)) };
}
function storeGapAnswer(
  s: Store,
  task: string,
  pending: ReturnType<typeof pendingTask>,
  id: string,
  input: any,
  batch: boolean,
) {
  if (
    typeof id !== "string" ||
    !id.trim() ||
    !input ||
    typeof input !== "object"
  )
    throw Error("无效的缺项或答案");
  const matches = pending.result.gaps?.filter((g: any) => g.id === id) ?? [];
  if (matches.length > 1) throw Error("字段 ID 重复，请重新识别表单");
  const gap = matches[0] && { ...matches[0] };
  if (!gap) throw Error("无效的缺项");
  if (gap.manual) throw Error("请在网页中人工完成此控件");
  const origin = recruitingRuleScope(pending.url);
  const savedEntity = gap.entity;
  let a = { ...input, scope: input.scope === undefined ? "task" : input.scope };
  const alias = s.db
    .prepare("select record from legacy_records where section=? and entity=?")
    .get(gap.section, savedEntity);
  if (alias) gap.entity = alias.record;
  if (batch && !["task", "fact"].includes(a.scope))
    throw Error("批量答案仅支持 task 或 fact");
  if (gap.type === "file" && a.scope !== "task")
    throw Error("附件答案只支持 task");
  let target = "";
  if (a.scope === "mapping") {
    const canonical = s.db
      .prepare(
        "select key,value_json from field_values join records on record=records.id where field_values.id=? and record=? and archived=0 and status<>'superseded'",
      )
      .get(-a.factId, gap.entity);
    const fact = canonical
      ? {
          label: canonical.key,
          value: display(JSON.parse(String(canonical.value_json))),
        }
      : s.db
          .prepare(
            "select * from facts where rowid=? and section=? and entity=?",
          )
          .get(a.factId, gap.section, savedEntity);
    if (!fact) throw Error("无效的事实映射");
    target = fieldKey(kindFor(gap.section), String(fact.label));
    a = { ...a, value: fact.value };
  }
  if (gap.type === "file") {
    const paths = validatedAttachmentPaths(s, a.value, gap.multiple === true);
    if (
      isMokaUrl(pending.url) &&
      paths.some((path) => !attachmentMatchesAccept(path, gap.accept))
    )
      throw Error("附件格式不符合网页上传栏要求");
    a.value = Array.isArray(a.value) ? paths : paths[0];
  } else if (
    typeof a.value !== "string" ||
    !a.value.trim() ||
    !["fact", "task", "preference", "mapping"].includes(a.scope)
  )
    throw Error("无效的缺项或答案");
  if (gap.type !== "file" && gap.optionsStatus === "complete") {
    const values =
      gap.type === "picker-multiple"
        ? a.value.split(/[,，、;；]/).map((part: string) => part.trim())
        : gap.type === "select-multiple"
          ? a.value.split(/[,，]/)
          : [a.value];
    if (
      !Array.isArray(gap.options) ||
      values.some((v: string) => !gap.options.includes(v))
    )
      throw Error("答案不在页面的完整选项中：" + gap.label);
  }
  let passage = a.source;
  if (a.scope === "fact") {
    const confirmed = Object.hasOwn(a, "confirmation");
    if (confirmed === Object.hasOwn(a, "source"))
      throw Error("事实需要来源片段或用户确认原话，两者只能提供其一");
    if (confirmed) {
      if (
        typeof a.confirmation !== "string" ||
        !a.confirmation.includes(a.value)
      )
        throw Error("确认原话需要包含字段值");
      const source = s.profile.source("user", "用户确认", hash(a.confirmation));
      passage = s.profile.passage(source, 0, "用户确认", 1, a.confirmation);
    } else if (
      typeof passage !== "string" ||
      !String(
        s.db.prepare("select body from docs where id=?").get(passage)?.body ??
          "",
      ).includes(a.value)
    )
      throw Error("事实需要来源原文支持");
  }
  if (a.scope === "preference" && a.confirmed !== true)
    throw Error("偏好需要本人确认");
  const record = s.db
    .prepare("select id,kind,archived from records where id=?")
    .get(gap.entity);
  if (record?.archived) throw Error("无效的已删除条目");
  if (
    a.scope === "fact" &&
    ((!record &&
      (batch || (!savedEntity && kindFor(gap.section) !== "person"))) ||
      (record && record.kind !== kindFor(gap.section)))
  )
    throw Error("缺项未绑定到明确的档案条目，请使用 task 答案或核对记录");
  if (a.scope === "fact") {
    const match = s.matchField(origin, gap.section, gap.entity, gap.label);
    if (match.reasonCode === "field_ambiguous")
      throw Error("字段有多种可能含义，请先确认字段映射或使用任务答案");
    target = match.fieldKey ?? fieldKey(kindFor(gap.section), label(gap.label));
  }
  if (a.scope === "fact" && record) {
    s.profile.write(
      String(record.id),
      target,
      encode(target, a.value),
      passage,
      a.confirmation !== undefined,
    );
  } else if (a.scope === "fact") {
    s.db
      .prepare("insert or ignore into facts values(?,?,?,?)")
      .run(gap.section, gap.entity, target, a.value);
    const fact = s.db
      .prepare(
        "select rowid from facts where section=? and entity=? and label=? and value=?",
      )
      .get(gap.section, gap.entity, target, a.value)!;
    s.db
      .prepare("insert or ignore into origins values(?,?,?,?,?)")
      .run(
        "material",
        passage,
        Number(fact.rowid),
        JSON.stringify({ task, id }),
        fact.rowid,
      );
    migrateFacts(s.profile);
    gap.entity = s.db
      .prepare("select record from legacy_records where section=? and entity=?")
      .get(gap.section, savedEntity)!.record;
    if (a.confirmation !== undefined) {
      s.profile.write(
        String(gap.entity),
        target,
        encode(target, a.value),
        passage,
        true,
      );
    }
  }
  const platformOrigin = a.shared === false ? null : platformRuleScope(origin);
  if (a.scope === "mapping") {
    const saveMapping = s.db.prepare(
      "insert or replace into field_mappings(origin,section,label,target) values(?,?,?,?)",
    );
    saveMapping.run(origin, group(gap.section), label(gap.label), target);
    if (platformOrigin)
      saveMapping.run(
        platformOrigin,
        group(gap.section),
        label(gap.label),
        target,
      );
    // A mapping explicitly confirmed on this row replaces its older override.
    s.db
      .prepare(
        "delete from rules where origin=? and section=? and entity in (?,?) and label=?",
      )
      .run(origin, gap.section, savedEntity, gap.entity, label(gap.label));
  }
  if (a.scope === "preference") {
    const saveRule = s.db.prepare(
      "insert or replace into rules values(?,?,?,?,?,?)",
    );
    saveRule.run(
      origin,
      gap.section,
      gap.entity,
      label(gap.label),
      a.scope,
      a.value,
    );
    if (platformOrigin)
      saveRule.run(
        platformOrigin,
        gap.section,
        gap.entity,
        label(gap.label),
        a.scope,
        a.value,
      );
  }
  s.db
    .prepare("insert or replace into answers values(?,?,?)")
    .run(task, id, JSON.stringify(a));
  if (savedEntity !== gap.entity) {
    const canonicalId = hash(JSON.stringify([id, gap.entity])).slice(0, 24);
    s.db
      .prepare("insert or replace into answers values(?,?,?)")
      .run(task, canonicalId, JSON.stringify(a));
  }
  return { resolved: id };
}

export function resolveGap(s: Store, task: string, id: string, a: any) {
  return s.profile.transaction(() =>
    storeGapAnswer(s, task, pendingTask(s, task), id, a, false),
  );
}

export function resolveGapsForResume(
  s: Store,
  task: string,
  payload: any,
): boolean {
  const actions = ["answers", "edits", "addRows", "skipRows"] as const;
  if (
    !payload ||
    typeof payload !== "object" ||
    !actions.some((key) => key in payload)
  )
    throw Error("需要非空 answers、edits、addRows 或 skipRows 数组");
  for (const key of actions)
    if (
      key in payload &&
      (!Array.isArray(payload[key]) || !payload[key].length)
    )
      throw Error("需要非空 " + key + " 数组");
  return s.profile.transaction(() => {
    if (s.applications.outcome(task)) return false;
    const pending = pendingTask(s, task, !payload.answers);
    const seen = new Set<string>();
    for (const [index, answer] of (payload.answers ?? []).entries()) {
      const id = answer?.id;
      if (typeof id !== "string" || !id.trim())
        throw Error(`无效的答案：第 ${index + 1} 项缺少字段 ID`);
      if (seen.has(id)) throw Error("无效的答案：字段 ID 重复：" + id);
      seen.add(id);
      try {
        storeGapAnswer(s, task, pending, id, answer, true);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "无法保存答案";
        throw Error(`无效的答案（${id}）：${reason}`, { cause: error });
      }
    }
    if (payload.edits) {
      if (payload.edits.some((edit: any) => seen.has(edit?.id)))
        throw Error("无效的请求：同一字段不能同时出现在 answers 和 edits");
      queueFieldEdits(s, task, payload.revision, payload.edits);
    }
    if (payload.skipRows) {
      const additions = new Set(
        (payload.addRows ?? []).map((row: any) =>
          JSON.stringify([row?.section, row?.recordId]),
        ),
      );
      if (
        payload.skipRows.some((row: any) =>
          additions.has(JSON.stringify([row?.section, row?.recordId])),
        )
      )
        throw Error("无效的请求：同一记录不能同时新增和跳过");
      skipRows(s, task, payload.skipRows, pending.result.recordDifferences);
    }
    if (payload.addRows)
      queueAddRows(s, task, payload.addRows, pending.result.recordDifferences);
    s.db
      .prepare("update tasks set state='running',result=? where id=?")
      .run(JSON.stringify({ state: "running" }), task);
    return pending.result.closed === true;
  });
}
