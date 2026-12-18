// Day 5 web try-it adapter: seed into IndexedDB (fake-indexeddb via
// test-setup), reopen with edits + disclosure intact, reset reseeds, and
// a storage failure still opens the demo in memory, honestly labelled.
import { describe, expect, it } from 'vitest';
import { canvasFromDoc } from '../core/canvas';
import { displayTitle } from '../core/model';
import { vaultIsSynthetic } from './ai';
import { canvasPages, rowsOfTitle } from './data';
import { DISCLOSURE_FILE, DisclosureLog } from './disclosure';
import seed from './seed-vault.json';
import { openWebDemo, parseSeed, resetWebDemo, seedDisclosure } from './webDemo';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

let counter = 0;
const dbName = () => `whoop-test-${++counter}-${Date.now()}`;

const logOf = (session: Awaited<ReturnType<typeof openWebDemo>>['session']) =>
  new DisclosureLog({
    read: () => session.readMeta(DISCLOSURE_FILE),
    write: (text) => session.writeMeta(DISCLOSURE_FILE, text),
  });

describe('Aldermere seed', () => {
  it('is marked synthetic and parses through the engine to the full case', async () => {
    expect(seed.synthetic).toBe(true);
    expect(seed.license).toBe('CC BY 4.0');
    expect(Object.keys(seed.files)).toHaveLength(54);
    expect(seed.files['Home.md']).toContain('Synthetic data only');

    const { pages, docs } = await parseSeed();
    expect(pages).toHaveLength(54);
    const state = { pages: Object.fromEntries(pages.map((p) => [p.id, p])), docs };
    expect(rowsOfTitle(state, 'Chronology')).toHaveLength(19);
    expect(rowsOfTitle(state, 'Timetable')).toHaveLength(5);
    const boards = canvasPages(state);
    expect(boards).toHaveLength(1);
    expect(canvasFromDoc(docs[boards[0]!.id]).nodes).toHaveLength(14);
    // the AI layer's own synthetic check passes on the seeded records,
    // so Demo mode may use them and must say so
    expect(vaultIsSynthetic(state)).toBe(true);
  });

  it('assigns deterministic page ids, so a reset reproduces the workspace', async () => {
    const first = await parseSeed();
    const second = await parseSeed();
    expect(second.pages.map((p) => p.id)).toEqual(first.pages.map((p) => p.id));
  });
});

