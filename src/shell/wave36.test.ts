// wave36 (kimi26): an automation that sets a multi-select stored the
// bare option id, but every reader of a multi-select value expects a
// list — the chips, formatValue and prop() all saw nothing, and the
// vault writer dropped the value on save. The same shape mismatch
// applied to file-defined automations setting a number or checkbox
// from a string literal. Attack first, then the values are coerced to
// the shape the target property holds, the way formula results
// already are.
import { describe, expect, it } from 'vitest';
import { automationValues } from '../core/automations';
import type { Automation } from '../core/automations';
import { formatValue } from '../core/database';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageMeta, PropValue } from '../core/model';
import { ok } from '../core/result';
import { writeProperty } from '../core/vault/pageFile';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { clearPropertyHistory, getState, run, setSession } from '../app/workspace';

const database: DatabaseDef = {
  properties: [
    {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [{ id: 'done', name: 'Done', color: 'green' }],
    },
    {
      id: 'tags',
      name: 'Tags',
      type: 'multiSelect',
      options: [
        { id: 'urgent', name: 'Urgent', color: 'red' },
        { id: 'later', name: 'Later', color: 'gray' },
      ],
    },
    { id: 'score', name: 'Score', type: 'number', options: [] },
    { id: 'flag', name: 'Flag', type: 'checkbox', options: [] },
    {
      id: 'lane',
      name: 'Lane',
      type: 'select',
      options: [{ id: 'fast', name: 'Fast', color: 'blue' }],
    },
  ],
  views: [],
  automations: [
    { id: 'a', when: { prop: 'status', value: 'done' }, then: { prop: 'tags', value: 'urgent' } },
  ],
};

async function open(pages: PageMeta[]) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((page) => [page.id, emptyDoc()])),
          problems: [],
          unreadable: [],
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

describe('wave36 automation values take the shape of the property they set', () => {
  it('setting a multi-select stores a list the readers and the vault can see', async () => {
    const db = newPageMeta({
      id: 'tasks',
      parentId: null,
      title: 'Tasks',
      kind: 'database',
      database,
    });
    const row = newPageMeta({ id: 'task', parentId: 'tasks', title: 'Task' });
    await open([db, row]);
    run({ type: 'page.setProperties', id: 'task', values: { status: 'done' }, now: 10 });
    expect(props('task').tags).toEqual(['urgent']);
    const tags = database.properties.find((prop) => prop.id === 'tags')!;
    expect(formatValue(tags, props('task').tags!)).toBe('Urgent');
    expect(writeProperty(tags, props('task').tags!)).toEqual(['Urgent']);
  });

  it('a row created already at the watched value gets the same list', async () => {
    const db = newPageMeta({
      id: 'tasks',
      parentId: null,
      title: 'Tasks',
      kind: 'database',
      database,
    });
    await open([db]);
    run({
      type: 'page.create',
      id: 'task',
      parentId: 'tasks',
      title: 'Task',
      now: 10,
      properties: { status: 'done' },
    });
    expect(props('task').tags).toEqual(['urgent']);
  });

  it('number and checkbox literals from a file are coerced, unusable ones skipped', () => {
    const withAutomations = (automations: Automation[]): DatabaseDef => ({
      ...database,
      automations,
    });
    const set = (then: Automation['then']) =>
      automationValues(
        withAutomations([{ id: 'a', when: { prop: 'status', value: 'done' }, then }]),
        {},
        { status: 'done' },
        '2026-12-19',
      );
    expect(set({ prop: 'score', value: '5' })).toEqual({ score: 5 });
    expect(set({ prop: 'score', value: 'soon' })).toEqual({});
    expect(set({ prop: 'flag', value: 'true' })).toEqual({ flag: true });
    expect(set({ prop: 'flag', value: 'false' })).toEqual({ flag: false });
    // a select keeps its bare option id, a multi-select clear stays a clear
    expect(set({ prop: 'lane', value: 'fast' })).toEqual({ lane: 'fast' });
    expect(
      automationValues(
        withAutomations([
          { id: 'a', when: { prop: 'status', value: 'done' }, then: { prop: 'tags', value: null } },
        ]),
        { tags: ['later'] },
        { status: 'done', tags: ['later'] },
        '2026-12-19',
      ),
    ).toEqual({ tags: null });
  });

  it('guard: an automation already satisfied by the list value does not rewrite it', () => {
    const before: Record<string, PropValue> = { tags: ['urgent'] };
    const after: Record<string, PropValue> = { status: 'done', tags: ['urgent'] };
    expect(automationValues(database, before, after, '2026-12-19')).toEqual({});
  });

  it('re-attack: replacing an existing list, and a formula feeding a multi-select', () => {
    // the set replaces the list the row had, it does not append to it
    expect(
      automationValues(database, { tags: ['later'] }, { status: 'done', tags: ['later'] }, '2026-12-19'),
    ).toEqual({ tags: ['urgent'] });
    // a formula result for a multi-select is a name the property can hold
    const formulaDb: DatabaseDef = {
      ...database,
      automations: [
        {
          id: 'a',
          when: { prop: 'status', value: 'done' },
          then: { prop: 'tags', value: null, formula: '"urgent"' },
        },
      ],
    };
    expect(automationValues(formulaDb, {}, { status: 'done' }, '2026-12-19', () => 'urgent')).toEqual({
      tags: ['urgent'],
    });
  });
});
