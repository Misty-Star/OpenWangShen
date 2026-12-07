import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  descriptor,
  fieldKey,
  fieldLabel,
  kindFor,
  labelsFor,
} from "./fields.ts";
export { schema, fieldKey, fieldLabel, kindFor } from "./fields.ts";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    object(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
}
function required(s: unknown, message: string) {
  if (typeof s !== "string" || !s.trim()) throw Error("无效的" + message);
  return s.trim();
}
function object(x: unknown): x is Record<string, any> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}
export function display(value: unknown) {
  return object(value) ? "至今" : String(value);
}
export function encode(key: string, value: unknown) {
  if (
    key === "end_date" &&
    (value === "至今" ||
      (object(value) &&
        Object.keys(value).length === 1 &&
        value.ongoing === true))
  )
    return JSON.stringify({ ongoing: true });
  return JSON.stringify(required(value, "字段值"));
}
export class Profile {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`pragma foreign_keys=on;
      create table if not exists records(id text primary key,kind text not null,sort_order integer not null, archived integer not null default 0);
      create unique index if not exists one_person on records(kind) where kind='person' and archived=0;
      create table if not exists field_values(id integer primary key,record text not null references records(id),key text not null,value_json text not null,status text not null check(status in ('current','candidate','superseded')),unique(record,key,value_json));
      create unique index if not exists current_field on field_values(record,key) where status='current';
      create table if not exists sources(id text primary key,kind text not null,name text not null,digest text not null);
      create table if not exists source_passages(source text not null references sources(id),passage text not null references docs(id),position integer not null,primary key(source,passage));
      create table if not exists value_evidence(value_id integer not null references field_values(id),passage text not null references docs(id),primary key(value_id,passage));
      create table if not exists record_extractions(digest text, occurrence integer, record text references records(id), primary key(digest,occurrence));
      create table if not exists record_requests(id text primary key,digest text not null,result text not null);
      create table if not exists legacy_records(section text,entity text,record text not null references records(id), primary key(section,entity));
      create table if not exists row_bindings(task text,url text,section text,slot integer,record text references records(id),primary key(task,url,section,slot));`);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("begin immediate");
    try {
      const result = fn();
      this.db.exec("commit");
      return result;
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }
  source(kind: string, name: string, version: string) {
    const id = digest(JSON.stringify([kind, name, version]));
    this.db
      .prepare("insert or ignore into sources values(?,?,?,?)")
      .run(id, kind, name, version);
    return id;
  }
  passage(
    source: string,
    position: number,
    path: string,
    page: number,
    body: string,
    id = digest(JSON.stringify([source, position, body])),
  ) {
    this.db
      .prepare("insert or ignore into docs values(?,?,?,?)")
      .run(id, path, page, body);
    this.db
      .prepare("insert or ignore into source_passages values(?,?,?)")
      .run(source, id, position);
    return id;
  }
  passages(id: string) {
    if (!this.db.prepare("select 1 from sources where id=?").get(id))
      throw Error("未知材料");
    return this.db
      .prepare(
        "select d.* from source_passages p join docs d on d.id=p.passage where source=? order by position",
      )
      .all(id);
  }
  create(kind: string) {
    if (kind === "person") {
      const person = this.list(kind)[0];
      if (person) return String(person.id);
    }
    const id = randomUUID();
    this.db
      .prepare(
        "insert into records(id,kind,sort_order) select ?,?,coalesce(max(sort_order),0)+1 from records where kind=?",
      )
      .run(id, kind, kind);
    return id;
  }
  list(kind?: string) {
    return this.db
      .prepare(
        "select id,kind,sort_order from records where archived=0 and (? is null or kind=?) order by kind,sort_order,rowid",
      )
      .all(kind ?? null, kind ?? null);
  }
  get(id: string) {
    const row = this.db
      .prepare(
        "select id,kind,sort_order from records where id=? and archived=0",
      )
      .get(id);
    if (!row) throw Error("未知档案条目");
    return row;
  }
  show(id: string) {
    const row = this.get(id);
    const values = this.db
      .prepare(
        "select id,key,value_json,status from field_values where record=? order by id",
      )
      .all(id)
      .map((v) => ({
        id: v.id,
        key: String(v.key),
        value: JSON.parse(String(v.value_json)),
        status: v.status,
        evidence: this.db
          .prepare(
            "select e.passage,p.source,s.kind,s.name,d.page,d.body from value_evidence e join docs d on d.id=e.passage join source_passages p on p.passage=d.id join sources s on s.id=p.source where value_id=? order by s.rowid,p.position",
          )
          .all(v.id),
      }));
    const conflicts = [
      ...new Set(
        values.filter((v) => v.status === "candidate").map((v) => v.key),
      ),
    ];
    return {
      ...row,
      fields: Object.fromEntries(
        values
          .filter((v) => v.status === "current" && !conflicts.includes(v.key))
          .map((v) => [v.key, v.value]),
      ),
      conflicts,
      values,
    };
  }
  delete(id: string) {
    this.get(id);
    this.db.prepare("update records set archived=1 where id=?").run(id);
    return { deleted: id };
  }
  write(
    record: string,
    key: string,
    json: string,
    passage: string | undefined,
    confirm = false,
  ) {
    const prior = this.db
      .prepare(
        "select id,status from field_values where record=? and key=? and value_json=?",
      )
      .get(record, key, json);
    if (confirm) {
      this.db
        .prepare(
          "update field_values set status='superseded' where record=? and key=? and value_json<>?",
        )
        .run(record, key, json);
    }
    const current = this.db
      .prepare(
        "select 1 from field_values where record=? and key=? and status<>'superseded'",
      )
      .get(record, key);
    const state = confirm || !current ? "current" : "candidate";
    let id = prior?.id;
    if (id === undefined) {
      id = this.db
        .prepare(
          "insert into field_values(record,key,value_json,status) values(?,?,?,?)",
        )
        .run(record, key, json, state).lastInsertRowid;
    } else if (confirm) {
      this.db
        .prepare("update field_values set status='current' where id=?")
        .run(id);
    }
    if (passage)
      this.db
        .prepare("insert or ignore into value_evidence values(?,?)")
        .run(id, passage);
  }
  apply(input: any) {
    const requestId = required(input?.requestId, "requestId");
    if (!Array.isArray(input.records) || !input.records.length)
      throw Error("需要非空 records 数组");
    const fingerprint = digest(stableJson(input.records));
    return this.transaction(() => {
      const prev = this.db
        .prepare("select * from record_requests where id=?")
        .get(requestId);
      if (prev) {
        if (prev.digest !== fingerprint)
          throw Error("无效的 requestId：已用于不同内容");
        return JSON.parse(String(prev.result));
      }
      const ids: string[] = [];
      const occurrences = new Map<string, number>();
      for (const record of input.records) {
        if (
          !object(record) ||
          !object(record.fields) ||
          !Object.keys(record.fields).length
        )
          throw Error("需要非空 fields 对象");
        const existing =
          record.id === undefined
            ? undefined
            : this.get(required(record.id, "记录 ID"));
        const kind = existing
          ? String(existing.kind)
          : kindFor(required(record.kind, "记录类型"));
        if (
          existing &&
          record.kind !== undefined &&
          kindFor(record.kind) !== kind
        )
          throw Error("无效的记录类型变更");
        if (
          !existing &&
          !descriptor(kind) &&
          !/^[\p{Script=Han}][\p{Script=Han}\w（）() -]*$/u.test(kind)
        )
          throw Error("未知记录类型，请查看 records schema");
        // Only reuse a creation from exactly the same cited extraction. A shared
        // company name alone cannot identify two different periods of employment.
        const cited =
          !existing &&
          Object.values(record.fields).every(
            (f) => object(f) && typeof f.passage === "string",
          );
        const signature = cited
          ? digest(stableJson([kind, record.fields]))
          : undefined;
        const occurrence = occurrences.get(signature ?? "") ?? 0;
        const prior =
          signature &&
          this.db
            .prepare(
              "select record from record_extractions where digest=? and occurrence=?",
            )
            .get(signature, occurrence);
        const id = existing
          ? String(existing.id)
          : prior
            ? String(this.get(String(prior.record)).id)
            : this.create(kind);
        if (signature) {
          occurrences.set(signature, occurrence + 1);
          if (!prior)
            this.db
              .prepare("insert into record_extractions values(?,?,?)")
              .run(signature, occurrence, id);
        }
        if (record.sort_order !== undefined) {
          if (!Number.isSafeInteger(record.sort_order) || record.sort_order < 0)
            throw Error("无效的 sort_order");
          this.db
            .prepare("update records set sort_order=? where id=?")
            .run(record.sort_order, id);
        }
        for (const [name, field] of Object.entries(record.fields)) {
          const key = fieldKey(kind, required(name, "字段键"));
          if (
            !object(field) ||
            Boolean(field.passage) === Boolean(field.confirmation)
          )
            throw Error("需要 passage 或 confirmation");
          const json = encode(key, field.value);
          const value = display(JSON.parse(json));
          let passage = field.passage;
          if (field.confirmation) {
            const body = required(field.confirmation, "确认原文");
            const source = this.source("user", "用户确认", digest(body));
            passage = this.passage(source, 0, "用户确认", 1, body);
          } else {
            const doc = this.db
              .prepare("select body from docs where id=?")
              .get(required(passage, "片段 ID"));
            if (!doc || !String(doc.body).includes(value))
              throw Error("事实需要来源原文支持");
          }
          this.write(id, key, json, passage, Boolean(field.confirmation));
        }
        ids.push(id);
      }
      const result = { ids };
      this.db
        .prepare("insert into record_requests values(?,?,?)")
        .run(requestId, fingerprint, JSON.stringify(result));
      return result;
    });
  }
  lookup(id: string, key: string) {
    // Conflicting evidence must surface as a gap, including after an earlier value was selected.
    return this.db
      .prepare(
        "select value_json from field_values where record=? and key=? and status<>'superseded'",
      )
      .all(id, key)
      .map((v) => ({ value: display(JSON.parse(String(v.value_json))) }));
  }
  search(query: string) {
    const rows = this.db
      .prepare(
        "select -v.id as id,r.kind,r.id as entity,v.key,v.value_json from records r join field_values v on r.id=v.record where r.archived=0 and v.status<>'superseded' order by v.id",
      )
      .all();
    return rows
      .flatMap((r) => {
        const kind = String(r.kind),
          key = String(r.key),
          section = descriptor(kind)?.sections[0] ?? kind,
          label = fieldLabel(kind, key);
        const names = [
          ...(descriptor(kind)?.sections ?? [kind]),
          ...labelsFor(kind, key),
          key,
          label,
        ];
        return names.some((s) => s.includes(query))
          ? [
              {
                id: r.id,
                section,
                entity: r.entity,
                label,
                value: display(JSON.parse(String(r.value_json))),
              },
            ]
          : [];
      })
      .slice(0, 50);
  }
}
