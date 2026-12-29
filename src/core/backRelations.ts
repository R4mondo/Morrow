import { rowsOf } from './database';
import { childrenOf } from './tree';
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
  options: { trashedRows?: boolean | ReadonlySet<PageId> } = {},
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const changes = new Map<PageId, Record<string, PropValue>>();
  for (const id of rowIds) {
    const row = next.pages[id];
    // wave35: a property write on a trashed row (undo, snapshot
    // restore) still moves the other side, the way a rename already
    // rewrites trashed holders; only an inserted trashed row stays
    // unlinked until it is restored
    const trashedOk =
      options.trashedRows === true || (options.trashedRows instanceof Set && options.trashedRows.has(id));
    if (!row || (row.trashedAt !== null && !trashedOk)) continue;
    const name = displayTitle(row);
    // wave34: a batch can rename the row or its target alongside the
    // link change. The added/removed titles were written against the
    // titles before the batch, and the back side may still carry the
    // row's old name, so both spellings match — unless another live
    // row still carries the old title, when the value is ambiguous
    // and only the current title is meant (the wave30 guard)
    const priorName = prior.pages[id] ? displayTitle(prior.pages[id]) : name;
    const priorNameKept =
      !same(priorName, name) &&
      Object.values(next.pages).some(
        (page) =>
          page.id !== id &&
          page.parentId === row.parentId &&
          page.trashedAt === null &&
          same(displayTitle(page), priorName),
      );
    const names = same(priorName, name) || priorNameKept ? [name] : [name, priorName];
    for (const { prop, target, back } of twoWayProps(next, row)) {
      const before = titlesOf(prior.pages[id]?.properties[prop.id]);
      const after = titlesOf(row.properties[prop.id]);
      const added = after.filter((title) => !before.some((other) => same(other, title)));
      const removed = before.filter((title) => !after.some((other) => same(other, title)));
      if (!added.length && !removed.length) continue;
      // wave35: the other side follows even while trashed, so a link
      // made or removed in the meantime is already right when it is
      // restored instead of resurrecting the stale back value
      const targets = childrenOf(next.pages, target, true);
      // each target's batch titles: its current title, plus the
      // title it carried before the batch unless another live row
      // still carries that one, when the value is ambiguous and
      // only the current title is meant (the wave30 guard; a
      // trashed keeper does not block, the way the rename sync's
      // keptByOther is live-only — wave38)
      const batchTitles = new Map(
        targets.map((page) => {
          const title = displayTitle(page);
          const priorTitle = prior.pages[page.id] ? displayTitle(prior.pages[page.id]) : title;
          const priorTitleKept =
            !same(priorTitle, title) &&
            targets.some(
              (other) =>
                other.id !== page.id && other.trashedAt === null && same(displayTitle(other), priorTitle),
            );
          return [
            page.id,
            same(priorTitle, title) || priorTitleKept ? [title] : [title, priorTitle],
          ] as const;
        }),
      );
      for (const other of targets) {
        if (other.id === id && target === row.parentId && back.id === prop.id) continue;
        const titles = batchTitles.get(other.id)!;
        // wave37/38: attribution is per title. A title names this
        // row when it is one of its batch titles — except that a
        // trashed row is left alone for a title a live row carries
        // in this batch, current or prior: the live row is the one
        // the value names. So a batch that renames a trashed row
        // onto a live twin's title while switching the link from
        // the prior title to the new one unlinks the trashed row:
        // the added title never named it, the removed one did
        const namesThis = (wanted: string) =>
          titles.some((candidate) => same(wanted, candidate)) &&
          !(
            other.trashedAt !== null &&
            targets.some(
              (page) =>
                page.id !== other.id &&
                page.trashedAt === null &&
                batchTitles.get(page.id)!.some((candidate) => same(wanted, candidate)),
            )
          );
        const addedNamed = added.filter(namesThis);
        const removedNamed = removed.filter(namesThis);
        let adds = addedNamed.length > 0;
        const takes = removedNamed.length > 0;
        if (!adds && !takes) continue;
        // wave38: a live renamed row switched away from the same
        // way — every added title is also carried by another row
        // while a removed title is this row's alone — is unlinked
        // too, so the same final forward value does not leave it
        // linked or not depending on the starting set. With no
        // other row carrying the added title the switch is just
        // following the rename and the link stays
        if (adds && takes) {
          const shared = (wanted: string) =>
            targets.some(
              (page) =>
                page.id !== other.id &&
                batchTitles.get(page.id)!.some((candidate) => same(wanted, candidate)),
            );
          if (addedNamed.every(shared) && removedNamed.some((wanted) => !shared(wanted))) adds = false;
        }
        const pending = changes.get(other.id) ?? {};
        // a pending null is a deliberate emptying earlier in this
        // batch, not an absence to fall through to the stored value
        const current = titlesOf(
          Object.hasOwn(pending, back.id) ? pending[back.id] : other.properties[back.id],
        );
        const has = current.some((item) => names.some((candidate) => same(item, candidate)));
        const updated = adds
          ? has
            ? current
            : [...current, name]
          : current.filter((item) => !names.some((candidate) => same(item, candidate)));
        if (updated.length === current.length && adds === has) continue;
        changes.set(other.id, { ...pending, [back.id]: updated.length ? updated : null });
      }
    }
  }
  return [...changes].map(([id, values]) => ({ id, values }));
}