describe('web demo over IndexedDB', () => {
  it('seeds on first open, then reopens with edits and disclosure intact', async () => {
    const name = dbName();
    const first = await openWebDemo({ dbName: name });
    expect(first.persistent).toBe(true);
    expect(first.seeded).toBe(true);
    expect(rowsOfTitle(first.session.getState(), 'Chronology')).toHaveLength(19);

    // genesis disclosure line: the seeding itself is on the record
    const log = logOf(first.session);
    const genesis = await log.entries();
    expect(genesis).toHaveLength(1);
    expect(genesis[0]).toMatchObject({ actor: 'system', kind: 'demo.seed' });
    expect(genesis[0]!.summary).toContain('Synthetic data only');
    expect(await log.verify()).toBe(true);

    // edit like the shell does, and log it like the shell does
    const row = rowsOfTitle(first.session.getState(), 'Chronology').find((r) =>
      displayTitle(r).includes('Impersonation email'),
    )!;
    expect(row.properties.status).toBe('disputed');
    const edited = first.session.execute({
      type: 'page.setProperties',
      id: row.id,
      values: { status: 'agreed' },
      now: Date.now(),
    });
    expect(edited.ok).toBe(true);
    await log.append('user', 'edit', 'Chronology: "Impersonation email" status Disputed -> Agreed');
    await first.session.flush();
    await first.session.close();

    // refresh: same database, no reseed, edit and log still there
    const second = await openWebDemo({ dbName: name });
    expect(second.persistent).toBe(true);
    expect(second.seeded).toBe(false);
    const reopened = rowsOfTitle(second.session.getState(), 'Chronology').find((r) =>
      displayTitle(r).includes('Impersonation email'),
    )!;
    expect(reopened.properties.status).toBe('agreed');
    const entries = await logOf(second.session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['demo.seed', 'edit']);
    expect(await logOf(second.session).verify()).toBe(true);
    await second.session.close();
  });

  it('reset deletes the database and the next open reseeds clean', async () => {
    const name = dbName();
    const first = await openWebDemo({ dbName: name });
    const row = rowsOfTitle(first.session.getState(), 'Chronology')[0]!;
    first.session.execute({
      type: 'page.setProperties',
      id: row.id,
      values: { status: 'agreed' },
      now: Date.now(),
    });
    await logOf(first.session).append('user', 'edit', 'will be reset away');
    await first.session.flush();

    await resetWebDemo(first.session, name);

    const second = await openWebDemo({ dbName: name });
    expect(second.seeded).toBe(true);
    const entries = await logOf(second.session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['demo.seed']);
    await second.session.close();
  });

  // W-07: a repository without meta storage must fail loudly, never
  // resolve as if the disclosure line had been persisted.
  it('seedDisclosure rejects when the repository has no meta storage', async () => {
    const repo = {} as WorkspaceRepository;
    await expect(seedDisclosure(repo)).rejects.toThrow(/meta/);
  });

  it('a meta-less repository does not open as a persistent seeded demo', async () => {
    const stub = {
      load: async () => ({
        ok: true as const,
        value: { pages: [], docs: {}, problems: [], unreadable: [], firstRun: true },
      }),
      write: async () => {},
      markInitialized: async () => {},
      putFiles: async () => [],
      getFile: async () => null,
      listFiles: async () => [],
      deleteFiles: async () => {},
      close: () => {},
    } as unknown as WorkspaceRepository;
    const demo = await openWebDemo({ dbName: dbName(), openRepo: async () => stub });
    // seeding the disclosure log failed, so the demo must degrade to the
    // honestly-labelled in-memory mode instead of claiming persistence
    // with a silently empty log
    expect(demo.persistent).toBe(false);
    const entries = await logOf(demo.session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['demo.seed']);
    await demo.session.close();
  });

  // W-07, shell path: session meta accessors must not silently no-op
  // when the repository cannot persist meta (the shell's disclosure
  // adapter goes through these).
  it('session readMeta/writeMeta reject when the repository has no meta storage', async () => {
    const stub = {
      load: async () => ({
        ok: true as const,
        value: { pages: [], docs: {}, problems: [], unreadable: [], firstRun: true },
      }),
      write: async () => {},
      markInitialized: async () => {},
      putFiles: async () => [],
      getFile: async () => null,
      listFiles: async () => [],
      deleteFiles: async () => {},
      close: () => {},
    } as unknown as WorkspaceRepository;
    const opened = await WorkspaceSession.open(stub, { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    await expect(opened.value.readMeta(DISCLOSURE_FILE)).rejects.toThrow(/meta/);
    await expect(opened.value.writeMeta(DISCLOSURE_FILE, 'x\n')).rejects.toThrow(/meta/);
    await opened.value.close();
  });

  it('opens in memory when storage fails, and says it is not persistent', async () => {
    const demo = await openWebDemo({
      dbName: dbName(),
      openRepo: () => Promise.reject(new Error('IndexedDB blocked')),
    });
    expect(demo.persistent).toBe(false);
    expect(demo.seeded).toBe(true);
    expect(rowsOfTitle(demo.session.getState(), 'Chronology')).toHaveLength(19);
    expect(canvasPages(demo.session.getState())).toHaveLength(1);
    const entries = await logOf(demo.session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['demo.seed']);
    expect(await logOf(demo.session).verify()).toBe(true);
    await demo.session.close();
  });
});
