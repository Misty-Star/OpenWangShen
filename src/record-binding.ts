import type { Store } from "./store.ts";
import { kindFor } from "./fields.ts";
import { recruitingRuleScope } from "./moka-navigation.ts";
type RowField = {
  section: string;
  index: number;
  name: string;
  option: string;
  type: string;
};

// Reserve prefilled rows before assigning any empty row. Matching in DOM order alone
// would let an empty first row consume the identity already present in a later row.
export function bindRows(
  s: Store,
  task: string,
  url: string,
  section: string,
  ids: string[],
  fields: RowField[],
) {
  const kind = kindFor(section);
  const anchors: Record<string, string[]> = {
    employment: ["organization", "start_date"],
    education: ["school", "start_date"],
    project: ["name", "start_date"],
    award: ["name", "award_date"],
    skill: ["name"],
    certificate: ["name"],
    语言能力: ["语言类型"],
  };
  if (
    !Object.hasOwn(anchors, kind) ||
    !ids.length ||
    !ids.every((id) => s.db.prepare("select 1 from records where id=?").get(id))
  )
    return ids;
  const rows = [
    ...new Set(fields.filter((f) => f.section === section).map((f) => f.index)),
  ].sort((a, b) => a - b);
  const used = new Set<string>(),
    assigned = new Map<number, string>();
  const origin = recruitingRuleScope(url);
  const candidatesByLabel = new Map<
    string,
    ReturnType<Store["matchField"]>[]
  >();
  const candidatesFor = (name: string) => {
    const previous = candidatesByLabel.get(name);
    if (previous) return previous;
    const matches = ids.map((id) => s.matchField(origin, section, id, name));
    candidatesByLabel.set(name, matches);
    return matches;
  };
  for (const slot of rows) {
    const clues = fields
      .filter(
        (f) =>
          f.section === section &&
          f.index === slot &&
          ["text", "textarea", "date", "month", "search"].includes(f.type) &&
          f.option.trim(),
      )
      .map((f) => ({
        expected: f.option.trim(),
        candidates: candidatesFor(f.name),
      }))
      .filter(({ candidates }) =>
        candidates.some((match) =>
          anchors[kind].includes(match.fieldKey ?? ""),
        ),
      );
    if (!clues.length) continue;
    const matches = ids.filter((_, index) =>
      clues.every(({ expected, candidates }) => {
        const match = candidates[index];
        return (
          anchors[kind].includes(match.fieldKey ?? "") &&
          match.values.length === 1 &&
          match.values[0].value === expected
        );
      }),
    );
    if (matches.length !== 1 || used.has(matches[0])) return null;
    used.add(matches[0]);
    assigned.set(slot, matches[0]);
  }
  const previous = s.db
    .prepare(
      "select slot,record from row_bindings where task=? and url=? and section=? order by slot",
    )
    .all(task, url, section);
  for (const binding of previous) {
    const slot = Number(binding.slot),
      id = String(binding.record);
    if (
      rows.includes(slot) &&
      !assigned.has(slot) &&
      ids.includes(id) &&
      !used.has(id)
    ) {
      assigned.set(slot, id);
      used.add(id);
    }
  }
  const remaining = ids.filter((id) => !used.has(id));
  s.profile.transaction(() => {
    s.db
      .prepare("delete from row_bindings where task=? and url=? and section=?")
      .run(task, url, section);
    for (const slot of rows) {
      const id = assigned.get(slot) ?? remaining.shift();
      if (!id) continue;
      assigned.set(slot, id);
      s.db
        .prepare("insert into row_bindings values(?,?,?,?,?)")
        .run(task, url, section, slot, id);
    }
  });
  const result: string[] = [];
  for (const [slot, id] of assigned) result[slot] = id;
  return result;
}
