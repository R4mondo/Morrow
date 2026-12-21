// wave57 (kimi26): automations on retained rows (the face wave55/56
// left). Attack first with a strong-policy hypothesis — no retained
// class triggers or teaches an automation, and arrival at the watched
// value fires: 8 red, 2 green. Adjudicated by the wave49 definite
// criterion, no red is an encoded policy leaking one class, so
// production code is unchanged and the reds are pinned as features
// for the owner call:
//
// Green already (encoded): an unreadable row's direct edit is
// guard-refused so nothing triggers, and adding an automation goes
// through updateDatabase, whose wave42 choke point keeps a locked
// row's retained values out of adoption — they neither teach schema
// options nor set off the new automation. The panel likewise only
// offers schema options as when/then choices, never row values.
//
// Red but excluded: a bulk batch containing an unreadable row is
// refused whole (guard + toast, wave55 — the user targeted that row,
// unlike the wave34/41/42 sync/adopt paths that drop untargeted
// locked rows), and an encrypted-but-unlocked row triggers like any
// readable row (wave42 parity: only unreadability skips).
//
// Red and unencoded (registered, not fixed): archived and trashed
// rows trigger on a deliberate property edit (trashed aligns with
// wave34's deliberate-edit rule for back relations; archived rows
// still sit in the table); a readable row triggers from its
// unreadable database's retained definition (in-session only — at
// load the definition is an empty shell, the same retained-meta
// family as wave47①); and an automation formula's rollup reads a
// locked row's retained amount through the unfiltered related
// lookup and materialises it onto a readable row, where publish /
// export then carry it — the aggregate family of wave47① (dashboard
// sums already count retained values), so skipping retained rows in
// the lookup is the owner's aggregate call, not a one-class fix.
//
// Arrival at the watched value does not fire — move into the
// database, restore, duplicate, insert, external rewrite, and
// unlock revealing status=done all leave the then-property unset.
// That is the wave36 arrival/secondary-trigger family already
// registered; the unlock instance is pinned here. Contrast: a
// readable row whose extra frontmatter is adopted in the same batch
// that adds the automation does fire, because adoption writes
// setFields through runAll.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TODAY } from '../core/automations';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageMeta } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { updateDatabase } from '../app/components/database/data';
import { clearPropertyHistory, getState, run, runAll, setSession } from '../app/workspace';

const database: DatabaseDef = {
  properties: [
    {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'open', name: 'Open', color: 'gray' },
        { id: 'done', name: 'Done', color: 'green' },
      ],
    },
    { id: 'finished', name: 'Finished on', type: 'date', options: [] },
    { id: 'amount', name: 'Amount', type: 'number', options: [] },
    { id: 'score', name: 'Score', type: 'number', options: [] },
    { id: 'rel', name: 'Rel', type: 'relation', options: [], relation: 'tasks' },
  ],
  views: [],
  automations: [
    { id: 'a', when: { prop: 'status', value: 'done' }, then: { prop: 'finished', value: TODAY } },
    {
      id: 'b',
      when: { prop: 'status', value: 'done' },
      then: { prop: 'score', value: null, formula: 'rollup("Rel", "Amount", "sum")' },
    },
  ],
};
const db = (fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id: 'tasks', parentId: null, title: 'Tasks', kind: 'database', database, ...fields });
const row = (id: string, fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: 'tasks', title: id, ...fields });

async function open(pages: PageMeta[], unreadable: string[] = [], extra: Partial<WorkspaceRepository> = {}) {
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
    ...extra,
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}
const props = (id: string) => getState().pages[id]!.properties;
const done = (id: string) => run({ type: 'page.setProperties', id, values: { status: 'done' }, now: 10 });