// wave35: a row that arrives under a title relation values already
// name — restored from the trash, created, renamed to it, moved into
// the database, inserted — resolves on the forward side at once, so
// the missing back entries are filled in, and its own forward links
// reach the other side the same way. Add-only, keeping what is there
// (like fillBackRelation): a value naming a title two live rows carry
// is ambiguous and reconciles neither.
export function reconcileBackRelations(
  state: WorkspaceState,
  rowIds: Iterable<PageId>,
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const changes = new Map<PageId, Record<string, PropValue>>();
  const add = (page: PageMeta, propId: string, title: string) => {
    const pending = changes.get(page.id) ?? {};
    const current = titlesOf(pending[propId] ?? page.properties[propId]);
    if (current.some((item) => same(item, title))) return;
    changes.set(page.id, { ...pending, [propId]: [...current, title] });
  };
  for (const id of rowIds) {
    const row = state.pages[id];
    if (!row || row.trashedAt !== null || !row.parentId) continue;
    const name = displayTitle(row);
    const nameUnique = !rowsOf(state, row.parentId).some(
      (page) => page.id !== id && same(displayTitle(page), name),
    );
    for (const { prop, target, back } of twoWayProps(state, row)) {
      const targets = rowsOf(state, target);
      const titleUnique = (page: PageMeta) =>
        !targets.some((other) => other.id !== page.id && same(displayTitle(other), displayTitle(page)));
      const forward = titlesOf(row.properties[prop.id]);
      for (const other of targets) {
        // wave39: a self link in a two-property pair (blocks/
        // blockedBy) has a second side to fill, the way a direct
        // edit already fills it; only the symmetric same-property
        // pair has none
        if ((other.id === id && back.id === prop.id) || !titleUnique(other)) continue;
        if (forward.some((title) => same(title, displayTitle(other)))) add(other, back.id, name);
        if (
          nameUnique &&
          titlesOf(other.properties[back.id]).some((title) => same(title, name)) &&
          !forward.some((title) => same(title, displayTitle(other)))
        )
          add(row, prop.id, displayTitle(other));
      }
    }
  }
  return [...changes].map(([id, values]) => ({ id, values }));
}

// when a relation is first made two-way, the rows on the other side are given the links they should already
// have, keeping the ones they had. wave41: a target row that could not
// be read is skipped instead of poisoning the fill batch — the session
// guard refuses the whole executeAll, so one locked target used to
// leave every readable target unfilled too (the wave34 applySync rule)
export function fillBackRelation(
  state: WorkspaceState,
  sourceId: PageId,
  prop: PropDef,
  target: PageId,
  backId: string,
  skip?: ReadonlySet<PageId>,
): Array<{ id: PageId; values: Record<string, PropValue> }> {
  const sources = rowsOf(state, sourceId);
  return rowsOf(state, target).flatMap((other) => {
    if (skip?.has(other.id)) return [];
    const title = displayTitle(other);
    const pointing = sources
      .filter((row) => titlesOf(row.properties[prop.id]).some((item) => same(item, title)))
      .map(displayTitle)
      // wave40: twin source rows carry one folded title between
      // them, the way a direct edit and reconcile already dedupe
      .filter((name, index, names) => !names.some((other, at) => at < index && same(other, name)));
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
        const current = Object.hasOwn(pending, prop.id) ? pending[prop.id] : holder.properties[prop.id];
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
