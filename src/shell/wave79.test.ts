// wave79 (kimi26): deleteProp promises to take a deleted property
// "out of every view and automation that used it", but its view
// cleanup only covered filters, sorts, hidden, groupBy and
// dateProp (wave78 uncertain③, never attacked). subGroupBy,
// endProp, dashboard widgets, column widths, column totals and
// the column order kept pointing at the deleted prop: a sum tile
// went on adding up the deleted column's retained row values, and
// the rest persisted as dangling refs in the vault file, unlike
// the five fields the same function already cleans.
import { describe, expect, it } from 'vitest';
import { deleteProp } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { widgetNumber } from '../core/database';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageId, PageMeta, PropDef, PropValue, ViewDef } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const view = (extra: Partial<ViewDef> = {}): ViewDef => ({
  id: 'v1',
  name: 'Main',
  type: 'table',
  filters: [],
  sorts: [],
  groupBy: null,
  dateProp: null,
  hidden: [],
  ...extra,
});
const db = (properties: PropDef[], views: ViewDef[], extra: Partial<DatabaseDef> = {}) =>
  newPageMeta({
    id: 'tasks',
    parentId: null,
    title: 'Tasks',
    kind: 'database',
    database: { properties, views, ...extra },
  });
const row = (id: string, properties: Record<string, PropValue> = {}) =>
  newPageMeta({ id, parentId: 'tasks', title: id, properties });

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

const viewOf = (id = 'v1') => getState().pages.tasks!.database!.views.find((item) => item.id === id)!;
const props: PropDef[] = [
  { id: 'status', name: 'Status', type: 'select', options: [] },
  { id: 'owner', name: 'Owner', type: 'text', options: [] },
  { id: 'due', name: 'Due', type: 'date', options: [] },
  { id: 'amount', name: 'Amount', type: 'number', options: [] },
];

