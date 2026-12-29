// wave78 (kimi26): deleting one side of a two-way relation left
// the other side's backProp pointing at a prop that no longer
// exists — its TwoWay switch still read on and edits there synced
// nowhere, the wave77 change-type hole on the delete path
// (wave34 uncertain⑤, never attacked). RelationTarget, TwoWay and
// changePropType all unlink the back side when a pairing ends;
// deleting a property must do the same, in the same batch,
// whichever side is deleted and even when only one side still
// carries the pointer. Same sweep: the delete rebuilt the
// database from properties+views alone, wiping automations,
// uniqueNames and titleName that every other updateDatabase
// caller preserves by spreading the current database.
import { describe, expect, it } from 'vitest';
import { deleteProp, setValue } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageId, PageMeta, PropDef, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const db = (id: string, title: string, properties: PropDef[], extra: Partial<DatabaseDef> = {}) =>
  newPageMeta({
    id,
    parentId: null,
    title,
    kind: 'database',
    database: { properties, views: [], ...extra },
  });
const row = (id: string, parentId: string, title: string, properties: Record<string, PropValue> = {}) =>
  newPageMeta({ id, parentId, title, properties });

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

const propOf = (dbId: string, propId: string) =>
  getState().pages[dbId]!.database!.properties.find((item) => item.id === propId);

// clients.links <-> projects.back, a two-way pair with one link each way
const pair = () => [
  db('clients', 'Clients', [
    { id: 'links', name: 'Projects', type: 'relation', options: [], relation: 'projects', backProp: 'back' },
  ]),
  db('projects', 'Projects', [
    { id: 'back', name: 'Clients', type: 'relation', options: [], relation: 'clients', backProp: 'links' },
  ]),
  row('acme', 'clients', 'Acme', { links: ['Apollo'] }),
  row('apollo', 'projects', 'Apollo', { back: ['Acme'] }),
];

