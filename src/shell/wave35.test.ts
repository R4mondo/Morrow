// wave35 (kimi26): two-way relation parity across the trash and
// dangling-title boundaries. Attack first: a link made or removed
// while the other side was trashed never reached it, so restoring
// that side resurrected a stale back value; a trashed inserted row
// restored with its forward links but no back side; and a row that
// arrived under a title relation values already named dangling
// (created, renamed to it, moved into the database) resolved on the
// forward side while its back side stayed empty.
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { clearPropertyHistory, getState, run, runAll, setSession, stepProperties } from '../app/workspace';

const db = (id: string, title: string, prop: string, target: string, back: string) =>
  newPageMeta({
    id,
    parentId: null,
    title,
    kind: 'database',
    database: {
      properties: [{ id: prop, name: prop, type: 'relation', options: [], relation: target, backProp: back }],
      views: [],
    },
  });
const row = (
  id: string,
  parentId: string | null,
  title: string,
  properties: Record<string, PropValue> = {},
) => newPageMeta({ id, parentId, title, properties });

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

const linked = (filmProps: Record<string, PropValue> = { clients: ['Acme'] }) => [
  db('projects', 'Projects', 'clients', 'clients', 'projects'),
  db('clients', 'Clients', 'projects', 'projects', 'clients'),
  row('film', 'projects', 'Film', filmProps),
  row('acme', 'clients', 'Acme', { projects: filmProps.clients ? ['Film'] : [] }),
];
const props = (id: string) => getState().pages[id]!.properties;
const trash = (id: string) => run({ type: 'page.trash', id, now: 10 });
const restore = (id: string) => run({ type: 'page.restore', id });

