import type { Command } from '../../../core/commands';
import { convertValue, newOption, optionsFromValues, rowsOf } from '../../../core/database';
import type {
  DatabaseDef,
  DocNode,
  PageId,
  PropDef,
  PropType,
  PropValue,
  SelectOption,
  ViewDef,
} from '../../../core/model';
import { renameFormulaReferences } from '../../../core/formula';
import { adoptRows } from '../../../core/properties';
import { viewName } from '../../i18n/labels';
import { newId } from '../../platform/files';
import { getSession, getState, run, runAll } from '../../workspace';

export function databaseOf(id: PageId): DatabaseDef | null {
  return getState().pages[id]?.database ?? null;
}

// every change to a database's properties and views goes through here as one step. rows whose frontmatter
// has a key named like a property, such as one just added, get that value in it
export function updateDatabase(
  id: PageId,
  change: (database: DatabaseDef) => DatabaseDef,
  addKeys: string[] = [],
  // schema writes to other databases that belong to the same step,
  // such as unlinking the other side of a two-way pair (wave78)
  extra: Command[] = [],
): boolean {
  const current = databaseOf(id);
  if (!current) return false;
  // wave42: a row that could not be read is left out of adoption
  // instead of poisoning the batch — the session guard refuses the
  // whole runAll, so one locked row whose retained frontmatter
  // matched the changed property used to block the database change
  // itself, while the same change after a reload (locked rows load
  // with no frontmatter) went through. Its frontmatter stays put
  // and is adopted when the row is read again, and its values never
  // teach the schema options or column types meanwhile (the wave34
  // applySync / wave41 fill rule, applied at this one choke point
  // so no caller can forget to pass a skip set)
  const unreadable = getSession().unreadable;
  const rows = rowsOf(getState(), id).filter((row) => !unreadable.has(row.id));
  const adopted = adoptRows(change(current), rows, newId, addKeys);
  const now = Date.now();
  return runAll([
    { type: 'database.set', id, database: adopted.database, now },
    ...adopted.rows.map((row): Command => ({
      type: 'page.setFields',
      id: row.id,
      properties: row.properties,
      extra: row.extra,
      now,
    })),
    ...extra,
  ]).ok;
}

// turns frontmatter keys the rows already have into columns, with a type that fits their values
export function addColumnsFromPages(id: PageId, keys: string[]): boolean {
  return updateDatabase(id, (database) => database, keys);
}

const stripBackProp = (item: PropDef): PropDef => {
  const { backProp: _old, ...rest } = item;
  return rest;
};

// changing a property's type converts every row's value in the same
// batch as the schema change; converting to a select kind learns the
// options from the values the rows already hold. wave76: this used to
// build that batch from every row in PropertySettings, bypassing
// updateDatabase's wave42 choke point — a locked-in-session row's
// retained value taught the shared schema new options, and its
// page.setProperties poisoned the batch so the schema change and
// every readable conversion were refused whole. Unreadable rows are
// filtered once here and that one set feeds both the options source
// and the command targets; the locked row keeps its old value in
// place, the wave42 rule
export function changePropType(dbId: PageId, propId: string, type: PropType): boolean {
  const database = databaseOf(dbId);
  const prop = database?.properties.find((item) => item.id === propId);
  if (!database || !prop) return false;
  if (type === prop.type) return true;
  const unreadable = getSession().unreadable;
  const rows = rowsOf(getState(), dbId).filter((row) => !unreadable.has(row.id));
  const options =
    type === 'select' || type === 'multiSelect'
      ? prop.type === 'select' || prop.type === 'multiSelect'
        ? prop.options
        : optionsFromValues(
            prop,
            rows.map((row) => row.properties[prop.id] ?? null),
            newId,
          )
      : [];
  const next: PropDef = { ...prop, type, options };
  const now = Date.now();
  // wave77: normalizeProp strips this prop's own type-specific
  // fields (relation/backProp/formula/notify/wrap) when the new
  // type does not carry them, but nothing unlinked the other side
  // of a two-way pair — its backProp kept pointing at a prop that
  // is no longer a relation, its TwoWay switch still read on,
  // edits there synced nowhere, and changing this prop back to
  // relation revived the pairing from that side alone, unlinking
  // there reaching into the fresh any-page relation. Ending a
  // pairing unlinks the back side, the RelationTarget/TwoWay
  // rule, in this same batch; an unreadable target database is
  // left alone rather than poisoning the type change (its
  // database.set would be refused whole), the wave76 rule
  const endingPair =
    prop.type === 'relation' && type !== 'relation' && prop.relation && prop.backProp
      ? { target: prop.relation, backId: prop.backProp }
      : null;
  const targetDb =
    endingPair && endingPair.target !== dbId && !unreadable.has(endingPair.target)
      ? databaseOf(endingPair.target)
      : null;
  const unlink: Command[] =
    endingPair &&
    targetDb?.properties.some((item) => item.id === endingPair.backId && item.backProp === prop.id)
      ? [
          {
            type: 'database.set',
            id: endingPair.target,
            now,
            database: {
              ...targetDb,
              properties: targetDb.properties.map((item) =>
                item.id === endingPair.backId ? stripBackProp(item) : item,
              ),
            },
          },
        ]
      : [];
  return runAll([
    {
      type: 'database.set',
      id: dbId,
      now,
      database: {
        ...database,
        properties: database.properties.map((item) =>
          item.id === prop.id
            ? next
            : endingPair && endingPair.target === dbId && item.id === endingPair.backId
              ? stripBackProp(item)
              : item,
        ),
      },
    },
    ...unlink,
    ...rows.map<Command>((row) => ({
      type: 'page.setProperties',
      id: row.id,
      now,
      values: { [prop.id]: convertValue(prop, next, row.properties[prop.id] ?? null) },
    })),
  ]).ok;
}