describe('wave78 deleteProp unlinks the other side of a two-way pair', () => {
  it('A1: deleting the forward side strips the back side, its values stay', async () => {
    await open(pair());
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('clients', 'links')).toBeUndefined();
    const back = propOf('projects', 'back')!;
    expect(back.type).toBe('relation');
    expect(back.relation).toBe('clients');
    expect(back.backProp).toBeUndefined();
    expect(getState().pages.apollo!.properties.back).toEqual(['Acme']);
    // editing the surviving side no longer syncs into a ghost
    setValue('apollo', 'back', []);
    expect(getState().pages.acme!.properties.links).toEqual(['Apollo']);
  });

  it('A2: deleting the back side strips the forward side', async () => {
    await open(pair());
    expect(deleteProp('projects', 'back')).toBe(true);
    expect(propOf('projects', 'back')).toBeUndefined();
    const forward = propOf('clients', 'links')!;
    expect(forward.type).toBe('relation');
    expect(forward.relation).toBe('projects');
    expect(forward.backProp).toBeUndefined();
    expect(getState().pages.acme!.properties.links).toEqual(['Apollo']);
  });

  it('A3: a same-database pair unlinks its sibling in the one schema write', async () => {
    await open([
      db('tasks', 'Tasks', [
        {
          id: 'blocks',
          name: 'Blocks',
          type: 'relation',
          options: [],
          relation: 'tasks',
          backProp: 'blockedBy',
        },
        {
          id: 'blockedBy',
          name: 'Blocked by',
          type: 'relation',
          options: [],
          relation: 'tasks',
          backProp: 'blocks',
        },
      ]),
      row('a', 'tasks', 'A', { blocks: ['B'] }),
      row('b', 'tasks', 'B', { blockedBy: ['A'] }),
    ]);
    expect(deleteProp('tasks', 'blocks')).toBe(true);
    expect(propOf('tasks', 'blocks')).toBeUndefined();
    expect(propOf('tasks', 'blockedBy')!.backProp).toBeUndefined();
    expect(getState().pages.b!.properties.blockedBy).toEqual(['A']);
  });

  it('A4: deleting a self two-way relation leaves the rest intact', async () => {
    await open([
      db('tasks', 'Tasks', [
        { id: 'links', name: 'Links', type: 'relation', options: [], relation: 'tasks', backProp: 'links' },
        { id: 'note', name: 'Note', type: 'text', options: [] },
      ]),
      row('a', 'tasks', 'A', { links: ['B'], note: 'hi' }),
    ]);
    expect(deleteProp('tasks', 'links')).toBe(true);
    expect(propOf('tasks', 'links')).toBeUndefined();
    expect(propOf('tasks', 'note')!.type).toBe('text');
  });

  it('A5: only the other side still pointing here is unlinked too', async () => {
    const pages = pair();
    pages[0] = db('clients', 'Clients', [
      { id: 'links', name: 'Projects', type: 'relation', options: [], relation: 'projects' },
    ]);
    await open(pages);
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('projects', 'back')!.backProp).toBeUndefined();
  });

  it('A6: deleting a prop the other side points at, itself pointing nowhere', async () => {
    const pages = pair();
    pages[1] = db('projects', 'Projects', [
      { id: 'back', name: 'Clients', type: 'relation', options: [], relation: 'clients' },
    ]);
    await open(pages);
    expect(deleteProp('projects', 'back')).toBe(true);
    expect(propOf('clients', 'links')!.backProp).toBeUndefined();
  });

  it('A7: an unreadable other database does not poison the delete', async () => {
    await open(pair(), ['projects']);
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('clients', 'links')).toBeUndefined();
  });

  it('A8: deleting a prop keeps automations, uniqueNames and titleName', async () => {
    await open([
      db(
        'clients',
        'Clients',
        [
          {
            id: 'status',
            name: 'Status',
            type: 'select',
            options: [{ id: 'done', name: 'Done', color: 'green' }],
          },
          { id: 'finished', name: 'Finished', type: 'date', options: [] },
          { id: 'note', name: 'Note', type: 'text', options: [] },
        ],
        {
          automations: [
            {
              id: 'auto1',
              when: { prop: 'status', value: 'done' },
              then: { prop: 'finished', value: 'today' },
            },
            { id: 'auto2', when: { prop: 'note', value: 'x' }, then: { prop: 'finished', value: 'today' } },
          ],
          uniqueNames: true,
          titleName: 'Client',
        },
      ),
      row('acme', 'clients', 'Acme', {}),
    ]);
    expect(deleteProp('clients', 'note')).toBe(true);
    const database = getState().pages.clients!.database!;
    expect(database.uniqueNames).toBe(true);
    expect(database.titleName).toBe('Client');
    // the automation that referenced the deleted prop goes with it,
    // the unrelated one stays
    expect(database.automations?.map((item) => item.id)).toEqual(['auto1']);
  });

  it('B1 guard: a back prop repointed at another prop is not stripped', async () => {
    const pages = pair();
    pages[1] = db('projects', 'Projects', [
      { id: 'back', name: 'Clients', type: 'relation', options: [], relation: 'clients', backProp: 'other' },
    ]);
    await open(pages);
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('projects', 'back')!.backProp).toBe('other');
  });

  it('B2 guard: deleting a plain prop touches no other database', async () => {
    const pages = pair();
    pages[0] = db('clients', 'Clients', [
      { id: 'links', name: 'Projects', type: 'relation', options: [], relation: 'projects' },
      { id: 'note', name: 'Note', type: 'text', options: [] },
    ]);
    await open(pages);
    expect(deleteProp('clients', 'note')).toBe(true);
    expect(propOf('projects', 'back')!.backProp).toBe('links');
    expect(deleteProp('clients', 'missing')).toBe(false);
    expect(deleteProp('missing', 'links')).toBe(false);
  });

  it('C1: every database pointing at the deleted prop is unlinked, trashed included', async () => {
    const pages = pair();
    const trashed = db(
      'archive',
      'Archive',
      [{ id: 'old', name: 'Clients', type: 'relation', options: [], relation: 'clients', backProp: 'links' }],
      { uniqueNames: true },
    );
    trashed.trashedAt = 1;
    pages.push(trashed);
    await open(pages);
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('projects', 'back')!.backProp).toBeUndefined();
    expect(propOf('archive', 'old')!.backProp).toBeUndefined();
    expect(getState().pages.archive!.database!.uniqueNames).toBe(true);
  });

  it('C2: a locked row in the own database does not poison the delete', async () => {
    const pages = pair();
    pages.push(row('locked', 'clients', 'Locked', { links: ['Apollo'] }));
    await open(pages, ['locked']);
    expect(deleteProp('clients', 'links')).toBe(true);
    expect(propOf('clients', 'links')).toBeUndefined();
    expect(propOf('projects', 'back')!.backProp).toBeUndefined();
  });

  it('B3 guard: views still lose the deleted prop', async () => {
    await open([
      db('clients', 'Clients', [{ id: 'note', name: 'Note', type: 'text', options: [] }], {
        views: [
          {
            id: 'v1',
            name: 'Table',
            type: 'table',
            filters: [{ id: 'f1', prop: 'note', op: 'is', value: 'x' }],
            sorts: [{ prop: 'note', dir: 'asc' }],
            groupBy: 'note',
            dateProp: 'note',
            hidden: ['note'],
          },
        ],
      }),
      row('acme', 'clients', 'Acme', {}),
    ]);
    expect(deleteProp('clients', 'note')).toBe(true);
    const view = getState().pages.clients!.database!.views[0]!;
    expect(view.filters).toEqual([]);
    expect(view.sorts).toEqual([]);
    expect(view.groupBy).toBeNull();
    expect(view.dateProp).toBeNull();
    expect(view.hidden).toEqual([]);
  });
});
