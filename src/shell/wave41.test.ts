// wave41 (kimi26): making a relation two-way fills the back side in
// one setValues batch, and the session guard refuses the whole batch
// when one target row is unreadable (locked/corrupt) — so readable
// targets got no back values either, while the two-way pair was
// already switched on. Every other back-sync path drops the
// unreadable holder instead of poisoning the batch (wave34
// applySync); the fill was the one path that did not.
import { describe, expect, it } from 'vitest';
import { fillBackRelation } from '../core/backRelations';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropValue, WorkspaceState } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const db = (id: string, title: string, props: Array<[string, string]>) =>
  newPageMeta({
    id,
    parentId: null,
    title,
    kind: 'database',
    database: {
      properties: props.map(([propId, relation]) => ({
        id: propId,
        name: propId,
        type: 'relation' as const,
        options: [],
        relation,
      })),
      views: [],
    },
  });
const projects = db('projects', 'Projects', [['clients', 'clients']]);
const clients = db('clients', 'Clients', [['projects', 'projects']]);
const row = (id: string, parentId: string, title: string, properties: Record<string, PropValue> = {}) =>
  newPageMeta({ id, parentId, title, properties });
const state = (...rows: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries([projects, clients, ...rows].map((page) => [page.id, page])),
  docs: {},
});
const fill = (current: WorkspaceState, skip?: ReadonlySet<PageId>) =>
  fillBackRelation(current, 'projects', projects.database!.properties[0]!, 'clients', 'projects', skip);

describe('wave41 two-way fill skips unreadable targets instead of failing whole', () => {
  it('a locked target is left alone and readable targets still fill', () => {
    const current = state(
      row('film', 'projects', 'Film', { clients: ['Acme', 'Globex'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: [] }),
    );
    expect(fill(current, new Set(['acme']))).toEqual([{ id: 'globex', values: { projects: ['Film'] } }]);
  });

  it('the filtered fill batch passes the session guard, the unfiltered one does not', async () => {
    const pages = [
      projects,
      clients,
      row('film', 'projects', 'Film', { clients: ['Acme', 'Globex'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
      row('globex', 'clients', 'Globex', { projects: [] }),
    ];
    const repository: WorkspaceRepository = {
      load: () =>
        Promise.resolve(
          ok({
            pages,
            docs: Object.fromEntries(pages.map((page) => [page.id, emptyDoc()])),
            problems: [],
            unreadable: ['acme'],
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
    const session = opened.value;
    const now = Date.now();
    const commands = (skip?: ReadonlySet<PageId>) =>
      fill(session.getState(), skip).map(({ id, values }) => ({
        type: 'page.setProperties' as const,
        id,
        values,
        now,
      }));
    // attack: without the skip the guard refuses everything
    expect(session.executeAll(commands()).ok).toBe(false);
    expect(session.getState().pages.globex!.properties.projects).toEqual([]);
    // fixed path, as PropertySettings now calls it
    expect(session.executeAll(commands(session.unreadable)).ok).toBe(true);
    expect(session.getState().pages.globex!.properties.projects).toEqual(['Film']);
    expect(session.getState().pages.acme!.properties.projects).toEqual([]);
  });

  it('guard: no skip fills all, encrypted-but-readable fills, all skipped fills none', () => {
    const current = state(
      row('film', 'projects', 'Film', { clients: ['Acme', 'Globex'] }),
      { ...row('acme', 'clients', 'Acme', { projects: [] }), encrypted: true },
      row('globex', 'clients', 'Globex', { projects: [] }),
    );
    // only unreadability skips a target; an unlocked encrypted row is
    // writable, so the fill still reaches it
    expect(fill(current)).toEqual([
      { id: 'acme', values: { projects: ['Film'] } },
      { id: 'globex', values: { projects: ['Film'] } },
    ]);
    expect(fill(current, new Set(['acme', 'globex']))).toEqual([]);
  });

  it('re-attack: self-database fill and twin targets with one locked', () => {
    const tasks = newPageMeta({
      id: 'tasks',
      parentId: null,
      title: 'Tasks',
      kind: 'database',
      database: {
        properties: [{ id: 'blocks', name: 'blocks', type: 'relation', options: [], relation: 'tasks' }],
        views: [],
      },
    });
    const self: WorkspaceState = {
      pages: Object.fromEntries(
        [
          tasks,
          row('a', 'tasks', 'A', { blocks: ['B', 'C'] }),
          row('b', 'tasks', 'B', { blocks: [] }),
          row('c', 'tasks', 'C', { blocks: [] }),
        ].map((page) => [page.id, page]),
      ),
      docs: {},
    };
    expect(
      fillBackRelation(self, 'tasks', tasks.database!.properties[0]!, 'tasks', 'blocks', new Set(['b'])),
    ).toEqual([{ id: 'c', values: { blocks: ['A'] } }]);

    // twin targets are title-keyed (wave33): the readable twin fills
    // even when its locked twin is skipped
    const twins = state(
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme1', 'clients', 'Acme', { projects: [] }),
      row('acme2', 'clients', 'Acme', { projects: [] }),
    );
    expect(fill(twins, new Set(['acme1']))).toEqual([{ id: 'acme2', values: { projects: ['Film'] } }]);
  });
});
