import { descriptor, fieldKey, kindFor, labelsFor, norm } from "./fields.ts";
import { getTaskFactSnapshots, type SnapshotField } from "./page-fields.ts";
import { encode } from "./profile.ts";
import { hash, type Store } from "./store.ts";

type Evidence = {
  kind: string;
  passage?: string;
  name: string;
  body: string;
  page?: number;
};
type Suggestion = {
  id: string;
  revision: string;
  section: string;
  recordId: string;
  fieldId: string;
  fieldKey: string;
  label: string;
  value: string;
  existingValues: string[];
  status: "ready" | "needs_evidence" | "conflict";
  evidence?: Evidence;
};

function prepare(s: Store) {
  s.db.exec(`create table if not exists task_fact_suggestions(
    task text not null, id text not null, revision text not null, proposal text not null,
    accepted integer not null default 0, primary key(task,id))`);
}

function snapshotsFor(s: Store, task: string) {
  if (!s.db.prepare("select 1 from tasks where id=?").get(task))
    throw Error("任务不存在");
  const snapshots = getTaskFactSnapshots(s, task);
  if (!snapshots.length) throw Error("任务尚无字段快照，请先运行 resume");
  return snapshots;
}

// Only objective profile fields are transferable. Employer-specific questions can
// appear inside a personal-information section alongside otherwise reusable data.
const personalExtras =
  /^(出生地|出生地点|籍贯|民族|国籍|政治面貌|学历|学位|所学专业)$/;
const taskOnly =
  /期望|期待|意向|薪[资酬水]|年薪|月薪|到岗|offer|渠道|服从|同意|声明|承诺|验证码|密码/i;

function getEvidence(
  s: Store,
  task: string,
  field: SnapshotField,
  kind: string,
  key: string,
  anchors: string[],
): Evidence | undefined {
  const value = String(field.value);
  const row = s.db
    .prepare("select payload from answers where task=? and field=?")
    .get(task, field.id);
  const answer = row && JSON.parse(String(row.payload));
  if (answer?.value === value) {
    if (
      typeof answer.confirmation === "string" &&
      answer.confirmation.includes(value) &&
      !answer.source
    )
      return { kind: "user", name: "用户确认", body: answer.confirmation };
    if (typeof answer.source === "string" && !answer.confirmation) {
      const cited = s.db
        .prepare(
          `select d.id passage,d.body,d.page,s.kind,s.name from docs d
        join source_passages p on p.passage=d.id join sources s on s.id=p.source
        where d.id=? and instr(d.body,?)>0 limit 1`,
        )
        .get(answer.source, value);
      if (cited) return cited as Evidence;
    }
  }
  // A value by itself (e.g. a month or title) is not evidence for this particular record.
  // For inferred citations require a record identifier and the field/value together.
  const labels = [field.label, ...labelsFor(kind, key)]
    .filter(Boolean)
    .map(norm);
  const cited = s.db
    .prepare(
      `select d.id passage,d.body,d.page,s.kind,s.name from docs d
    join source_passages p on p.passage=d.id join sources s on s.id=p.source
    where s.kind='document' and instr(d.body,?)>0 order by s.rowid,p.position`,
    )
    .iterate(value);
  for (const entry of cited) {
    const statements = String(entry.body)
      .split(/[。！？；;\r\n]/u)
      .map(norm);
    if (
      statements.some(
        (context) =>
          (anchors.some((anchor) => context.includes(norm(anchor))) ||
            (kind === "person" &&
              labels.some((label) =>
                context.startsWith(label + norm(value)),
              ))) &&
          labels.some((label) => context.includes(label + norm(value))),
      )
    )
      return entry as Evidence;
  }
}

type ProfileRecord = ReturnType<Store["profile"]["show"]>;

