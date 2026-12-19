// wave37 (kimi26): 08:22 review P2s against wave35 reconcile /
// trashed-twin guard. Attack first: the trashed-twin guard matched
// a live row against ANY of the trashed row's batch titles (current
// + prior), so a link naming only the prior title — which no live
// row carries — was skipped and the trashed row never got (or kept)
// its back entry. The other two P2s are pinned as excluded below:
// reconcile's first branch writes back the arriving row's own
// explicit forward link (no title inference, unlike the guarded
// second branch), and its live-only target set heals on restore.
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { clearPropertyHistory, getState, run, runAll, setSession } from '../app/workspace';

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
  trashedAt: number | null = null,
) => ({ ...newPageMeta({ id, parentId, title, properties }), trashedAt });

async function open(pages: PageMeta[]) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((page) => [page.id, emptyDoc()])),
          problems: [],
          unreadable: [] as PageId[],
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

// live Acme, trashed Globex: a batch renames the trashed row to
// Acme, so its batch titles are [Acme, Globex] while the live row
// carries only Acme
const twins = (filmClients: string[], acmeProjects: string[], globexProjects: string[]) => [
  db('projects', 'Projects', 'clients', 'clients', 'projects'),
  db('clients', 'Clients', 'projects', 'projects', 'clients'),
  row('film', 'projects', 'Film', { clients: filmClients }),
  row('acme', 'clients', 'Acme', { projects: acmeProjects }),
  row('globex', 'clients', 'Globex', { projects: globexProjects }, 5),
];
const props = (id: string) => getState().pages[id]!.properties;

describe('wave37 trashed-twin guard matches only the titles the link names', () => {
  it('linking by the prior title alone reaches the trashed row, not skipped for the live twin', async () => {
    await open(twins([], [], []));
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Globex'] }, now: 10 },
    ]);
    expect(props('globex').projects).toEqual(['Film']);
    expect(props('acme').projects).toEqual([]);
  });

  it('unlinking by the prior title alone clears the trashed row, live twin keeps its link', async () => {
    await open(twins(['Globex', 'Acme'], ['Film'], ['Film']));
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('globex').projects).toBeUndefined();
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('film').clients).toEqual(['Acme']);
  });

  it('re-attack: linking by both titles in the batch reaches both rows', async () => {
    await open(twins([], [], []));
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Globex', 'Acme'] }, now: 10 },
    ]);
    expect(props('globex').projects).toEqual(['Film']);
    expect(props('acme').projects).toEqual(['Film']);
  });

  it('excluded: a restored twin row explicit forward link writes its title back; inference stays blocked', async () => {
    // first branch is not inference: the arriving row itself links
    // Acme, so Acme naming its (shared) title back is the same
    // title-level link the ordinary edit path writes
    await open([
      db('projects', 'Projects', 'clients', 'clients', 'projects'),
      db('clients', 'Clients', 'projects', 'projects', 'clients'),
      row('film', 'projects', 'Film', { clients: [] }),
      row('film2', 'projects', 'Film', { clients: ['Acme'] }, 5),
      row('acme', 'clients', 'Acme', { projects: [] }),
    ]);
    run({ type: 'page.restore', id: 'film2' });
    expect(props('acme').projects).toEqual(['Film']);

    // second branch is inference from a title two live rows carry,
    // and stays blocked for the twin
    await open([
      db('projects', 'Projects', 'clients', 'clients', 'projects'),
      db('clients', 'Clients', 'projects', 'projects', 'clients'),
      row('film', 'projects', 'Film', { clients: [] }),
      row('film2', 'projects', 'Film', { clients: [] }, 5),
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
    ]);
    run({ type: 'page.restore', id: 'film2' });
    expect(props('film2').clients).toEqual([]);
  });

  it('excluded: reconcile live-only targets heal on restore in both directions', async () => {
    // forward link naming a trashed target: no fill while trashed,
    // restore reconciles it
    await open([
      db('projects', 'Projects', 'clients', 'clients', 'projects'),
      db('clients', 'Clients', 'projects', 'projects', 'clients'),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: [] }, 5),
    ]);
    run({ type: 'page.rename', id: 'film', title: 'Sequel', now: 10 });
    expect(props('acme').projects).toEqual([]);
    run({ type: 'page.restore', id: 'acme' });
    expect(props('acme').projects).toEqual(['Sequel']);

    // trashed back side naming the arriving row: restore fills the
    // forward side
    await open([
      db('projects', 'Projects', 'clients', 'clients', 'projects'),
      db('clients', 'Clients', 'projects', 'projects', 'clients'),
      row('film', 'projects', 'Film', { clients: [] }),
      row('acme', 'clients', 'Acme', { projects: ['Film'] }, 5),
    ]);
    run({ type: 'page.rename', id: 'film', title: 'Sequel', now: 10 });
    expect(props('film').clients).toEqual([]);
    run({ type: 'page.restore', id: 'acme' });
    expect(props('film').clients).toEqual(['Acme']);
  });
});