describe('wave57 automations on retained rows: encoded guards hold, rest registered', () => {
  it('unreadable row: direct edit guard-refused, batch refused whole, nothing triggers', async () => {
    await open(
      [db(), row('open-row'), row('locked', { encrypted: true, properties: { status: 'open' } })],
      ['locked'],
    );
    expect(done('locked').ok).toBe(false);
    expect(props('locked').finished).toBeUndefined();
    const batch = runAll([
      { type: 'page.setProperties', id: 'open-row', values: { status: 'done' }, now: 10 },
      { type: 'page.setProperties', id: 'locked', values: { status: 'done' }, now: 10 },
    ]);
    expect(batch.ok).toBe(false);
    expect(props('open-row').status).toBeUndefined();
    expect(props('open-row').finished).toBeUndefined();
  });

  it('adding an automation: locked retained values neither teach nor trigger; readable adoption fires', async () => {
    const bare: DatabaseDef = { ...database, automations: [] };
    await open(
      [
        db({ database: bare }),
        row('locked', {
          encrypted: true,
          properties: { status: 'done' },
          extra: { Status: 'SecretStage' },
        }),
        row('plain', { extra: { Status: 'Done' } }),
      ],
      ['locked'],
    );
    expect(updateDatabase('tasks', (current) => ({ ...current, automations: database.automations }))).toBe(
      true,
    );
    expect(props('locked').finished).toBeUndefined();
    const status = getState().pages['tasks']!.database!.properties.find((p) => p.id === 'status')!;
    expect(status.options.map((o) => o.name)).not.toContain('SecretStage');
    // the readable row's adopted value arrives via setFields in the
    // same runAll, so the new automation fires on it
    expect(props('plain').status).toBe('done');
    expect(props('plain').finished).toBeDefined();
  });

  it('encrypted-but-unlocked row triggers like a readable row (wave42 parity)', async () => {
    await open([db(), row('vault', { encrypted: true, properties: { status: 'open' } })]);
    expect(done('vault').ok).toBe(true);
    expect(props('vault').finished).toBeDefined();
  });

  it('unencoded: archived and trashed rows trigger on a deliberate edit', async () => {
    await open([
      db(),
      row('arch', { archivedAt: 5, properties: { status: 'open' } }),
      row('trash', { trashedAt: 5, properties: { status: 'open' } }),
    ]);
    expect(done('arch').ok).toBe(true);
    expect(props('arch').finished).toBeDefined();
    expect(done('trash').ok).toBe(true);
    expect(props('trash').finished).toBeDefined();
  });

  it('unencoded: a readable row triggers from its unreadable database retained definition', async () => {
    await open([db(), row('open-row', { properties: { status: 'open' } })], ['tasks']);
    expect(done('open-row').ok).toBe(true);
    expect(props('open-row').finished).toBeDefined();
  });

  it('rollup formula no longer materialises a locked row retained amount (0612 P0-2)', async () => {
    // superseded pin: the related lookup now excludes encrypted/
    // unreadable/effectively-trashed rows, so the retained amount
    // cannot land on a readable row and ride publish/export out
    await open(
      [
        db(),
        row('open-row', { properties: { status: 'open', rel: ['locked'] } }),
        row('locked', { encrypted: true, properties: { status: 'done', amount: 888002 } }),
      ],
      ['locked'],
    );
    expect(done('open-row').ok).toBe(true);
    expect(props('open-row').score).toBe(0);
  });

  it('arrival at the watched value does not fire (wave36 family, unlock instance included)', async () => {
    const session = await open(
      [
        db(),
        newPageMeta({ id: 'stray', parentId: null, title: 'stray', properties: { status: 'done' } }),
        row('trash', { trashedAt: 5, properties: { status: 'done' } }),
        row('locked', { encrypted: true, properties: { status: 'open' } }),
      ],
      ['locked'],
      {
        unlockPage: (id) =>
          Promise.resolve(
            ok({
              page: row(id, { encrypted: true, properties: { status: 'done' } }),
              doc: emptyDoc(),
            }),
          ),
      },
    );
    expect(run({ type: 'page.move', id: 'stray', parentId: 'tasks' }).ok).toBe(true);
    expect(props('stray').finished).toBeUndefined();
    expect(run({ type: 'page.restore', id: 'trash' }).ok).toBe(true);
    expect(props('trash').finished).toBeUndefined();
    expect(run({ type: 'page.duplicate', id: 'trash', newId: 'copy', now: 10 }).ok).toBe(true);
    expect(props('copy').finished).toBeUndefined();
    const inserted = row('inserted', { properties: { status: 'done' } });
    expect(run({ type: 'pages.insert', pages: [inserted], docs: { inserted: emptyDoc() } }).ok).toBe(true);
    expect(props('inserted').finished).toBeUndefined();
    const external = row('stray', { properties: { status: 'done' } });
    session.applyExternal({
      pages: [external],
      docs: {},
      removed: [],
      unreadable: [],
      readable: [],
    });
    expect(props('stray').finished).toBeUndefined();
    expect((await session.unlockPage('locked', 'pw')).ok).toBe(true);
    expect(props('locked').status).toBe('done');
    expect(props('locked').finished).toBeUndefined();
  });

  it('no retained-class check is encoded in the trigger path or the panel choices', () => {
    const workspace = readFileSync('src/app/workspace.ts', 'utf8');
    const trigger = workspace.slice(workspace.indexOf('function runAutomations'));
    expect(trigger.slice(0, trigger.indexOf('\n}\n'))).not.toMatch(
      /unreadable|encrypted|archivedAt|trashedAt/,
    );
    const panel = readFileSync('src/app/components/database/AutomationsPanel.tsx', 'utf8');
    // when/then choices come from the schema only, never row values
    expect(panel).toMatch(/prop\.options\.map/);
    expect(panel).not.toMatch(/rowsOf|optionsFromValues/);
  });
});