describe('wave79 deleteProp takes the prop out of every view field', () => {
  it('A1: deleting the subGroupBy prop clears subGroupBy, groupBy stays', async () => {
    await open([db(props, [view({ type: 'board', groupBy: 'status', subGroupBy: 'owner' })])]);
    expect(deleteProp('tasks', 'owner')).toBe(true);
    expect(viewOf().groupBy).toBe('status');
    expect(viewOf().subGroupBy ?? null).toBeNull();
  });

  it('A2: deleting the endProp prop clears endProp, dateProp stays', async () => {
    await open([
      db(
        [...props, { id: 'start', name: 'Start', type: 'date', options: [] }],
        [view({ type: 'timeline', dateProp: 'start', endProp: 'due' })],
      ),
    ]);
    expect(deleteProp('tasks', 'due')).toBe(true);
    expect(viewOf().dateProp).toBe('start');
    expect(viewOf().endProp ?? null).toBeNull();
  });

  it('A3: a sum tile stops adding up the deleted column', async () => {
    await open([
      db(props, [
        view({
          type: 'dashboard',
          widgets: [
            { id: 'w1', kind: 'count', prop: null },
            { id: 'w2', kind: 'sum', prop: 'amount', title: 'Total', wide: true },
          ],
        }),
      ]),
      row('a', { amount: 30 }),
      row('b', { amount: 12 }),
    ]);
    const rows = [getState().pages.a!, getState().pages.b!];
    expect(widgetNumber(viewOf().widgets![1]!, rows)).toBe(42);
    expect(deleteProp('tasks', 'amount')).toBe(true);
    const widgets = viewOf().widgets!;
    // the tile itself is the user's layout; only its prop goes,
    // the groupBy/dateProp scalar rule
    expect(widgets).toHaveLength(2);
    expect(widgets[1]).toMatchObject({ id: 'w2', kind: 'sum', prop: null, title: 'Total', wide: true });
    expect(widgetNumber(widgets[1]!, [getState().pages.a!, getState().pages.b!])).toBe(0);
  });

  it('A4: widths, totals and column order drop the deleted prop only', async () => {
    await open([
      db(props, [
        view({
          widths: { title: 200, amount: 90, owner: 140 },
          totals: { amount: 'sum', owner: 'filled' },
          columns: ['title', 'amount', 'owner', 'status'],
        }),
      ]),
    ]);
    expect(deleteProp('tasks', 'amount')).toBe(true);
    expect(viewOf().widths).toEqual({ title: 200, owner: 140 });
    expect(viewOf().totals).toEqual({ owner: 'filled' });
    expect(viewOf().columns).toEqual(['title', 'owner', 'status']);
  });

  it('A5: every view is cleaned in the one delete, other refs untouched', async () => {
    await open([
      db(props, [
        view({ id: 'v1', type: 'board', groupBy: 'status', subGroupBy: 'owner' }),
        view({
          id: 'v2',
          type: 'dashboard',
          widgets: [{ id: 'w1', kind: 'bar', prop: 'owner' }],
          widths: { owner: 120 },
          columns: ['title', 'owner'],
        }),
        view({ id: 'v3', type: 'timeline', dateProp: 'due', endProp: 'owner' }),
      ]),
    ]);
    expect(deleteProp('tasks', 'owner')).toBe(true);
    expect(viewOf('v1').subGroupBy ?? null).toBeNull();
    expect(viewOf('v1').groupBy).toBe('status');
    expect(viewOf('v2').widgets![0]!.prop).toBeNull();
    expect(viewOf('v2').widths).toEqual({});
    expect(viewOf('v2').columns).toEqual(['title']);
    expect(viewOf('v3').endProp ?? null).toBeNull();
    expect(viewOf('v3').dateProp).toBe('due');
  });

  it('B1: deleting an unreferenced prop leaves the view as it was', async () => {
    const before = view({
      type: 'board',
      groupBy: 'status',
      subGroupBy: 'owner',
      widths: { owner: 140 },
      totals: { owner: 'filled' },
      columns: ['title', 'owner'],
      widgets: [{ id: 'w1', kind: 'count', prop: null }],
    });
    await open([db(props, [before])]);
    expect(deleteProp('tasks', 'amount')).toBe(true);
    expect(viewOf()).toEqual(before);
  });

  it('C1: absent optional fields are not materialised by a delete', async () => {
    await open([db(props, [view()])]);
    expect(deleteProp('tasks', 'owner')).toBe(true);
    expect(Object.keys(viewOf()).sort()).toEqual(
      ['dateProp', 'filters', 'groupBy', 'hidden', 'id', 'name', 'sorts', 'type'].sort(),
    );
  });

  it('C2: every widget kind loses the deleted prop, count tiles untouched', async () => {
    await open([
      db(props, [
        view({
          type: 'dashboard',
          widgets: [
            { id: 'w1', kind: 'bar', prop: 'status' },
            { id: 'w2', kind: 'line', prop: 'due' },
            { id: 'w3', kind: 'count', prop: null },
          ],
        }),
      ]),
    ]);
    expect(deleteProp('tasks', 'status')).toBe(true);
    expect(viewOf().widgets!.map((widget) => widget.prop)).toEqual([null, 'due', null]);
  });

  it('B2: the five fields wave78 already cleaned stay cleaned', async () => {
    await open([
      db(props, [
        view({
          filters: [{ id: 'f1', prop: 'owner', op: 'is', value: 'x' }],
          sorts: [{ prop: 'owner', dir: 'asc' }],
          hidden: ['owner'],
          groupBy: 'owner',
          dateProp: 'owner',
        }),
      ]),
    ]);
    expect(deleteProp('tasks', 'owner')).toBe(true);
    expect(viewOf().filters).toEqual([]);
    expect(viewOf().sorts).toEqual([]);
    expect(viewOf().hidden).toEqual([]);
    expect(viewOf().groupBy).toBeNull();
    expect(viewOf().dateProp).toBeNull();
  });
});
