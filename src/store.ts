import { Applications } from "./applications.ts";
import { DatabaseSync } from "node:sqlite";
import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { Profile } from "./profile.ts";
import {
  fieldKey,
  kindFor,
  group,
  label,
  norm,
  resolveField,
  type FieldDefinition,
} from "./fields.ts";
export { norm, group, label } from "./fields.ts";
import { familySupplements } from "./repeatable-records.ts";
import { platformRuleScope } from "./moka-navigation.ts";
import { migrateFacts, upgradeProfile } from "./profile-migration.ts";
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export interface FieldMatch {
  fieldKey?: string;
  valueType?: FieldDefinition["valueType"];
  values: { value: string }[];
  reasonCode?:
    | "field_unrecognized"
    | "field_ambiguous"
    | "record_unbound"
    | "value_missing"
    | "value_conflict";
}
export class Store {
  db: DatabaseSync;
  profile: Profile;
  applications: Applications;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`pragma busy_timeout=5000; pragma journal_mode=WAL;
 create table if not exists facts(section text,entity text,label text,value text, unique(section,entity,label,value));
 create table if not exists origins(source text,digest text,rownum integer,metadata text,fact integer,unique(source,digest,rownum));
 create table if not exists docs(id text primary key,path text,page integer,body text);
 create table if not exists tasks(id text primary key,url text,state text,result text);
 create table if not exists answers(task text,field text,payload text,primary key(task,field));
 create table if not exists rules(origin text,section text,entity text,label text,kind text,target text,primary key(origin,section,entity,label));
 create table if not exists field_mappings(origin text,section text,label text,target text,primary key(origin,section,label));
 create table if not exists files(path text primary key);
 create table if not exists default_attachments(role text primary key,path text not null);`);
    this.profile = new Profile(this.db);
    upgradeProfile(this.profile);
    this.applications = new Applications(this.profile);
  }
  records(section: string, beisen: boolean) {
    const canonical = this.profile
      .list(kindFor(section))
      .filter((row) => {
        if (
          section === "实习经历" &&
          !this.profile
            .lookup(String(row.id), "employment_type")
            .some((v) => ["实习", "internship"].includes(v.value))
        )
          return false;
        if (!beisen) return true;
        const old = this.db
          .prepare("select section,entity from legacy_records where record=?")
          .all(row.id);
        return (
          !old.length ||
          old.some((item) => {
            try {
              const parts = JSON.parse(String(item.entity));
              return (
                parts?.[2] !== item.section ||
                ["通用材料", "北森"].includes(parts[0])
              );
            } catch {
              return true;
            }
          })
        );
      })
      .map((row) => String(row.id));
    const alternatives: Record<string, string> = {
      项目经历: "项目经验",
      获奖情况: "奖励荣誉",
      专业技能: "技能",
      技能: "专业技能",
    };
    for (const source of [section, alternatives[section]].filter(Boolean)) {
      const records = this.db
        .prepare(
          "select entity from facts f where section=? and not exists (select 1 from legacy_records l where l.section=f.section and l.entity=f.entity) group by entity order by min(rowid)",
        )
        .all(source)
        .map((row) => String(row.entity))
        .filter((entity) => {
          if (!beisen || !entity.startsWith("[")) return true;
          let identity;
          try {
            identity = JSON.parse(entity);
          } catch {
            return true;
          }
          // CSV source identities carry the section in slot 3. Merged education identities do not.
          return (
            identity?.[2] !== source ||
            ["通用材料", "北森"].includes(identity[0])
          );
        });
      if (records.length)
        return { section: source, records: [...canonical, ...records] };
    }
    return { section, records: canonical };
  }
  matchField(
    origin: string,
    section: string,
    entity: string,
    name: string,
    beisen = false,
  ): FieldMatch {
    section = group(section);
    const key = label(name);
    const alias = this.db
      .prepare("select record from legacy_records where section=? and entity=?")
      .get(section, entity);
    if (alias) entity = String(alias.record);
    const record = this.db
      .prepare("select kind,archived from records where id=?")
      .get(entity);
    const kind = kindFor(section);
    const platformOrigin = platformRuleScope(origin);
    const lookupRule = this.db.prepare(
      "select kind,target from rules where origin=? and section=? and entity=? and label=?",
    );
    const lookupMapping = this.db.prepare(
      "select target from field_mappings where origin=? and section=? and label=?",
    );
    const rule =
      lookupRule.get(origin, section, entity, key) ??
      (platformOrigin
        ? lookupRule.get(platformOrigin, section, entity, key)
        : undefined);
    const mapping =
      rule ??
      lookupMapping.get(origin, section, key) ??
      (platformOrigin
        ? lookupMapping.get(platformOrigin, section, key)
        : undefined);
    const requested =
      mapping && mapping.kind !== "preference" ? String(mapping.target) : name;
    const definition = resolveField(kind, requested);
    const result: FieldMatch = { values: [] };
    if (definition.fieldKey) {
      result.fieldKey = definition.fieldKey;
      result.valueType = definition.valueType;
    }
    if (record && (record.archived || record.kind !== kind))
      return { ...result, reasonCode: "record_unbound" };
    if (rule?.kind === "preference")
      return { ...result, values: [{ value: String(rule.target) }] };
    if (definition.ambiguous && !mapping)
      return { ...result, reasonCode: "field_ambiguous" };

    const target = definition.fieldKey ?? requested;
    let bound = Boolean(record);
    const values = new Set<string>();
    if (record) {
      // Imported custom labels use CSV spelling normalization. records apply also
      // accepts an exact custom key (e.g. mixed case), so check both spellings.
      const keys =
        definition.fieldKey || mapping ? [target] : [...new Set([target, key])];
      const entities =
        beisen && kind === "family"
          ? [entity, ...familySupplements(this, entity)]
          : [entity];
      for (const id of entities)
        for (const storageKey of keys)
          for (const fact of this.profile.lookup(id, storageKey)) {
            values.add(fact.value);
            result.fieldKey ??= storageKey;
          }
    } else {
      const facts = this.db
        .prepare("select label,value from facts where section=? and entity=?")
        .all(section, entity);
      bound = facts.length > 0;
      for (const fact of facts) {
        const stored = String(fact.label);
        if (
          fieldKey(kind, stored) === target ||
          (!definition.fieldKey && stored === label(requested))
        ) {
          values.add(String(fact.value));
          result.fieldKey ??= stored;
        }
      }
    }
    if (mapping) result.fieldKey ??= target;
    if (!values.size && kind === "skill" && !definition.fieldKey && !mapping) {
      const wantedParts = new Set(
        [requested, ...requested.split(/[/、|]/)].map(norm).filter(Boolean),
      );
      for (const row of this.profile.list("skill")) {
        const names = this.profile.lookup(String(row.id), "name");
        if (names.some(({ value }) => wantedParts.has(norm(value)))) {
          for (const lvl of this.profile.lookup(String(row.id), "level")) {
            values.add(lvl.value);
            result.fieldKey ??= "level";
          }
        }
      }
    }
    result.values = [...values].map((value) => ({ value }));
    if (values.size > 1) result.reasonCode = "value_conflict";
    else if (!values.size) {
      if (!result.fieldKey) result.reasonCode = "field_unrecognized";
      else if (
        !bound &&
        [
          "employment",
          "education",
          "project",
          "award",
          "skill",
          "certificate",
        ].includes(kind)
      )
        result.reasonCode = "record_unbound";
      else result.reasonCode = "value_missing";
    }
    return result;
  }
  lookup(origin: string, section: string, entity: string, name: string) {
    return this.matchField(origin, section, entity, name).values;
  }
  import(csv: string, source: string) {
    const rows = parse(csv, {
      bom: true,
      columns: true,
      skip_empty_lines: true,
    }) as Record<string, string>[];
    if (
      !rows.length ||
      ["平台", "模块", "字段", "内容", "来源", "条目序号"].some(
        (k) => !(k in rows[0]),
      )
    )
      throw Error("无效的职悟空 CSV");
    const digest = hash(csv),
      ident = (r: Record<string, string>) =>
        JSON.stringify([r.平台, r.来源, group(r.模块), r.条目序号]);
    const edu = new Map<string, Map<string, Set<string>>>();
    for (const r of rows.filter(
      (r) => group(r.模块) === "教育经历" && r.条目序号 && r.内容.trim(),
    )) {
      const fields = edu.get(ident(r)) ?? new Map(),
        key = label(r.字段),
        values = fields.get(key) ?? new Set();
      values.add(r.内容.trim());
      fields.set(key, values);
      edu.set(ident(r), fields);
    }
    let added = 0,
      empty = 0;
    this.db.exec("begin immediate");
    try {
      for (const [i, r] of rows.entries()) {
        const section = group(r.模块),
          key = label(r.字段),
          value = r.内容.trim();
        let entity = r.条目序号 ? ident(r) : "";
        const fields = edu.get(entity);
        if (fields) {
          // These raw CSV identity components predate the canonical schema.
          // Keeping their spelling makes re-imports reuse existing source rows.
          const identity = ["学校", "学历", "开始时间", "结束时间"].map((k) =>
            fields.get(k),
          );
          if (identity.every((v) => v?.size === 1))
            entity = JSON.stringify(identity.map((v) => [...v!][0]));
        }
        let fact = null;
        if (value) {
          added += Number(
            this.db
              .prepare("insert or ignore into facts values(?,?,?,?)")
              .run(section, entity, key, value).changes,
          );
          fact = this.db
            .prepare(
              "select rowid from facts where section=? and entity=? and label=? and value=?",
            )
            .get(section, entity, key, value)!.rowid;
        } else empty++;
        const { 内容, ...metadata } = r;
        this.db
          .prepare("insert or ignore into origins values(?,?,?,?,?)")
          .run(source, digest, i + 2, JSON.stringify(metadata), fact);
      }
      migrateFacts(this.profile);
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
    const conflicts = Number(
      this.db
        .prepare(
          "select count(*) n from (select 1 from facts group by section,entity,label having count(*)>1)",
        )
        .get()!.n,
    );
    return { rows: rows.length, added, empty, conflicts };
  }
}
