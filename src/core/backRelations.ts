import { rowsOf } from './database';
import { displayTitle } from './model';
import type { PageId, PageMeta, PropDef, PropValue, WorkspaceState } from './model';

// a two-way relation: a relation property to another database's rows with a property there that points back,
// each kept with the other's id in backProp. a row linked on one side shows up on the other by itself

const titlesOf = (value: PropValue | undefined): string[] =>
  Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : [];

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// the two-way relation properties of a row's database, each with the property on the other side
function twoWayProps(
  state: WorkspaceState,
  row: PageMeta,
): Array<{ prop: PropDef; target: PageId; back: PropDef }> {
  const database = row.parentId ? state.pages[row.parentId]?.database : undefined;
  if (!database) return [];
  return database.properties.flatMap((prop) => {
    if (prop.type !== 'relation' || !prop.relation || !prop.backProp) return [];
    const back = state.pages[prop.relation]?.database?.properties.find(
      (candidate) => candidate.id === prop.backProp && candidate.type === 'relation',
    );
    return back ? [{ prop, target: prop.relation, back }] : [];
  });
}

// what the other side of a row's two-way relations has to change to after the row's links changed: rows newly
// linked get the row's name added, rows unlinked have it taken off
export function backRelationUpdates(
  prior: WorkspaceState,
  next: WorkspaceState,
  rowIds: Iterable<PageId>,
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const changes = new Map<PageId, Record<string, PropValue>>();
  for (const id of rowIds) {
    const row = next.pages[id];
    if (!row || row.trashedAt !== null) continue;
    const name = displayTitle(row);
    for (const { prop, target, back } of twoWayProps(next, row)) {
      const before = titlesOf(prior.pages[id]?.properties[prop.id]);
      const after = titlesOf(row.properties[prop.id]);
      const added = after.filter((title) => !before.some((other) => same(other, title)));
      const removed = before.filter((title) => !after.some((other) => same(other, title)));
      if (!added.length && !removed.length) continue;
      for (const other of rowsOf(next, target)) {
        if (other.id === id && target === row.parentId && back.id === prop.id) continue;
        const title = displayTitle(other);
        const adds = added.some((wanted) => same(wanted, title));
        const takes = removed.some((wanted) => same(wanted, title));
        if (!adds && !takes) continue;
        const pending = changes.get(other.id) ?? {};
        const current = titlesOf(pending[back.id] ?? other.properties[back.id]);
        const has = current.some((item) => same(item, name));
        const updated = adds
          ? has
            ? current
            : [...current, name]
          : current.filter((item) => !same(item, name));
        if (updated.length === current.length && adds === has) continue;
        changes.set(other.id, { ...pending, [back.id]: updated.length ? updated : null });
      }
    }
  }
  return [...changes].map(([id, values]) => ({ id, values }));
}

// when a relation is first made two-way, the rows on the other side are given the links they should already
// have, keeping the ones they had
export function fillBackRelation(
  state: WorkspaceState,
  sourceId: PageId,
  prop: PropDef,
  target: PageId,
  backId: string,
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const sources = rowsOf(state, sourceId);
  return rowsOf(state, target).flatMap((other) => {
    const title = displayTitle(other);
    const pointing = sources
      .filter((row) => titlesOf(row.properties[prop.id]).some((item) => same(item, title)))
      .map(displayTitle);
    if (!pointing.length) return [];
    const current = titlesOf(other.properties[backId]);
    const merged = [...current, ...pointing.filter((name) => !current.some((item) => same(item, name)))];
    return merged.length === current.length ? [] : [{ id: other.id, values: { [backId]: merged } }];
  });
}

// wave30: a relation value is the target row's title, so renaming that
// row left every value naming it dangling — the chip went missing,
// rollup() dropped the row, the two-way back side kept the old name.
// What relation values have to change to after a rename: scoped
// relations follow only rows of their target database, an any-page
// relation follows any page, and neither rewrites while another live
// page in scope still carries the old title, since which row the
// value names is then unknowable. Trashed holders follow too, so a
// restored row's links still land; encrypted holders are never
// rewritten by a plain rename (a locked page is never rewritten).
export function relationRenameUpdates(
  prior: WorkspaceState,
  next: WorkspaceState,
  renamedIds: Iterable<PageId>,
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const changes = new Map<PageId, Record<string, PropValue>>();
  for (const id of renamedIds) {
    const before = prior.pages[id];
    const after = next.pages[id];
    if (!before || !after) continue;
    const oldName = displayTitle(before);
    const newName = displayTitle(after);
    if (oldName === newName) continue;
    for (const holder of Object.values(next.pages)) {
      if (holder.encrypted || !holder.parentId) continue;
      const database = next.pages[holder.parentId]?.database;
      if (!database) continue;
      for (const prop of database.properties) {
        if (prop.type !== 'relation') continue;
        if (prop.relation && before.parentId !== prop.relation) continue;
        const keptByOther = Object.values(next.pages).some(
          (page) =>
            page.id !== id &&
            page.trashedAt === null &&
            (!prop.relation || page.parentId === prop.relation) &&
            same(displayTitle(page), oldName),
        );
        if (keptByOther) continue;
        const pending = changes.get(holder.id) ?? {};
        const current = pending[prop.id] ?? holder.properties[prop.id];
        const titles = titlesOf(current);
        if (!titles.some((title) => same(title, oldName))) continue;
        const mapped = titles.map((title) => (same(title, oldName) ? newName : title));
        const deduped = mapped.filter(
          (title, index) => !mapped.some((other, at) => at < index && same(other, title)),
        );
        const value: PropValue =
          typeof current === 'string' ? (deduped[0] ?? null) : deduped.length ? deduped : null;
        if (JSON.stringify(value) === JSON.stringify(current ?? null)) continue;
        changes.set(holder.id, { ...pending, [prop.id]: value });
      }
    }
  }
  return [...changes].map(([id, values]) => ({ id, values }));
}