describe('wave35 relation links survive the trash and dangling-title boundaries', () => {
  it('unlinking while the target is trashed does not resurrect on restore', async () => {
    await open(linked());
    trash('acme');
    run({ type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 11 });
    restore('acme');
    expect(props('film').clients).toBeUndefined();
    expect(props('acme').projects).toBeUndefined();
  });

  it('linking while the target is trashed lands when it is restored', async () => {
    await open(linked({}));
    trash('acme');
    run({ type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 11 });
    restore('acme');
    expect(props('acme').projects).toEqual(['Film']);
  });

  it('linking from the other side while the row is trashed lands on restore', async () => {
    await open(linked({}));
    trash('film');
    run({ type: 'page.setProperties', id: 'acme', values: { projects: ['Film'] }, now: 11 });
    restore('film');
    expect(props('film').clients).toEqual(['Acme']);
  });

  it('a trashed inserted row links the other side when restored', async () => {
    await open(linked());
    const trashed = { ...row('film2', 'projects', 'Sequel', { clients: ['Acme'] }), trashedAt: 5 };
    run({ type: 'pages.insert', pages: [trashed], docs: { film2: emptyDoc() } });
    expect(props('acme').projects).toEqual(['Film']);
    restore('film2');
    expect(props('acme').projects).toEqual(['Film', 'Sequel']);
  });

  it('property undo while the target is trashed still moves the other side', async () => {
    await open(linked());
    run({ type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 });
    trash('acme');
    expect(stepProperties('undo')).toBe(true);
    restore('acme');
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('acme').projects).toEqual(['Film']);
  });

  it('a row created under a dangling relation title gets its back side', async () => {
    await open(linked({ clients: ['Ghost'] }));
    run({ type: 'page.create', id: 'ghost', parentId: 'clients', title: 'Ghost', now: 10 });
    expect(props('ghost').projects).toEqual(['Film']);
  });

  it('a row renamed to a dangling relation title gets its back side', async () => {
    await open([...linked({ clients: ['Ghost'] }), row('beta', 'clients', 'Beta')]);
    run({ type: 'page.rename', id: 'beta', title: 'Ghost', now: 10 });
    expect(props('beta').projects).toEqual(['Film']);
  });

  it('a row moved into the database under a dangling title gets its back side', async () => {
    await open([...linked({ clients: ['Ghost'] }), row('ghost', null, 'Ghost')]);
    run({ type: 'page.move', id: 'ghost', parentId: 'clients' });
    expect(props('ghost').projects).toEqual(['Film']);
  });

  it('guard: a twin title stays ambiguous and is not reconciled', async () => {
    await open([
      ...linked({ clients: ['Ghost'] }),
      row('ghost1', 'clients', 'Ghost', { projects: ['Film'] }),
    ]);
    run({ type: 'page.create', id: 'ghost2', parentId: 'clients', title: 'Ghost', now: 10 });
    expect(props('ghost2').projects).toBeUndefined();
    expect(props('ghost1').projects).toEqual(['Film']);
  });

  it('re-attack: batch trash plus unlink, restore into a gone parent, self-relation restore', async () => {
    await open(linked());
    runAll([
      { type: 'page.trash', id: 'acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 },
    ]);
    restore('acme');
    expect(props('acme').projects).toBeUndefined();

    // restoring a row whose database is still trashed sends it to the
    // top level and must not invent links
    await open(linked());
    trash('film');
    trash('projects');
    restore('film');
    expect(getState().pages.film!.parentId).toBeNull();
    expect(props('acme').projects).toEqual(['Film']);

    // a self-relation row restored from a trashed insert links both ways
    const selfDb = newPageMeta({
      id: 'tasks',
      parentId: null,
      title: 'Tasks',
      kind: 'database',
      database: {
        properties: [
          {
            id: 'blocks',
            name: 'blocks',
            type: 'relation',
            options: [],
            relation: 'tasks',
            backProp: 'blocks',
          },
        ],
        views: [],
      },
    });
    await open([selfDb, row('a', 'tasks', 'A')]);
    const trashed = { ...row('b', 'tasks', 'B', { blocks: ['A'] }), trashedAt: 5 };
    run({ type: 'pages.insert', pages: [trashed], docs: { b: emptyDoc() } });
    restore('b');
    expect(props('a').blocks).toEqual(['B']);
    expect(props('b').blocks).toEqual(['A']);
  });

  it('re-attack 2: same-batch unlink plus insert, trashed twin, both dangling directions, locked reconcile', async () => {
    // unlinking one row and inserting another linked row in one batch
    // leaves exactly the inserted row on the back side
    await open(linked());
    runAll([
      { type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 },
      {
        type: 'pages.insert',
        pages: [row('film2', 'projects', 'Sequel', { clients: ['Acme'] })],
        docs: { film2: emptyDoc() },
      },
    ]);
    expect(props('acme').projects).toEqual(['Sequel']);

    // a live twin takes the link, the trashed twin is left alone
    await open([...linked({}), row('acme2', 'clients', 'Acme')]);
    trash('acme2');
    run({ type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 11 });
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('acme2').projects).toBeUndefined();

    // a created row whose own forward link dangles and which holders
    // already name reconciles in both directions at once
    await open([...linked({ clients: ['Ghost'] }), row('beta', 'clients', 'Beta')]);
    run({
      type: 'page.create',
      id: 'ghost',
      parentId: 'clients',
      title: 'Ghost',
      now: 10,
      properties: { projects: ['Film'] },
    });
    expect(props('ghost').projects).toEqual(['Film']);

    // one locked arriving row does not poison reconcile for readable ones
    await open(linked({ clients: ['Ghost', 'Phantom'] }), ['ghost']);
    runAll([
      { type: 'page.create', id: 'ghost', parentId: 'clients', title: 'Ghost', now: 10 },
      { type: 'page.create', id: 'phantom', parentId: 'clients', title: 'Phantom', now: 10 },
    ]);
    expect(props('ghost').projects).toBeUndefined();
    expect(props('phantom').projects).toEqual(['Film']);

    // a restored row naming twin targets reconciles neither twin
    await open([...linked({}), row('acme2', 'clients', 'Acme')]);
    const trashed = { ...row('film2', 'projects', 'Sequel', { clients: ['Acme'] }), trashedAt: 5 };
    run({ type: 'pages.insert', pages: [trashed], docs: { film2: emptyDoc() } });
    restore('film2');
    expect(props('acme').projects).toEqual([]);
    expect(props('acme2').projects).toBeUndefined();
  });
});