// deleting a property also takes it out of every view and
// automation that used it. wave78: it used to leave the other
// side of a two-way pair pointing back at a prop that no longer
// exists — its TwoWay switch still read on, edits there synced
// nowhere (the wave77 change-type hole on the delete path) — and
// it rebuilt the database from properties and views alone,
// wiping automations, uniqueNames and titleName. Ending a
// pairing unlinks the other side in this same batch, whichever
// side is deleted and even when only that side still carries the
// pointer; a side repointed at another prop is left alone, and
// an unreadable database is skipped rather than poisoning the
// delete, the wave76/77 rule
export function deleteProp(dbId: PageId, propId: string): boolean {
  if (!databaseOf(dbId)?.properties.some((item) => item.id === propId)) return false;
  const unreadable = getSession().unreadable;
  const now = Date.now();
  const unlink: Command[] = Object.values(getState().pages).flatMap((page): Command[] => {
    if (page.id === dbId || page.kind !== 'database' || !page.database || unreadable.has(page.id)) return [];
    if (!page.database.properties.some((item) => item.backProp === propId && item.relation === dbId))
      return [];
    return [
      {
        type: 'database.set',
        id: page.id,
        now,
        database: {
          ...page.database,
          properties: page.database.properties.map((item) =>
            item.backProp === propId && item.relation === dbId ? stripBackProp(item) : item,
          ),
        },
      },
    ];
  });
  return updateDatabase(
    dbId,
    (current) => ({
      ...current,
      properties: current.properties
        .filter((item) => item.id !== propId)
        .map((item) => (item.backProp === propId && item.relation === dbId ? stripBackProp(item) : item)),
      views: current.views.map((item) => ({
        ...item,
        filters: item.filters.filter((rule) => rule.prop !== propId),
        sorts: item.sorts.filter((sort) => sort.prop !== propId),
        hidden: item.hidden.filter((id) => id !== propId),
        groupBy: item.groupBy === propId ? null : item.groupBy,
        dateProp: item.dateProp === propId ? null : item.dateProp,
        // wave79: the cleanup above missed the view fields added
        // after it — subGroupBy, endProp, dashboard widgets, column
        // widths, column totals and the column order kept pointing
        // at the deleted prop, and a sum tile went on adding up the
        // deleted column's retained row values. Scalar refs null
        // like groupBy/dateProp (a widget tile is the user's layout,
        // only its prop goes); keyed and listed refs drop the entry
        ...(item.subGroupBy !== undefined
          ? { subGroupBy: item.subGroupBy === propId ? null : item.subGroupBy }
          : {}),
        ...(item.endProp !== undefined ? { endProp: item.endProp === propId ? null : item.endProp } : {}),
        ...(item.widgets
          ? {
              widgets: item.widgets.map((widget) =>
                widget.prop === propId ? { ...widget, prop: null } : widget,
              ),
            }
          : {}),
        ...(item.widths
          ? { widths: Object.fromEntries(Object.entries(item.widths).filter(([id]) => id !== propId)) }
          : {}),
        ...(item.totals
          ? { totals: Object.fromEntries(Object.entries(item.totals).filter(([id]) => id !== propId)) }
          : {}),
        ...(item.columns ? { columns: item.columns.filter((id) => id !== propId) } : {}),
      })),
      ...(current.automations
        ? {
            automations: current.automations.filter(
              (item) => item.when.prop !== propId && item.then.prop !== propId,
            ),
          }
        : {}),
    }),
    [],
    unlink,
  );
}

