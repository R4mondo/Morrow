// wave82 (kimi26): formulas find other properties by name with
// prop("Name") (wave79 uncertain②, the delete-and-revive side stays
// undecided), but renaming a property rewrote nothing that pointed
// at it by name: updateProp only changed the prop itself, so every
// formula and automation formula naming it silently read null from
// then on — the page-rename hole wave30/31 closed for relation and
// wiki references, on the property-name side. Names are unique per
// database (the settings panel refuses a duplicate or reserved
// name), so a rename has exactly one referent to follow, except an
// imported duplicate where the formula resolved to the first match.
import { describe, expect, it } from 'vitest';
import { updateProp } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { formulaResult } from '../core/database';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageId, PageMeta, PropDef, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const dbPage = (id: string, properties: PropDef[], extra: Partial<DatabaseDef> = {}) =>
  newPageMeta({
    id,
    parentId: null,
    title: id,
    kind: 'database',
    database: { properties, views: [], ...extra },
  });
const row = (id: string, parentId: string, properties: Record<string, PropValue> = {}) =>
  newPageMeta({ id, parentId, title: id, properties });

async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((page) => [page.id, emptyDoc()])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: () => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}

const databaseOf = (id: string) => getState().pages[id]!.database!;
const propOf = (dbId: string, propId: string) =>
  databaseOf(dbId).properties.find((item) => item.id === propId)!;
const rename = (dbId: string, propId: string, name: string) =>
  updateProp(dbId, propId, (current) => ({ ...current, name }));
const resultOf = (dbId: string, rowId: string, propId: string) =>
  formulaResult(getState().pages[rowId]!, propOf(dbId, propId), databaseOf(dbId));

const price: PropDef = { id: 'price', name: 'Price', type: 'number', options: [] };
const total = (formula: string): PropDef => ({
  id: 'total',
  name: 'Total',
  type: 'formula',
  options: [],
  formula,
});

