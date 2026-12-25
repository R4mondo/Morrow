// Read-only web demo adapter (Raymond 2026-12-25): seed in memory only,
// nothing persisted in the browser, no reset — every open reseeds the
// identical synthetic case.
import { describe, expect, it } from 'vitest';
import { canvasFromDoc } from '../core/canvas';
import { displayTitle } from '../core/model';
import { vaultIsSynthetic } from './ai';
import { canvasPages, rowsOfTitle } from './data';
import { DISCLOSURE_FILE, DisclosureLog } from './disclosure';
import seed from './seed-vault.json';
import { openWebDemo, parseSeed, seedDisclosure } from './webDemo';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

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

  it('assigns deterministic page ids, so every open reproduces the workspace', async () => {
    const first = await parseSeed();
    const second = await parseSeed();
    expect(second.pages.map((p) => p.id)).toEqual(first.pages.map((p) => p.id));
  });
});

describe('read-only web demo', () => {
  it('seeds in memory, persists nothing, and reseeds identical on reopen', async () => {
    const first = await openWebDemo();
    expect(first.persistent).toBe(false);
    expect(first.seeded).toBe(true);
    expect(rowsOfTitle(first.session.getState(), 'Chronology')).toHaveLength(19);
    const genesis = await logOf(first.session).entries();
    expect(genesis).toHaveLength(1);
    expect(genesis[0]).toMatchObject({ actor: 'system', kind: 'demo.seed' });
    expect(genesis[0]!.summary).toContain('Synthetic data only');
    expect(await logOf(first.session).verify()).toBe(true);

    // even a direct engine edit in one session cannot survive a reopen:
    // there is no browser storage behind the demo at all
    const row = rowsOfTitle(first.session.getState(), 'Chronology').find((r) =>
      displayTitle(r).includes('Impersonation email'),
    )!;
    expect(row.properties.status).toBe('disputed');
    first.session.execute({
      type: 'page.setProperties',
      id: row.id,
      values: { status: 'agreed' },
      now: Date.now(),
    });
    await first.session.flush();
    await first.session.close();

    const second = await openWebDemo();
    expect(second.persistent).toBe(false);
    expect(second.seeded).toBe(true);
    const reopened = rowsOfTitle(second.session.getState(), 'Chronology').find((r) =>
      displayTitle(r).includes('Impersonation email'),
    )!;
    expect(reopened.properties.status).toBe('disputed');
    expect((await logOf(second.session).entries()).map((e) => e.kind)).toEqual(['demo.seed']);
    await second.session.close();
  });

  it('seedDisclosure rejects when the repository has no meta storage', async () => {
    const repo = {} as WorkspaceRepository;
    await expect(seedDisclosure(repo)).rejects.toThrow(/meta/);
  });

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
});
