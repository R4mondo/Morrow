// wave39 (kimi26): reconcileBackRelations skipped the arriving row
// itself unconditionally, while backRelationUpdates skips a self
// link only when the back property is the same property. In a
// self-database pair (blocks/blockedBy) a row that links to itself
// therefore reached the other side on a direct edit but not when it
// arrived by restore, rename or move — the same final forward value
// left the back side filled or empty depending on the path taken.
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { clearPropertyHistory, getState, run, setSession } from '../app/workspace';

const tasksDb = (backProp = 'blockedBy') =>
  newPageMeta({
    id: 'tasks',
    parentId: null,
    title: 'Tasks',
    kind: 'database',
    database: {
      properties: [
        { id: 'blocks', name: 'blocks', type: 'relation', options: [], relation: 'tasks', backProp },
        ...(backProp === 'blockedBy'
          ? [
              {
                id: 'blockedBy',
                name: 'blockedBy',
                type: 'relation' as const,
                options: [],
                relation: 'tasks',
                backProp: 'blocks',
              },
            ]
          : []),
      ],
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

const props = (id: string) => getState().pages[id]!.properties;

describe('wave39 a self link reconciles on arrival like a direct edit', () => {
  it('restoring a trashed row that blocks itself fills the back side', async () => {
    await open([tasksDb(), row('a', 'tasks', 'A', { blocks: ['A'], blockedBy: [] }, 5)]);
    run({ type: 'page.restore', id: 'a' });
    expect(props('a').blocks).toEqual(['A']);
    expect(props('a').blockedBy).toEqual(['A']);
  });

  it('restoring a trashed row blocked by itself fills the forward side', async () => {
    await open([tasksDb(), row('a', 'tasks', 'A', { blocks: [], blockedBy: ['A'] }, 5)]);
    run({ type: 'page.restore', id: 'a' });
    expect(props('a').blockedBy).toEqual(['A']);
    expect(props('a').blocks).toEqual(['A']);
  });

  it('renaming onto the dangling title its own link names fills the back side', async () => {
    await open([tasksDb(), row('a', 'tasks', 'A', { blocks: ['Bee'], blockedBy: [] })]);
    run({ type: 'page.rename', id: 'a', title: 'Bee', now: 10 });
    expect(props('a').blocks).toEqual(['Bee']);
    expect(props('a').blockedBy).toEqual(['Bee']);
  });

  it('guard: a direct edit already did this, and same-property self links stay single', async () => {
    await open([tasksDb(), row('a', 'tasks', 'A', { blocks: [], blockedBy: [] })]);
    run({ type: 'page.setProperties', id: 'a', values: { blocks: ['A'] }, now: 10 });
    expect(props('a').blockedBy).toEqual(['A']);

    // the symmetric same-property pair has no second side to fill
    await open([tasksDb('blocks'), row('a', 'tasks', 'A', { blocks: ['A'] }, 5)]);
    run({ type: 'page.restore', id: 'a' });
    expect(props('a').blocks).toEqual(['A']);
  });

  it('guard: a live twin carrying the title keeps the self link ambiguous', async () => {
    await open([
      tasksDb(),
      row('a', 'tasks', 'A', { blocks: ['A'], blockedBy: [] }, 5),
      row('twin', 'tasks', 'A', { blocks: [], blockedBy: [] }),
    ]);
    run({ type: 'page.restore', id: 'a' });
    expect(props('a').blockedBy).toEqual([]);
    expect(props('twin').blockedBy).toEqual([]);
  });

  it('re-attack: moving into the database and case-folded self titles', async () => {
    await open([tasksDb(), row('a', null, 'A', { blocks: ['A'], blockedBy: [] })]);
    run({ type: 'page.move', id: 'a', parentId: 'tasks' });
    expect(props('a').blockedBy).toEqual(['A']);

    await open([tasksDb(), row('a', 'tasks', 'A', { blocks: [' a '], blockedBy: [] }, 5)]);
    run({ type: 'page.restore', id: 'a' });
    expect(props('a').blockedBy).toEqual(['A']);
  });
});