describe('wave82 property rename follows name-bound formulas', () => {
  it('A1 a formula naming the renamed prop keeps its value', async () => {
    await open([dbPage('tasks', [price, total('prop("Price") * 2')]), row('r1', 'tasks', { price: 10 })]);
    expect(resultOf('tasks', 'r1', 'total').value).toBe(20);
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'total').formula).toBe('prop("Cost") * 2');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(20);
  });

  it('A2 quote styles, spacing and case follow; literals and notes do not', async () => {
    const formula = `prop( ' price ' ) + prop("PRICE") + length("prop(\\"Price\\")") /* prop("Price") */`;
    await open([dbPage('tasks', [price, total(formula)]), row('r1', 'tasks', { price: 3 })]);
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'total').formula).toBe(
      `prop( 'Cost' ) + prop("Cost") + length("prop(\\"Price\\")") /* prop("Price") */`,
    );
    expect(resultOf('tasks', 'r1', 'total').value).toBe(3 + 3 + 13);
  });

  it('A3 an automation formula naming the renamed prop follows', async () => {
    await open([
      dbPage('tasks', [price, { id: 'fee', name: 'Fee', type: 'number', options: [] }], {
        automations: [
          {
            id: 'a1',
            when: { prop: 'price', value: 10 },
            then: { prop: 'fee', value: null, formula: 'prop("Price") / 10' },
          },
        ],
      }),
      row('r1', 'tasks', { price: 10 }),
    ]);
    rename('tasks', 'price', 'Cost');
    expect(databaseOf('tasks').automations?.[0]?.then.formula).toBe('prop("Cost") / 10');
  });

  it('A4 renaming a relation follows rollup first arguments, here and from other databases', async () => {
    const jobs: PropDef = {
      id: 'jobs',
      name: 'Jobs',
      type: 'relation',
      options: [],
      relation: 'other',
    };
    await open([
      dbPage('tasks', [jobs, total('rollup("Jobs", "Amount", "sum")')]),
      dbPage('other', [{ id: 'amount', name: 'Amount', type: 'number', options: [] }]),
      dbPage('reports', [
        { id: 'link', name: 'Link', type: 'relation', options: [], relation: 'tasks' },
        {
          id: 'sum',
          name: 'Sum',
          type: 'formula',
          options: [],
          formula: 'rollup("Link", "Jobs", "count")',
        },
      ]),
      row('r1', 'tasks', {}),
    ]);
    // the relation name is this database's own prop in the first
    // formula, and the rollup target name in the other database's
    rename('tasks', 'jobs', 'Work');
    expect(propOf('tasks', 'total').formula).toBe('rollup("Work", "Amount", "sum")');
    expect(propOf('reports', 'sum').formula).toBe('rollup("Link", "Work", "count")');
  });

  it('A5 a self-relation rollup target follows, another database target of the same name does not', async () => {
    const self: PropDef = {
      id: 'self',
      name: 'Self',
      type: 'relation',
      options: [],
      relation: 'tasks',
    };
    const away: PropDef = {
      id: 'away',
      name: 'Away',
      type: 'relation',
      options: [],
      relation: 'other',
    };
    await open([
      dbPage('tasks', [
        price,
        self,
        away,
        total('rollup("Self", "Price", "sum") + rollup("Away", "Price", "sum")'),
      ]),
      dbPage('other', [{ id: 'p2', name: 'Price', type: 'number', options: [] }]),
      row('r1', 'tasks', { price: 1 }),
    ]);
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'total').formula).toBe(
      'rollup("Self", "Cost", "sum") + rollup("Away", "Price", "sum")',
    );
  });

  it('A6 a new name carrying quotes and a backslash stays one name', async () => {
    await open([dbPage('tasks', [price, total('prop("Price")')]), row('r1', 'tasks', { price: 7 })]);
    rename('tasks', 'price', 'Cost "x" \\ y');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(7);
  });

  it('B1 a non-name update and a same-name update leave formulas untouched', async () => {
    const formula = 'prop("Price") * 2';
    await open([dbPage('tasks', [price, total(formula)]), row('r1', 'tasks', { price: 10 })]);
    updateProp('tasks', 'price', (current) => ({ ...current, max: 100 }));
    expect(propOf('tasks', 'total').formula).toBe(formula);
    rename('tasks', 'price', 'Price');
    expect(propOf('tasks', 'total').formula).toBe(formula);
  });

  it('B2 an imported duplicate: only the first match was the referent', async () => {
    const twin: PropDef = { id: 'price2', name: 'Price', type: 'number', options: [] };
    await open([
      dbPage('tasks', [price, twin, total('prop("Price")')]),
      row('r1', 'tasks', { price: 1, price2: 2 }),
    ]);
    rename('tasks', 'price2', 'Other');
    expect(propOf('tasks', 'total').formula).toBe('prop("Price")');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(1);
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'total').formula).toBe('prop("Cost")');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(1);
  });

  it('B3 an unreadable other database is skipped, not poisoning the rename', async () => {
    await open(
      [
        dbPage('tasks', [price, total('prop("Price")')]),
        dbPage('reports', [
          { id: 'link', name: 'Link', type: 'relation', options: [], relation: 'tasks' },
          {
            id: 'sum',
            name: 'Sum',
            type: 'formula',
            options: [],
            formula: 'rollup("Link", "Price", "sum")',
          },
        ]),
        row('r1', 'tasks', { price: 5 }),
      ],
      ['reports'],
    );
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'price').name).toBe('Cost');
    expect(propOf('tasks', 'total').formula).toBe('prop("Cost")');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(5);
  });

  it('C1 case-only rename, curly quotes and a self-reference follow', async () => {
    await open([dbPage('tasks', [price, total('prop(“Price”)')]), row('r1', 'tasks', { price: 4 })]);
    rename('tasks', 'price', 'PRICE');
    expect(propOf('tasks', 'total').formula).toBe('prop(“PRICE”)');
    expect(resultOf('tasks', 'r1', 'total').value).toBe(4);
    rename('tasks', 'total', 'Sum');
    expect(propOf('tasks', 'total').name).toBe('Sum');
  });

  it('C2 a computed name cannot be followed and is left as written', async () => {
    const formula = 'lets(n, "Price", prop(n))';
    await open([dbPage('tasks', [price, total(formula)]), row('r1', 'tasks', { price: 4 })]);
    rename('tasks', 'price', 'Cost');
    expect(propOf('tasks', 'total').formula).toBe(formula);
  });
});
