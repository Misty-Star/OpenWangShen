import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";

type Value = string | string[] | null;

export type SnapshotField = {
  id: string;
  label: string;
  type: string;
  required: boolean;
  status: "gap" | "filled" | "empty" | "unreadable";
  value: Value;
  access: "editable" | "locked" | "synthetic" | "read_only";
  fieldKey?: string;
  entity?: string;
};

type PageFields = {
  jobAdId?: string;
  jobHeading?: { title: string; code: string };
  url: string;
  step: string;
  sections: {
    section: string;
    rows: { index: number; fields: SnapshotField[] }[];
  }[];
};

export type FieldSnapshot = PageFields & { revision: string };

type Edit = { id: string; expectedOldValue: string | null; newValue: string };
type QueuedEdit = Edit & {
  revision: string;
  step: string;
  started?: boolean;
};
type EditResult = {
  status: "applied" | "rejected";
  reason?: string;
  value?: Value;
};

function setup(s: Store) {
  s.db.exec(`
    create table if not exists page_field_snapshots(
      task text primary key, payload text not null
    );
    create table if not exists archived_page_field_snapshots(
      task text not null, step text not null, payload text not null,
      primary key(task,step)
    );
    create table if not exists page_field_edits(
      job text primary key, task text not null, payload text not null, result text
    );
  `);
}

export function getFieldSnapshot(s: Store, task: string): FieldSnapshot | null {
  setup(s);
  const row = s.db
    .prepare("select payload from page_field_snapshots where task=?")
    .get(task);
  return row ? JSON.parse(String(row.payload)) : null;
}

export function saveFieldSnapshot(s: Store, task: string, page: PageFields) {
  const previous = getFieldSnapshot(s, task);
  if (previous) {
    const { revision, ...previousPage } = previous;
    if (JSON.stringify(previousPage) === JSON.stringify(page)) return revision;
  }
  const revision = randomUUID();
  s.db
    .prepare(
      `
    insert into page_field_snapshots(task,payload) values(?,?)
    on conflict(task) do update set payload=excluded.payload
  `,
    )
    .run(task, JSON.stringify({ ...page, revision }));
  return revision;
}

export function archiveFieldSnapshot(s: Store, task: string) {
  const snapshot = getFieldSnapshot(s, task);
  if (!snapshot) return;
  s.db
    .prepare(
      `
    insert into archived_page_field_snapshots(task,step,payload) values(?,?,?)
    on conflict(task,step) do update set payload=excluded.payload
  `,
    )
    .run(task, snapshot.step, JSON.stringify(snapshot));
}

export function getTaskFactSnapshots(s: Store, task: string): FieldSnapshot[] {
  const latest = getFieldSnapshot(s, task);
  return [
    ...s.db
      .prepare(
        "select step,payload from archived_page_field_snapshots where task=? order by rowid",
      )
      .all(task)
      .filter((row) => row.step !== latest?.step)
      .map((row) => JSON.parse(String(row.payload)) as FieldSnapshot),
    ...(latest ? [latest] : []),
  ];
}

export function rejectTaskFieldEdits(s: Store, task: string, reason: string) {
  setup(s);
  s.db
    .prepare(
      "update page_field_edits set result=? where task=? and result is null",
    )
    .run(JSON.stringify({ status: "rejected", reason }), task);
}

export function queueFieldEdits(
  s: Store,
  task: string,
  revision: string,
  edits: Edit[],
) {
  setup(s);
  const queue = () => {
    const snapshot = getFieldSnapshot(s, task);
    if (!snapshot || snapshot.revision !== revision)
      throw Error("字段快照版本已过期，请重新读取字段");
    if (!Array.isArray(edits) || !edits.length)
      throw Error("需要提供待修改字段");
    const fields = new Map(
      snapshot.sections.flatMap(({ rows }) =>
        rows.flatMap(({ fields }) =>
          fields.map((field) => [field.id, field] as const),
        ),
      ),
    );
    const seen = new Set<string>();
    const insert = s.db.prepare(
      "insert into page_field_edits(job,task,payload) values(?,?,?)",
    );
    return edits.map((edit) => {
      const field = fields.get(edit?.id);
      if (
        !field ||
        field.access !== "editable" ||
        seen.has(edit.id) ||
        field.value !== edit.expectedOldValue ||
        typeof edit.newValue !== "string" ||
        !edit.newValue.trim() ||
        edit.newValue === edit.expectedOldValue
      )
        throw Error("字段不可修改，或旧值、新值无效");
      seen.add(edit.id);
      const job = randomUUID();
      const { id, expectedOldValue, newValue } = edit;
      insert.run(
        job,
        task,
        JSON.stringify({
          id,
          expectedOldValue,
          newValue,
          revision,
          step: snapshot.step,
        }),
      );
      return { job, id, status: "queued" };
    });
  };
  return s.db.isTransaction ? queue() : s.profile.transaction(queue);
}

export function getPendingFieldEdits(
  s: Store,
  task: string,
): (QueuedEdit & { job: string })[] {
  setup(s);
  return s.db
    .prepare(
      "select job,payload from page_field_edits where task=? and result is null order by rowid",
    )
    .all(task)
    .map(({ job, payload }) => ({ ...JSON.parse(String(payload)), job }));
}

export function startFieldEdit(s: Store, job: string) {
  s.db
    .prepare(
      `
    update page_field_edits set payload=json_set(payload,'$.started',json('true'))
    where job=? and result is null
  `,
    )
    .run(job);
}

export function finishFieldEdit(s: Store, job: string, result: EditResult) {
  const finish = () => {
    const row = s.db
      .prepare(
        `
      update page_field_edits set result=? where job=? and result is null
      returning task,payload
    `,
      )
      .get(JSON.stringify(result), job);
    if (row && result.status === "applied") {
      const edit: QueuedEdit = JSON.parse(String(row.payload));
      s.db
        .prepare("insert or replace into answers values(?,?,?)")
        .run(
          String(row.task),
          edit.id,
          JSON.stringify({ value: result.value }),
        );
    }
  };
  if (s.db.isTransaction) finish();
  else s.profile.transaction(finish);
}

export function getFieldEditResults(s: Store, task: string) {
  setup(s);
  return s.db
    .prepare(
      "select job,payload,result from page_field_edits where task=? order by rowid",
    )
    .all(task)
    .map(({ job, payload, result }) => ({
      job,
      id: JSON.parse(String(payload)).id,
      ...(result ? JSON.parse(String(result)) : { status: "queued" }),
    }));
}
