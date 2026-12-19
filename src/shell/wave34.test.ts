// wave34 (kimi26): two-way relation back-sync parity for the property
// writes that do not go through the plain setProperties path. Attack
// first: an inserted row (import / backup restore), a property
// undo/redo, a snapshot restore and an automation-set relation all
// changed one side of a two-way relation without the other side ever
// learning, a batch rename+link/unlink matched the added/removed
// titles only against the target's new title so the back side was
// never touched, and one locked target row poisoned the whole
// back-sync batch so readable targets were skipped too.
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { Automation } from '../core/automations';
import type { PageId, PageMeta, PropValue, Snapshot } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { clearPropertyHistory, getState, run, runAll, setSession, stepProperties } from '../app/workspace';

const db = (
  id: string,
  title: string,
  prop: string,
  target: string,
  back: string,
  automations?: Automation[],
) =>
  newPageMeta({
    id,
    parentId: null,
    title,
    kind: 'database',
    database: {
      properties: [
        { id: 'status', name: 'Status', type: 'select', options: [{ id: 'done', name: 'Done', color: 'green' }] },
        { id: prop, name: prop, type: 'relation', options: [], relation: target, backProp: back },
      ],
      views: [],
      ...(automations ? { automations } : {}),
    },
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

// Film <-> Acme linked on both sides unless told otherwise
const linked = (filmProps: Record<string, PropValue> = { clients: ['Acme'] }, automations?: Automation[]) => [
  db('projects', 'Projects', 'clients', 'clients', 'projects', automations),
  db('clients', 'Clients', 'projects', 'projects', 'clients'),
  row('film', 'projects', 'Film', filmProps),
  row('acme', 'clients', 'Acme', { projects: filmProps.clients ? ['Film'] : [] }),
];
const props = (id: string) => getState().pages[id]!.properties;

describe('wave34 every property write reaches the other side of a two-way relation', () => {
  it('an inserted row (import / backup restore) links the other side', async () => {
    await open(linked());
    const inserted = row('film2', 'projects', 'Sequel', { clients: ['Acme'] });
    const result = run({ type: 'pages.insert', pages: [inserted], docs: { film2: emptyDoc() } });
    expect(result.ok).toBe(true);
    expect(props('acme').projects).toEqual(['Film', 'Sequel']);
  });

  it('property undo and redo move the other side with the row', async () => {
    await open(linked());
    run({ type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 });
    expect(props('acme').projects).toBeUndefined();
    expect(stepProperties('undo')).toBe(true);
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('acme').projects).toEqual(['Film']);
    expect(stepProperties('redo')).toBe(true);
    expect(props('film').clients).toBeUndefined();
    expect(props('acme').projects).toBeUndefined();
  });

  it('restoring a version unlinks the other side too', async () => {
    const session = await open(linked());
    const snapshot: Snapshot = {
      id: 'v1',
      pageId: 'film',
      title: 'Film',
      doc: emptyDoc(),
      createdAt: 1,
      properties: {},
      extra: {},
      cover: null,
    };
    const result = await session.restoreSnapshot(snapshot);
    expect(result.ok).toBe(true);
    expect(props('film').clients).toBeUndefined();
    expect(props('acme').projects).toBeUndefined();
  });

  it('an automation that sets a relation links the other side', async () => {
    await open(
      linked({ status: 'todo' }, [
        { id: 'a1', when: { prop: 'status', value: 'done' }, then: { prop: 'clients', value: 'Acme' } },
      ]),
    );
    run({ type: 'page.setProperties', id: 'film', values: { status: 'done' }, now: 10 });
    expect(props('film').clients).toBe('Acme');
    expect(props('acme').projects).toEqual(['Film']);
  });

  it('a batch rename of the target plus link or unlink still reaches it', async () => {
    await open(linked({}));
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('film').clients).toEqual(['Acme Corp']);
    expect(props('acme').projects).toEqual(['Film']);

    await open(linked());
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 },
    ]);
    expect(props('acme').projects).toBeUndefined();
  });

  it('a batch rename of the row plus unlink leaves no stale name behind', async () => {
    await open(linked());
    runAll([
      { type: 'page.rename', id: 'film', title: 'Movie', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 },
    ]);
    expect(props('acme').projects).toBeUndefined();
  });

  it('one locked target does not poison the back-sync for readable targets', async () => {
    await open([...linked({}), row('beta', 'clients', 'Beta')], ['acme']);
    run({ type: 'page.setProperties', id: 'film', values: { clients: ['Acme', 'Beta'] }, now: 10 });
    expect(props('beta').projects).toEqual(['Film']);
    // the locked row itself is never rewritten
    expect(props('acme').projects).toEqual([]);
  });

  it('re-attack: insert plus rename in one batch, twin titles stay ambiguous', async () => {
    await open(linked());
    runAll([
      {
        type: 'pages.insert',
        pages: [row('film2', 'projects', 'Sequel', { clients: ['Acme'] })],
        docs: { film2: emptyDoc() },
      },
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
    ]);
    expect(props('film2').clients).toEqual(['Acme Corp']);
    expect(props('acme').projects).toEqual(['Film', 'Sequel']);

    // a twin still carrying the old title keeps the value ambiguous:
    // the link lands on the twin, not on the renamed row
    await open([...linked({}), row('acme2', 'clients', 'Acme')]);
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('acme').projects).toEqual([]);
    expect(props('acme2').projects).toEqual(['Film']);
  });

  it('re-attack 2: title swap, rename plus link over a stale name, locked snapshot target', async () => {
    // swapping two client titles in the batch that links by the old
    // title lands on the row that carries that title now
    await open([...linked({}), row('beta', 'clients', 'Beta')]);
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Beta', now: 10 },
      { type: 'page.rename', id: 'beta', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('beta').projects).toEqual(['Film']);
    expect(props('acme').projects).toEqual([]);

    // renaming the row while linking it, over a back side still
    // carrying the old name, ends with the new name once
    const stale = linked({});
    stale[3]!.properties = { projects: ['Film'] };
    await open(stale);
    runAll([
      { type: 'page.rename', id: 'film', title: 'Movie', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('acme').projects).toEqual(['Movie']);

    // restoring a version that relinks to a locked target succeeds
    // and leaves the locked row alone
    const session = await open(linked({}), ['acme']);
    const result = await session.restoreSnapshot({
      id: 'v1',
      pageId: 'film',
      title: 'Film',
      doc: emptyDoc(),
      createdAt: 1,
      properties: { clients: ['Acme'] },
      extra: {},
      cover: null,
    });
    expect(result.ok).toBe(true);
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('acme').projects).toEqual([]);
  });

  it('guard: an inserted trashed row does not link the other side', async () => {
    await open(linked());
    const trashed = { ...row('film2', 'projects', 'Sequel', { clients: ['Acme'] }), trashedAt: 5 };
    run({ type: 'pages.insert', pages: [trashed], docs: { film2: emptyDoc() } });
    expect(props('acme').projects).toEqual(['Film']);
  });
});