// wave82: formulas and automation formulas find a property by name
// (prop("Price"), rollup("Jobs", "Amount", "sum")), but renaming a
// property only changed the prop itself, so everything naming it
// silently read null from then on — the wave30/31 page-rename hole
// on the property-name side. A rename through this one choke point
// now rewrites the name literals that resolved to this prop in the
// same batch: prop() and a relation's rollup() first argument in
// this database, a self-relation rollup target here, and rollup
// targets in other databases whose relation points at this one. An
// imported duplicate name resolves to its first match, so renaming
// a later twin rewrites nothing; an unreadable other database is
// skipped rather than poisoning the rename, the wave76 rule
export function updateProp(dbId: PageId, propId: string, change: (prop: PropDef) => PropDef): void {
  const database = databaseOf(dbId);
  const before = database?.properties.find((prop) => prop.id === propId);
  const after = before ? change(before) : null;
  const renamed =
    database && before && after && after.name !== before.name
      ? database.properties.find(
          (prop) => prop.name.trim().toLowerCase() === before.name.trim().toLowerCase(),
        )?.id === propId
      : false;
  if (!database || !before || !after || !renamed) {
    updateDatabase(dbId, (current) => ({
      ...current,
      properties: current.properties.map((prop) => (prop.id === propId ? (after ?? change(prop)) : prop)),
    }));
    return;
  }
  const oldName = before.name.trim().toLowerCase();
  const matches = (value: string) => value.trim().toLowerCase() === oldName;
  // in this database a rollup target names a prop here only when
  // the relation it rolls up points back at this database
  const rewriteHere = (source: string) =>
    renameFormulaReferences(source, (fn, index, value) => {
      if (fn === 'prop') return index === 0 && matches(value) ? after.name : null;
      if (index === 0) return before.type === 'relation' && matches(value) ? after.name : null;
      return null;
    });
  const rewriteWithTargets = (source: string, owner: DatabaseDef, ownerId: PageId) => {
    let relationName: string | null = null;
    return renameFormulaReferences(source, (fn, index, value) => {
      if (fn !== 'rollup') return ownerId === dbId && index === 0 && matches(value) ? after.name : null;
      if (index === 0) {
        relationName = value;
        return ownerId === dbId && before.type === 'relation' && matches(value) ? after.name : null;
      }
      if (index !== 1 || !matches(value) || relationName === null) return null;
      const relation = owner.properties.find(
        (prop) =>
          prop.type === 'relation' && prop.name.trim().toLowerCase() === relationName!.trim().toLowerCase(),
      );
      return relation?.relation === dbId ? after.name : null;
    });
  };
  const unreadable = getSession().unreadable;
  const now = Date.now();
  const extra: Command[] = Object.values(getState().pages).flatMap((page): Command[] => {
    if (page.id === dbId || page.kind !== 'database' || !page.database || unreadable.has(page.id)) return [];
    const properties = page.database.properties.map((prop) =>
      prop.formula ? { ...prop, formula: rewriteWithTargets(prop.formula, page.database!, page.id) } : prop,
    );
    if (properties.every((prop, index) => prop.formula === page.database!.properties[index]?.formula))
      return [];
    return [{ type: 'database.set', id: page.id, now, database: { ...page.database, properties } }];
  });
  updateDatabase(
    dbId,
    (current) => ({
      ...current,
      properties: current.properties.map((prop) => {
        const next = prop.id === propId ? after : prop;
        return next.formula ? { ...next, formula: rewriteWithTargets(next.formula, current, dbId) } : next;
      }),
      ...(current.automations
        ? {
            automations: current.automations.map((item) =>
              item.then.formula
                ? { ...item, then: { ...item.then, formula: rewriteHere(item.then.formula) } }
                : item,
            ),
          }
        : {}),
    }),
    [],
    extra,
  );
}

