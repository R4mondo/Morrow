import type { Command } from '../../../core/commands';
import { convertValue, newOption, optionsFromValues, rowsOf } from '../../../core/database';
import type {
  DatabaseDef,
  PageId,
  PropDef,
  PropType,
  PropValue,
  SelectOption,
  ViewDef,
} from '../../../core/model';
import { adoptRows } from '../../../core/properties';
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

export function updateProp(dbId: PageId, propId: string, change: (prop: PropDef) => PropDef): void {
  updateDatabase(dbId, (database) => ({
    ...database,
    properties: database.properties.map((prop) => (prop.id === propId ? change(prop) : prop)),
  }));
}

export function updateView(dbId: PageId, viewId: string, change: (view: ViewDef) => ViewDef): void {
  updateDatabase(dbId, (database) => ({
    ...database,
    views: database.views.map((view) => (view.id === viewId ? change(view) : view)),
  }));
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
