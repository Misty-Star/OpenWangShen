import { fieldKey, kindFor, Profile, encode, schema } from "./profile.ts";

// Called inside the upgrade/import transaction. Retain raw CSV facts and origins for audit.
export function migrateFacts(profile: Profile) {
  const db = profile.db;
  const groups = db
    .prepare(
      "select section,entity from facts group by section,entity order by min(rowid)",
    )
    .all();
  const groupFacts = db.prepare(
    "select rowid as id,label,value from facts where section=? and entity=? order by rowid",
  );
  const identities = new Map<string, Map<string, number>>();
  function identity(section: string, facts: Record<string, any>[]) {
    if (kindFor(section) !== "employment") return;
    const values = (key: string) => [
      ...new Set(
        facts
          .filter((f) => fieldKey("employment", f.label) === key)
          .map((f) => f.value),
      ),
    ];
    const names = values("organization"),
      starts = values("start_date");
    if (names.length === 1 && starts.length === 1)
      return JSON.stringify([names[0], starts[0]]);
  }
  const items = groups.map((g) => {
    const section = String(g.section),
      entity = String(g.entity);
    const facts = groupFacts.all(section, entity);
    const signature = identity(section, facts);
    if (signature) {
      const counts = identities.get(signature) ?? new Map();
      counts.set(section, (counts.get(section) ?? 0) + 1);
      identities.set(signature, counts);
    }
    return { section, entity, facts, signature };
  });
  const peers = new Map<string, string>();
  // Preserve established identities even when a new CSV inserts an earlier counterpart.
  for (const item of items) {
    const old = db
      .prepare("select record from legacy_records where section=? and entity=?")
      .get(item.section, item.entity);
    if (old && item.signature) peers.set(item.signature, String(old.record));
  }
  for (const { section, entity, facts, signature } of items) {
    const kind = kindFor(section);
    let id = db
      .prepare("select record from legacy_records where section=? and entity=?")
      .get(section, entity)?.record;
    if (!id) {
      const counts = signature && identities.get(signature);
      const crossMatch =
        counts &&
        counts.size === 2 &&
        [...counts.values()].every((n) => n === 1);
      id = (crossMatch && peers.get(signature!)) || profile.create(kind);
      db.prepare("insert into legacy_records values(?,?,?)").run(
        section,
        entity,
        id,
      );
    }
    if (signature) peers.set(signature, String(id));
    if (section === "实习经历")
      profile.write(
        String(id),
        "employment_type",
        JSON.stringify("实习"),
        undefined,
      );
    for (const fact of facts) {
      const key = fieldKey(kind, String(fact.label));
      const json = encode(key, fact.value);
      profile.write(String(id), key, json, undefined);
      const origins = db
        .prepare("select * from origins where fact=?")
        .all(fact.id);
      for (const o of origins) {
        let passage = String(o.digest);
        if (
          o.source !== "material" ||
          !db.prepare("select 1 from docs where id=?").get(passage)
        ) {
          const source = profile.source(
            "csv",
            String(o.source),
            String(o.digest),
          );
          passage = profile.passage(
            source,
            Number(o.rownum),
            String(o.source),
            Number(o.rownum),
            String(fact.value),
          );
        }
        profile.write(String(id), key, json, passage);
      }
    }
    // Keep previously learned field aliases/preferences usable after the entity ID changes.
    db.prepare(
      "insert or ignore into rules select origin,section,?,label,kind,target from rules where section=? and entity=?",
    ).run(id, section, entity);
  }
}
// Merge historical aliases within one record, preserving conflicting values and citations.
function migrateFieldKeys(profile: Profile) {
  const db = profile.db;
  const rows = db
    .prepare(
      `select v.*, r.kind from field_values v join records r on v.record=r.id order by v.id`,
    )
    .all();
  for (const row of rows) {
    const key = fieldKey(String(row.kind), String(row.key));
    if (key === row.key) continue;
    const valueJson = encode(key, JSON.parse(String(row.value_json)));
    const same = db
      .prepare(
        "select id,status from field_values where record=? and key=? and value_json=?",
      )
      .get(row.record, key, valueJson);
    const id = same?.id ?? row.id;
    const states = [same?.status, row.status];
    let status = states.includes("candidate") ? "candidate" : "superseded";
    if (states.includes("current")) {
      const other = db
        .prepare(
          "select 1 from field_values where record=? and key=? and status='current' and id<>?",
        )
        .get(row.record, key, id);
      status = other ? "candidate" : "current";
    }
    if (same) {
      db.prepare(
        "insert or ignore into value_evidence select ?,passage from value_evidence where value_id=?",
      ).run(id, row.id);
      db.prepare("delete from value_evidence where value_id=?").run(row.id);
      db.prepare("delete from field_values where id=?").run(row.id);
    }
    db.prepare(
      "update field_values set key=?,value_json=?,status=? where id=?",
    ).run(key, valueJson, status, id);
  }
}
export function upgradeProfile(profile: Profile) {
  profile.transaction(() => {
    const version = Number(
      profile.db.prepare("pragma user_version").get()?.user_version,
    );
    if (version >= 5) return;
    const rows = profile.db
      .prepare("select id,kind,sort_order from records order by rowid")
      .all();
    for (const row of rows) {
      const rawKind = String(row.kind);
      const kind = kindFor(rawKind);
      if (Object.hasOwn(schema, kind) && kind !== rawKind) {
        const primarySection = schema[kind].sections[0];
        if (rawKind !== primarySection) {
          const maxOrder = Number(
            profile.db
              .prepare(
                "select coalesce(max(sort_order),0) m from records where kind in (?,?)",
              )
              .get(kind, primarySection)?.m ?? 0,
          );
          profile.db
            .prepare("update records set kind=?,sort_order=? where id=?")
            .run(kind, maxOrder + 1, row.id);
        } else {
          profile.db
            .prepare("update records set kind=? where id=?")
            .run(kind, row.id);
        }
      }
    }
    if (version < 1) {
      for (const doc of profile.db
        .prepare("select * from docs order by rowid")
        .all()) {
        const source = profile.source("document", String(doc.path), "legacy");
        profile.passage(
          source,
          Number(doc.page),
          String(doc.path),
          Number(doc.page),
          String(doc.body),
          String(doc.id),
        );
      }
      migrateFacts(profile);
    }
    migrateFieldKeys(profile);
    profile.db.exec("pragma user_version=5");
  });
}