// wave83: an embedded database finds its view by name — the
// pageLink anchor in ![[Database#View]] resolves case-insensitively
// against the view's name and its localized default label, and an
// anchor matching nothing makes the embed silently vanish. Renaming
// a view here, the one rename channel, rewrote none of those
// anchors, so every embed and anchored link to the view dangled —
// the wave82 property-rename hole on the view-name side. A rename
// now rewrites the anchors that resolved to this view alone in the
// same batch; an anchor another view also matches stays, since it
// never unambiguously meant this one. Encrypted hosts are never
// rewritten by a plain rename and unreadable hosts are skipped
// rather than poisoning the batch, the renameLinks/wave76 rules;
// trashed hosts follow so a restored page's embeds still land
export function updateView(dbId: PageId, viewId: string, change: (view: ViewDef) => ViewDef): void {
  const database = databaseOf(dbId);
  const before = database?.views.find((view) => view.id === viewId);
  const after = before ? change(before) : null;
  const namesOf = (view: ViewDef) => [view.name, viewName(view)];
  const renamed =
    before && after ? namesOf(before).some((name, index) => name !== namesOf(after)[index]) : false;
  if (!database || !before || !after || !renamed) {
    updateDatabase(dbId, (current) => ({
      ...current,
      views: current.views.map((view) => (view.id === viewId ? change(view) : view)),
    }));
    return;
  }
  const matches = (view: ViewDef, anchor: string) =>
    namesOf(view).some((name) => name.toLowerCase() === anchor.toLowerCase());
  const nextAnchor = after.name || viewName(after);
  const state = getState();
  const unreadable = getSession().unreadable;
  const now = Date.now();
  const extra: Command[] = Object.entries(state.docs).flatMap(([id, doc]): Command[] => {
    const holder = state.pages[id];
    if (!holder || holder.encrypted || unreadable.has(id)) return [];
    let changed = false;
    const visit = (node: DocNode): DocNode => {
      const anchor = node.attrs?.anchor;
      if (
        node.type === 'pageLink' &&
        node.attrs?.id === dbId &&
        typeof anchor === 'string' &&
        anchor !== '' &&
        anchor !== nextAnchor &&
        matches(before, anchor) &&
        !database.views.some((view) => view.id !== viewId && matches(view, anchor))
      ) {
        changed = true;
        return { ...node, attrs: { ...node.attrs, anchor: nextAnchor } };
      }
      if (!node.content) return node;
      const content = node.content.map(visit);
      return content.some((child, index) => child !== node.content![index]) ? { ...node, content } : node;
    };
    const next = visit(doc);
    return changed ? [{ type: 'page.setDoc', id, doc: next, now }] : [];
  });
  updateDatabase(
    dbId,
    (current) => ({
      ...current,
      views: current.views.map((view) => (view.id === viewId ? after : view)),
    }),
    [],
    extra,
  );
}

export function setValue(rowId: PageId, propId: string, value: PropValue): void {
  run({ type: 'page.setProperties', id: rowId, values: { [propId]: value }, now: Date.now() });
}

export function setValues(updates: Array<{ rowId: PageId; propId: string; value: PropValue }>): boolean {
  if (updates.length === 0) return true;
  const now = Date.now();
  return runAll(
    updates.map(({ rowId, propId, value }): Command => ({
      type: 'page.setProperties',
      id: rowId,
      values: { [propId]: value },
      now,
    })),
  ).ok;
}

// adds an option to a select property and returns it, or the existing one with that name
export function ensureOption(dbId: PageId, propId: string, name: string): SelectOption | null {
  const prop = databaseOf(dbId)?.properties.find((candidate) => candidate.id === propId);
  const clean = name.trim();
  if (!prop || !clean) return null;
  const existing = prop.options.find((option) => option.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  const option = newOption(clean, prop.options.length, newId);
  updateProp(dbId, propId, (current) => ({ ...current, options: [...current.options, option] }));
  return option;
}

export function createRow(dbId: PageId, values: Record<string, PropValue> = {}, title = ''): PageId | null {
  const id = newId();
  const result = run({ type: 'page.create', id, parentId: dbId, now: Date.now(), title, properties: values });
  return result.ok ? id : null;
}
