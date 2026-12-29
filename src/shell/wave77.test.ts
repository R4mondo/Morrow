// wave77 (kimi26): changing a two-way relation to another type
// left the other side of the pair pointing back at a prop that is
// no longer a relation — normalizeProp strips the changed prop's
// own relation/backProp, but nothing unlinked the back side, so
// its TwoWay switch still read on, edits there synced nowhere,
// and changing the prop back to relation revived the pairing
// from that side alone: unlinking there reached into the fresh
// any-page relation. RelationTarget and TwoWay already unlink
// the back side when a pairing ends; a type change must do the
// same, in the same batch. Same sweep: display/max were the only
// type-specific fields normalizeProp did not gate on type, so a
// number changed to text kept its progress bar and resurrected
// it on return, unlike formula/notify/wrap (green pins below).
import { describe, expect, it } from 'vitest';
import { changePropType, setValue } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropDef, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const db = (id: string, title: string, properties: PropDef[]) =>
  newPageMeta({ id, parentId: null, title, kind: 'database', database: { properties, views: [] } });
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
  getState().pages[dbId]!.database!.properties.find((item) => item.id === propId)!;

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

describe('wave77 changePropType drops type-specific residue and unlinks the back side', () => {
  it('A1: two-way relation to text strips both sides of the pairing, values stay', async () => {
    await open(pair());
    expect(changePropType('clients', 'links', 'text')).toBe(true);
    const forward = propOf('clients', 'links');
    expect(forward.type).toBe('text');
    expect(forward.relation).toBeUndefined();
    expect(forward.backProp).toBeUndefined();
    const back = propOf('projects', 'back');
    expect(back.type).toBe('relation');
    expect(back.relation).toBe('clients');
    expect(back.backProp).toBeUndefined();
    expect(getState().pages.acme!.properties.links).toBe('Apollo');
    expect(getState().pages.apollo!.properties.back).toEqual(['Acme']);
  });

  it('A2: relation to text and back is a fresh any-page relation, no resurrection', async () => {
    await open(pair());
    changePropType('clients', 'links', 'text');
    expect(changePropType('clients', 'links', 'relation')).toBe(true);
    const forward = propOf('clients', 'links');
    expect(forward.relation).toBeUndefined();
    expect(forward.backProp).toBeUndefined();
    // the dead pairing must not sync from the old back side either:
    // unlinking there must not reach into the fresh relation
    setValue('apollo', 'back', []);
    expect(getState().pages.acme!.properties.links).toEqual(['Apollo']);
  });

  it('A3: formula with notify changed away and back resurrects nothing', async () => {
    await open([
      db('clients', 'Clients', [
        {
          id: 'score',
          name: 'Score',
          type: 'formula',
          options: [],
          formula: '1 + 1',
          notify: true,
          notifyWhen: '2',
        },
      ]),
      row('acme', 'clients', 'Acme', {}),
    ]);
    expect(changePropType('clients', 'score', 'text')).toBe(true);
    const asText = propOf('clients', 'score');
    expect(asText.formula).toBeUndefined();
    expect(asText.notify).toBeUndefined();
    expect(asText.notifyWhen).toBeUndefined();
    expect(changePropType('clients', 'score', 'formula')).toBe(true);
    const back = propOf('clients', 'score');
    expect(back.formula).toBeUndefined();
    expect(back.notify).toBeUndefined();
  });

  it('A4: plain relation target does not ride through another type', async () => {
    await open([
      db('clients', 'Clients', [
        { id: 'links', name: 'Projects', type: 'relation', options: [], relation: 'projects' },
      ]),
      db('projects', 'Projects', []),
      row('acme', 'clients', 'Acme', { links: ['Apollo'] }),
    ]);
    changePropType('clients', 'links', 'number');
    expect(propOf('clients', 'links').relation).toBeUndefined();
    changePropType('clients', 'links', 'relation');
    expect(propOf('clients', 'links').relation).toBeUndefined();
  });

  it('A5: a same-database pair unlinks its sibling in the one schema write', async () => {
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
    expect(changePropType('tasks', 'blocks', 'text')).toBe(true);
    expect(propOf('tasks', 'blocks').backProp).toBeUndefined();
    expect(propOf('tasks', 'blockedBy').type).toBe('relation');
    expect(propOf('tasks', 'blockedBy').backProp).toBeUndefined();
    expect(getState().pages.b!.properties.blockedBy).toEqual(['A']);
  });

  it('A6: a self two-way relation (backProp is itself) changes cleanly', async () => {
    await open([
      db('tasks', 'Tasks', [
        { id: 'links', name: 'Links', type: 'relation', options: [], relation: 'tasks', backProp: 'links' },
      ]),
      row('a', 'tasks', 'A', { links: ['B'] }),
      row('b', 'tasks', 'B', { links: ['A'] }),
    ]);
    expect(changePropType('tasks', 'links', 'text')).toBe(true);
    expect(propOf('tasks', 'links').relation).toBeUndefined();
    expect(propOf('tasks', 'links').backProp).toBeUndefined();
  });

  it('A7: wrap and display/max do not ride into types that do not show them', async () => {
    await open([
      db('clients', 'Clients', [
        { id: 'note', name: 'Note', type: 'text', options: [], wrap: true },
        { id: 'pct', name: 'Pct', type: 'number', options: [], display: 'bar', max: 50 },
      ]),
      row('acme', 'clients', 'Acme', { note: 'hi', pct: 10 }),
    ]);
    changePropType('clients', 'note', 'number');
    expect(propOf('clients', 'note').wrap).toBeUndefined();
    changePropType('clients', 'pct', 'text');
    expect(propOf('clients', 'pct').display).toBeUndefined();
    expect(propOf('clients', 'pct').max).toBeUndefined();
  });

  it('A8: an unreadable target database does not poison the type change', async () => {
    await open(pair(), ['projects']);
    expect(changePropType('clients', 'links', 'text')).toBe(true);
    expect(propOf('clients', 'links').type).toBe('text');
    expect(propOf('clients', 'links').backProp).toBeUndefined();
    expect(getState().pages.acme!.properties.links).toBe('Apollo');
  });

  it('B1 guard: number to formula keeps the shared display, same type keeps formula', async () => {
    await open([
      db('clients', 'Clients', [
        { id: 'pct', name: 'Pct', type: 'number', options: [], display: 'bar', max: 50 },
        { id: 'score', name: 'Score', type: 'formula', options: [], formula: '1 + 1', notify: true },
      ]),
      row('acme', 'clients', 'Acme', { pct: 10 }),
    ]);
    expect(changePropType('clients', 'pct', 'formula')).toBe(true);
    expect(propOf('clients', 'pct').display).toBe('bar');
    expect(propOf('clients', 'pct').max).toBe(50);
    expect(changePropType('clients', 'score', 'formula')).toBe(true);
    expect(propOf('clients', 'score').formula).toBe('1 + 1');
    expect(propOf('clients', 'score').notify).toBe(true);
  });

  it('C1: a back prop already repointed at another prop is not stripped', async () => {
    const pages = pair();
    pages[1] = db('projects', 'Projects', [
      { id: 'back', name: 'Clients', type: 'relation', options: [], relation: 'clients', backProp: 'other' },
    ]);
    await open(pages);
    expect(changePropType('clients', 'links', 'text')).toBe(true);
    expect(propOf('projects', 'back').backProp).toBe('other');
  });

  it('B2 guard: relation to select still learns options, select to relation keeps titles', async () => {
    await open(pair());
    expect(changePropType('clients', 'links', 'select')).toBe(true);
    expect(propOf('clients', 'links').options.map((option) => option.name)).toEqual(['Apollo']);
    expect(propOf('clients', 'links').backProp).toBeUndefined();
    expect(propOf('projects', 'back').backProp).toBeUndefined();
    expect(changePropType('clients', 'links', 'relation')).toBe(true);
    expect(getState().pages.acme!.properties.links).toEqual(['Apollo']);
    expect(propOf('clients', 'links').relation).toBeUndefined();
  });
});