function proposedFact(
  s: Store,
  task: string,
  revision: string,
  section: string,
  field: SnapshotField,
  byRecord: Map<string, ProfileRecord>,
): Suggestion | undefined {
  if (
    field.status !== "filled" ||
    typeof field.value !== "string" ||
    !field.value.trim() ||
    !field.entity ||
    field.access === "synthetic" ||
    /^(file|password|manual)$/.test(field.type) ||
    taskOnly.test(field.label)
  )
    return;
  let record = byRecord.get(field.entity);
  if (!record) {
    if (
      !s.db
        .prepare("select 1 from records where id=? and archived=0")
        .get(field.entity)
    )
      return;
    record = s.profile.show(field.entity);
    byRecord.set(field.entity, record);
  }
  const kind = String(record.kind);
  if (kind !== kindFor(section || "个人信息")) return;
  const key = field.fieldKey ?? fieldKey(kind, field.label);
  if (
    taskOnly.test(key) ||
    !(
      Object.hasOwn(descriptor(kind)?.fields ?? {}, key) ||
      (kind === "person" && personalExtras.test(key))
    )
  )
    return;
  const existingValues = s.profile
    .lookup(field.entity, key)
    .map((v) => v.value);
  if (existingValues.length === 1 && existingValues[0] === field.value) return;
  const anchors = ["organization", "school", "name"].flatMap((k) =>
    k !== key && typeof record.fields[k] === "string"
      ? [record.fields[k] as string]
      : [],
  );
  const evidence = getEvidence(s, task, field, kind, key, anchors);
  const id = hash(
    JSON.stringify([task, revision, field.entity, field.id, key, field.value]),
  );
  return {
    id,
    revision,
    section,
    recordId: field.entity,
    fieldId: field.id,
    fieldKey: key,
    label: field.label,
    value: field.value,
    existingValues,
    status: existingValues.length
      ? "conflict"
      : evidence
        ? "ready"
        : "needs_evidence",
    evidence,
  };
}

export function suggestFacts(s: Store, task: string) {
  prepare(s);
  return s.profile.transaction(() => {
    const snapshots = snapshotsFor(s, task);
    const suggestions: Suggestion[] = [];
    const reviewVersion = hash(
      JSON.stringify(snapshots.map((snapshot) => snapshot.revision)),
    );
    const byRecord = new Map<string, ProfileRecord>();
    for (const snapshot of snapshots) {
      for (const { section, rows } of snapshot.sections) {
        for (const field of rows.flatMap((row) => row.fields)) {
          const item = proposedFact(
            s,
            task,
            snapshot.revision,
            section,
            field,
            byRecord,
          );
          if (item) suggestions.push(item);
        }
      }
    }
    const insert = s.db
      .prepare(`insert into task_fact_suggestions(task,id,revision,proposal) values(?,?,?,?)
      on conflict(task,id) do update set proposal=excluded.proposal where accepted=0`);
    for (const item of suggestions) {
      if (
        suggestions.some(
          (other) =>
            other.recordId === item.recordId &&
            other.fieldKey === item.fieldKey &&
            other.value !== item.value,
        )
      )
        item.status = "conflict";
      insert.run(task, item.id, reviewVersion, JSON.stringify(item));
    }
    return { task, revision: snapshots.at(-1)!.revision, suggestions };
  });
}

export function acceptFacts(
  s: Store,
  task: string,
  payload: { ids: string[] },
) {
  if (
    !Array.isArray(payload?.ids) ||
    !payload.ids.length ||
    payload.ids.some((id) => typeof id !== "string" || !id) ||
    new Set(payload.ids).size !== payload.ids.length
  )
    throw Error("需要非空且无重复的建议 ids");
  prepare(s);
  return s.profile.transaction(() => {
    const snapshots = snapshotsFor(s, task);
    const reviewVersion = hash(
      JSON.stringify(snapshots.map((snapshot) => snapshot.revision)),
    );
    for (const id of payload.ids) {
      const saved = s.db
        .prepare("select * from task_fact_suggestions where task=? and id=?")
        .get(task, id);
      if (!saved) throw Error("未知材料建议，请先运行 facts suggest");
      if (saved.accepted) continue;
      if (saved.revision !== reviewVersion)
        throw Error("任务快照已变化，请重新生成材料建议");
      const item: Suggestion = JSON.parse(String(saved.proposal));
      const record = s.profile.get(item.recordId);
      const values = s.profile.lookup(item.recordId, item.fieldKey);
      if (
        item.status === "conflict" ||
        values.some((v) => v.value !== item.value)
      )
        throw Error("材料存在冲突，请核对该字段：" + item.label);
      const evidence = item.evidence;
      if (
        !evidence ||
        !evidence.body.includes(item.value) ||
        kindFor(item.section || "个人信息") !== record.kind
      )
        throw Error("材料建议缺少对应来源：" + item.label);
      let passage = evidence.passage;
      if (!passage && evidence.kind === "user") {
        const source = s.profile.source(
          "user",
          "用户确认",
          hash(evidence.body),
        );
        passage = s.profile.passage(source, 0, "用户确认", 1, evidence.body);
      }
      if (
        !passage ||
        !s.db
          .prepare("select 1 from docs where id=? and instr(body,?)>0")
          .get(passage, item.value)
      )
        throw Error("材料建议的来源未能核实：" + item.label);
      s.profile.write(
        item.recordId,
        item.fieldKey,
        encode(item.fieldKey, item.value),
        passage,
      );
      s.db
        .prepare(
          "update task_fact_suggestions set accepted=1 where task=? and id=?",
        )
        .run(task, id);
    }
    return { task, accepted: payload.ids };
  });
}
