// wave42 (kimi26): updateDatabase adopts every row's frontmatter in
// the same runAll batch as the database change, so one unreadable
// row whose retained frontmatter matches the new property name
// poisoned the whole step — making a relation two-way failed
// outright when a target row was locked in-session (its extra is
// retained in memory), while the same toggle after a reload, where
// a locked row loads with no extra, succeeded and the fill simply
// skipped it (wave41). Same end state, outcome decided by path.
// The unreadable row is left for adoption on unlock/reload, the way
// applySync (wave34) and the two-way fill (wave41) already defer it.
import { describe, expect, it } from 'vitest';
import { addColumnsFromPages, updateDatabase } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropDef } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const clients = (properties: PropDef[] = []) =>
  newPageMeta({
    id: 'clients',
    parentId: null,
    title: 'Clients',
    kind: 'database',
    database: { properties, views: [] },
  });
const row = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  newPageMeta({ id, parentId: 'clients', title, extra });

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

const addBackProp = () =>
  updateDatabase('clients', (current) => ({
    ...current,
    properties: [
      ...current.properties,
      { id: 'projects', name: 'Projects', type: 'relation' as const, options: [], relation: 'projects' },
    ],
  }));

describe('wave42 updateDatabase adoption skips unreadable rows instead of failing whole', () => {
  it('a locked-in-session target row does not block making the relation two-way', async () => {
    await open(
      [
        clients(),
        row('acme', 'Acme', { Projects: '[[Film]]' }),
        row('globex', 'Globex', { Projects: '[[Film]]' }),
      ],
      ['acme'],
    );
    expect(addBackProp()).toBe(true);
    expect(getState().pages.clients!.database!.properties.map((prop) => prop.id)).toEqual(['projects']);
    // the readable row adopts at once; the locked row keeps its
    // frontmatter untouched for adoption when it is read again
    expect(getState().pages.globex!.properties.projects).toEqual(['Film']);
    expect(getState().pages.globex!.extra).toEqual({});
    expect(getState().pages.acme!.properties.projects).toBeUndefined();
    expect(getState().pages.acme!.extra).toEqual({ Projects: '[[Film]]' });
  });

  it('guard: locked-at-load parity, encrypted-but-readable adopts, locked database still refuses', async () => {
    // locked at load the row carries no extra, and the toggle has
    // always succeeded — the in-session path must land the same way
    await open([clients(), row('acme', 'Acme')], ['acme']);
    expect(addBackProp()).toBe(true);

    // only unreadability defers a row; an unlocked encrypted row is
    // writable and adopts like any other
    await open([clients(), { ...row('acme', 'Acme', { Projects: '[[Film]]' }), encrypted: true }]);
    expect(addBackProp()).toBe(true);
    expect(getState().pages.acme!.properties.projects).toEqual(['Film']);
    expect(getState().pages.acme!.extra).toEqual({});

    // the database definition itself unreadable is a different
    // matter: its own write is refused and nothing changes
    await open([clients(), row('acme', 'Acme', { Projects: '[[Film]]' })], ['clients']);
    expect(addBackProp()).toBe(false);
    expect(getState().pages.clients!.database!.properties).toEqual([]);
    expect(getState().pages.acme!.extra).toEqual({ Projects: '[[Film]]' });
  });

  it('re-attack: renaming onto a locked row key neither blocks nor leaks its select value', async () => {
    const status: PropDef = { id: 'status', name: 'Status', type: 'select', options: [] };
    await open(
      [
        clients([status]),
        row('acme', 'Acme', { Stage: 'SecretStage' }),
        row('globex', 'Globex', { Stage: 'Open' }),
      ],
      ['acme'],
    );
    const renamed = updateDatabase('clients', (current) => ({
      ...current,
      properties: current.properties.map((prop) => ({ ...prop, name: 'Stage' })),
    }));
    expect(renamed).toBe(true);
    const prop = getState().pages.clients!.database!.properties[0]!;
    expect(prop.name).toBe('Stage');
    // options are learned from readable rows only; the locked row's
    // value stays in its frontmatter, not in the shared schema
    expect(prop.options.map((option) => option.name)).toEqual(['Open']);
    expect(getState().pages.globex!.extra).toEqual({});
    expect(getState().pages.acme!.extra).toEqual({ Stage: 'SecretStage' });

    // every row locked: the schema change still lands, no row writes
    await open([clients(), row('acme', 'Acme', { Projects: '[[Film]]' })], ['acme']);
    expect(addBackProp()).toBe(true);
    expect(getState().pages.acme!.extra).toEqual({ Projects: '[[Film]]' });
  });

  it('re-attack 2: addColumnsFromPages and an unholdable locked value', async () => {
    await open(
      [clients(), row('acme', 'Acme', { Stage: 'SecretStage' }), row('globex', 'Globex', { Stage: 'Open' })],
      ['acme'],
    );
    expect(addColumnsFromPages('clients', ['Stage'])).toBe(true);
    const prop = getState().pages.clients!.database!.properties[0]!;
    expect(prop.name).toBe('Stage');
    expect(getState().pages.globex!.properties[prop.id]).toBe('Open');
    expect(getState().pages.acme!.extra).toEqual({ Stage: 'SecretStage' });

    // a locked value the property cannot hold stays in extra and
    // never changed the row, so unrelated updates always passed
    const due: PropDef = { id: 'due', name: 'Due', type: 'date', options: [] };
    await open([clients([due]), row('acme', 'Acme', { Due: 'next week' })], ['acme']);
    expect(updateDatabase('clients', (current) => ({ ...current, views: [] }))).toBe(true);
    expect(getState().pages.acme!.extra).toEqual({ Due: 'next week' });
  });
});
