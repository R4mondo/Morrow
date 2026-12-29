// wave38 (kimi26): wave37 uncertain (1) — one batch renames a
// trashed row onto a live twin's title while the link switches from
// the prior title to the new one. Attack first: adds won over takes
// for the trashed row, so it kept its back entry even though the
// added title alone would have been guarded away from it (the live
// twin carries it, wave35/37) and the removed prior title names it
// alone — the same final forward value left the trashed row linked
// or not depending only on the starting set. Same family: a trashed
// keeper of the prior title blocked the renamed live row from
// matching it (priorTitleKept counted trashed rows) while the
// rename sync rewrote the forward value past the trashed keeper
// (keptByOther is live-only), landing the back entry on the
// trashed twin under a title the forward side no longer names.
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

const dbs = () => [
  db('projects', 'Projects', 'clients', 'clients', 'projects'),
  db('clients', 'Clients', 'projects', 'projects', 'clients'),
];
const props = (id: string) => getState().pages[id]!.properties;

describe('wave38 mixed add/remove in a rename batch is attributed per title', () => {
  it('switching from the prior title to the live twin title clears the trashed row', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Globex'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('globex').projects).toBeUndefined();

    // restoring it does not resurrect the switched-away link
    run({ type: 'page.restore', id: 'globex' });
    expect(props('globex').projects).toBeUndefined();
    expect(props('acme').projects).toEqual(['Film']);
  });

  it('the same switch clears a live renamed row, not only a trashed one', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Globex'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('globex').projects).toBeUndefined();
  });

  it('guard: with no twin carrying the new title, following the rename keeps the link', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Globex'] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('globex').projects).toEqual(['Film']);
  });

  it('guard: switching back to the prior title moves the link onto the trashed row', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
      row('globex', 'clients', 'Globex', { projects: [] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Globex'] }, now: 10 },
    ]);
    // the rename sync rewrites the forward value to the new title
    expect(props('film').clients).toEqual(['Acme']);
    expect(props('globex').projects).toEqual(['Film']);
    expect(props('acme').projects).toBeUndefined();
  });

  it('a trashed keeper of the prior title does not steal a link to the renamed live row', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: [] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('twin', 'clients', 'Acme', { projects: [] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    // the rename sync rewrites past the trashed keeper, so the back
    // entry belongs on the renamed row under the new title
    expect(props('film').clients).toEqual(['Acme Corp']);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('twin').projects).toEqual([]);
  });

  it('unlinking by the prior title clears the renamed live row, trashed keeper untouched', async () => {
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
      row('twin', 'clients', 'Acme', { projects: ['Film'] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: [] }, now: 10 },
    ]);
    expect(props('acme').projects).toBeUndefined();
    // the trashed twin was never the row the live link named
    expect(props('twin').projects).toEqual(['Film']);
  });

  it('re-attack: case-folded switch, two sources in one batch, trashed carriers of the new title', async () => {
    // case and whitespace do not disguise the switch
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: [' globex '] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['ACME'] }, now: 10 },
    ]);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('globex').projects).toBeUndefined();

    // one source switches away while another links by the prior
    // title in the same batch: the trashed row ends with only the
    // second source, through the pending emptying
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Globex'] }),
      row('sequel', 'projects', 'Sequel', { clients: [] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
      { type: 'page.setProperties', id: 'sequel', values: { clients: ['Globex'] }, now: 10 },
    ]);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('globex').projects).toEqual(['Sequel']);

    // excluded boundary: the new title carried only by a trashed
    // twin, so after the batch the renamed live row is the unique
    // live carrier of the forward value and reconcile keeps the
    // link on it; whether the switch should instead land on the
    // trashed twin is the remaining uncertain calibre
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: ['Globex'] }),
      row('globex', 'clients', 'Globex', { projects: ['Film'] }),
      row('twin', 'clients', 'Acme', { projects: [] }, 5),
    ]);
    runAll([
      { type: 'page.rename', id: 'globex', title: 'Acme', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('globex').projects).toEqual(['Film']);
    expect(props('twin').projects).toEqual([]);

    // both carriers trashed: a link by the prior title reaches the
    // renamed row and the keeper alike, as it would have before
    // the rename, and the forward value follows the rename
    await open([
      ...dbs(),
      row('film', 'projects', 'Film', { clients: [] }),
      row('acme', 'clients', 'Acme', { projects: [] }, 5),
      row('twin', 'clients', 'Acme', { projects: [] }, 6),
    ]);
    runAll([
      { type: 'page.rename', id: 'acme', title: 'Acme Corp', now: 10 },
      { type: 'page.setProperties', id: 'film', values: { clients: ['Acme'] }, now: 10 },
    ]);
    expect(props('film').clients).toEqual(['Acme Corp']);
    expect(props('acme').projects).toEqual(['Film']);
    expect(props('twin').projects).toEqual(['Film']);
  });
});
