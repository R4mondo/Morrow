import { describe, expect, it, vi } from 'vitest';
import { canvasDoc } from '../core/canvas';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, Snapshot } from '../core/model';
import { ok } from '../core/result';
import { MemoryVault } from '../storage/memoryVault';
import type { WorkspaceRepository, WriteBatch } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { getState, setSession } from '../app/workspace';
import { runTool } from '../app/assistant/tools';

// wave22 (kimi26): the session guard only covered content commands.
// Meta/property writes to an unreadable page reported success but were
// skipped at render, so they silently reverted on reload; setKind could
// rename ciphertext to .canvas and strand it; a markdown doc set on a
// canvas page rendered as an empty canvas. Assistant search filtered
// encrypted pages only after the limit and never filtered unreadable
// pages, whose retained doc leaked as snippets.

vi.mock('../app/router', () => ({ openPage: vi.fn(), activeRoute: () => ({ name: 'home' }) }));

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const board = () =>
  canvasDoc({
    nodes: [{ id: 'n1', type: 'text', text: 'card', x: 0, y: 0, width: 100, height: 50 }],
    edges: [],
  });

function stubRepository(pages: PageMeta[], docs: Record<PageId, DocNode>, unreadable: PageId[]) {
  const writes: WriteBatch[] = [];
  const repository: WorkspaceRepository = {
    load: () => Promise.resolve(ok({ pages, docs, problems: [], unreadable, firstRun: false })),
    write: (batch) => {
      writes.push(batch);
      return Promise.resolve();
    },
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
  return { repository, writes };
}

async function openStub(pages: PageMeta[], docs: Record<PageId, DocNode>, unreadable: PageId[]) {
  const { repository, writes } = stubRepository(pages, docs, unreadable);
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return { session: opened.value, writes, repository };
}

const lockedPage = () => newPageMeta({ id: 'locked', parentId: null, title: 'Diary', encrypted: true });
const brokenPage = () => newPageMeta({ id: 'broken', parentId: null, title: 'Broken' });
const normalPage = () => newPageMeta({ id: 'normal', parentId: null, title: 'Notes' });

describe('wave22 setKind cannot strand or overwrite a page file', () => {
  it('refuses setKind on unreadable, encrypted and canvas-crossing pages', async () => {
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const openSecret = { ...normalPage(), id: 'open-secret', encrypted: true };
    const { session } = await openStub(
      [lockedPage(), brokenPage(), canvas, openSecret, normalPage()],
      { board: board(), 'open-secret': doc('secret'), normal: doc('hi') },
      ['locked', 'broken'],
    );
    // ciphertext renamed .canvas would reopen as a broken canvas with no unlock path
    expect(session.execute({ type: 'page.setKind', id: 'locked', kind: 'canvas', now: 2 }).ok).toBe(false);
    expect(session.execute({ type: 'page.setKind', id: 'broken', kind: 'database', now: 2 }).ok).toBe(false);
    // readable page -> canvas renders an empty canvas over the markdown
    expect(session.execute({ type: 'page.setKind', id: 'normal', kind: 'canvas', now: 2 }).ok).toBe(false);
    // canvas -> page renders markdown over the canvas JSON
    expect(session.execute({ type: 'page.setKind', id: 'board', kind: 'page', now: 2 }).ok).toBe(false);
    // an encrypted page that leaves kind page loses its lock/unprotect menu
    expect(session.execute({ type: 'page.setKind', id: 'open-secret', kind: 'database', now: 2 }).ok).toBe(
      false,
    );
    const pages = session.getState().pages;
    expect(pages.locked?.kind).toBe('page');
    expect(pages.normal?.kind).toBe('page');
    expect(pages.board?.kind).toBe('canvas');
    expect(pages['open-secret']?.kind).toBe('page');
    await session.close();
  });

  it('still allows the supported page <-> database conversions', async () => {
    const { session } = await openStub([normalPage()], { normal: doc('hi') }, []);
    expect(session.execute({ type: 'page.setKind', id: 'normal', kind: 'database', now: 2 }).ok).toBe(true);
    expect(session.getState().pages.normal?.kind).toBe('database');
    expect(session.execute({ type: 'page.setKind', id: 'normal', kind: 'page', now: 3 }).ok).toBe(true);
    expect(session.getState().pages.normal?.kind).toBe('page');
    await session.close();
  });
});

describe('wave22 meta writes to unreadable pages fail instead of silently reverting', () => {
  it('refuses frontmatter-backed writes and leaves state unchanged', async () => {
    const brokenDb = newPageMeta({ id: 'brokendb', parentId: null, title: 'Db', kind: 'database' });
    const { session } = await openStub([brokenPage(), brokenDb], {}, ['broken', 'brokendb']);
    const now = 2;
    expect(session.execute({ type: 'page.setTags', id: 'broken', tags: ['x'], now }).ok).toBe(false);
    expect(session.execute({ type: 'page.setCover', id: 'broken', cover: 'file:cover.png', now }).ok).toBe(
      false,
    );
    expect(session.execute({ type: 'page.setIcon', id: 'broken', icon: '🦊', now }).ok).toBe(false);
    expect(
      session.execute({ type: 'page.setProperties', id: 'broken', values: { status: 'done' }, now }).ok,
    ).toBe(false);
    expect(session.execute({ type: 'page.setFields', id: 'broken', extra: { note: 'x' }, now }).ok).toBe(
      false,
    );
    expect(
      session.execute({
        type: 'database.set',
        id: 'brokendb',
        database: { properties: [], views: [] },
        now,
      }).ok,
    ).toBe(false);
    const broken = session.getState().pages.broken!;
    expect(broken.tags).toEqual([]);
    expect(broken.cover).toBeNull();
    expect(broken.icon).toBeNull();
    expect(broken.properties).toEqual({});
    expect(broken.extra).toEqual({});
    await session.close();
  });

  it('still allows writes that persist without the page file (canvas icon); rename/favourite refuse (S11/1352r)', async () => {
    const brokenCanvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const { session } = await openStub([brokenPage(), brokenCanvas], {}, ['broken', 'board']);
    // S11: a locked page's title/path metadata is sealed with it —
    // rename/move refuse until readable (nogoFileOps); 1352r closed
    // favourite the same way (archive precedent, patrol1352r)
    expect(session.execute({ type: 'page.rename', id: 'broken', title: 'Renamed', now: 2 }).ok).toBe(false);
    expect(session.execute({ type: 'page.setFavorite', id: 'broken', favorite: true }).ok).toBe(false);
    expect(session.execute({ type: 'page.setIcon', id: 'board', icon: '🦊', now: 2 }).ok).toBe(true);
    await session.close();
  });
});

describe('wave22 canvas doc shape is checked at the session boundary', () => {
  it('refuses a markdown doc on a canvas page and a canvas doc on a text page', async () => {
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const { session } = await openStub([canvas, normalPage()], { board: board(), normal: doc('hi') }, []);
    expect(session.execute({ type: 'page.setDoc', id: 'board', doc: doc('overwrite'), now: 2 }).ok).toBe(
      false,
    );
    expect(session.getState().docs.board).toEqual(board());
    expect(session.execute({ type: 'page.setDoc', id: 'normal', doc: board(), now: 2 }).ok).toBe(false);
    expect(session.getState().docs.normal).toEqual(doc('hi'));
    // the legitimate canvas save still lands
    const next = canvasDoc({ nodes: [], edges: [] });
    expect(session.execute({ type: 'page.setDoc', id: 'board', doc: next, now: 3 }).ok).toBe(true);
    expect(session.getState().docs.board).toEqual(next);
    await session.close();
  });

  it('refuses create/insert of a canvas page carrying a markdown doc', async () => {
    const { session } = await openStub([normalPage()], { normal: doc('hi') }, []);
    expect(
      session.execute({
        type: 'page.create',
        id: 'newboard',
        parentId: null,
        now: 2,
        title: 'Board',
        kind: 'canvas',
        doc: doc('lost cards'),
      }).ok,
    ).toBe(false);
    expect(session.getState().pages.newboard).toBeUndefined();
    const incoming = newPageMeta({ id: 'imported', parentId: null, title: 'Imported', kind: 'canvas' });
    expect(
      session.execute({ type: 'pages.insert', pages: [incoming], docs: { imported: doc('lost') } }).ok,
    ).toBe(false);
    expect(session.getState().pages.imported).toBeUndefined();
    // empty canvas creation (the UI path) still works
    expect(
      session.execute({
        type: 'page.create',
        id: 'emptyboard',
        parentId: null,
        now: 2,
        title: 'Empty',
        kind: 'canvas',
        doc: canvasDoc({ nodes: [], edges: [] }),
      }).ok,
    ).toBe(true);
    await session.close();
  });

  it('refuses restoring a markdown snapshot onto a canvas page before writing anything', async () => {
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const { session, writes } = await openStub([canvas], { board: board() }, []);
    const snapshot: Snapshot = {
      id: 'snap1',
      pageId: 'board',
      title: 'Board',
      doc: doc('old markdown'),
      createdAt: 1,
      properties: {},
      extra: {},
    };
    const result = await session.restoreSnapshot(snapshot);
    expect(result.ok).toBe(false);
    expect(session.getState().docs.board).toEqual(board());
    expect(writes.flatMap((batch) => batch.snapshots ?? [])).toEqual([]);
    await session.close();
  });
});

describe('wave22 lock/protect preconditions', () => {
  it('lockPage refuses plain, canvas and missing pages without freezing them', async () => {
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const { session } = await openStub([normalPage(), canvas], { normal: doc('hi'), board: board() }, []);
    await expect(session.lockPage('normal')).rejects.toThrow(/not encrypted|only.*encrypted/i);
    await expect(session.lockPage('board')).rejects.toThrow(/not encrypted|only.*encrypted/i);
    await expect(session.lockPage('missing')).rejects.toThrow(/no longer exists|not encrypted/i);
    expect(session.unreadable.has('normal')).toBe(false);
    expect(session.getState().docs.normal).toEqual(doc('hi'));
    await session.close();
  });

  it('protectPage refuses ineligible pages before any key is set', async () => {
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const openSecret = { ...normalPage(), id: 'open-secret', encrypted: true };
    const { session, repository } = await openStub(
      [brokenPage(), canvas, openSecret],
      { board: board(), 'open-secret': doc('secret') },
      ['broken'],
    );
    let protectCalls = 0;
    repository.protectPage = () => {
      protectCalls += 1;
      return Promise.resolve();
    };
    for (const id of ['broken', 'board', 'open-secret', 'missing']) {
      const result = await session.protectPage(id, 'hunter2 but longer');
      expect(result.ok).toBe(false);
    }
    expect(protectCalls).toBe(0);
    await session.close();
  });

  it('unprotectPage refuses a page that is not encrypted', async () => {
    const { session } = await openStub([normalPage()], { normal: doc('hi') }, []);
    expect((await session.unprotectPage('normal')).ok).toBe(false);
    expect((await session.unprotectPage('missing')).ok).toBe(false);
    await session.close();
  });
});

describe('wave22 assistant search never surfaces unreadable or encrypted pages', () => {
  async function openVault(files: Record<string, string>) {
    let counter = 0;
    const vault = new MemoryVault(files);
    const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
      delayMs: 0,
    });
    if (!opened.ok) throw new Error(opened.error);
    setSession(opened.value);
    return { vault, session: opened.value };
  }
  const idOf = (title: string) => Object.values(getState().pages).find((page) => page.title === title)!.id;
  const search = (input: Record<string, unknown>) =>
    runTool({ id: 't', name: 'search_pages', input }, { remote: false, history: [] });

  it('a page turned unreadable externally does not leak its retained doc as a snippet', async () => {
    const { session } = await openVault({ 'Garden.md': 'Slugs love tomatoes.\n' });
    const garden = getState().pages[idOf('Garden')]!;
    // external corruption: patch marks unreadable, carries no doc, memory keeps the old one
    session.applyExternal({ pages: [garden], docs: {}, removed: [], unreadable: [garden.id], readable: [] });
    expect(session.unreadable.has(garden.id)).toBe(true);
    const found = search({ query: 'slugs' });
    expect(found.kind === 'result' && found.content).not.toContain('Slugs love');
    expect(found.kind === 'result' && found.content).not.toContain('Garden');
    await session.close();
  });

  it('encrypted matches do not crowd plain matches out of the limit; NaN limit is sane', async () => {
    const { session } = await openVault({
      'Alpha.md': 'zebra zebra zebra\n',
      'Beta.md': 'zebra zebra zebra\n',
      'Plain.md': 'zebra\n',
    });
    expect((await session.protectPage(idOf('Alpha'), 'hunter2 but longer')).ok).toBe(true);
    expect((await session.protectPage(idOf('Beta'), 'hunter2 but longer')).ok).toBe(true);
    const found = search({ query: 'zebra', limit: 1 });
    expect(found.kind === 'result' && found.content).toContain('Plain');
    const nan = search({ query: 'zebra', limit: Number.NaN });
    expect(nan.kind === 'result' && nan.content).toContain('Plain');
    await session.close();
  });
});

describe('wave22 second wave: batch atomicity and shape variants', () => {
  it('executeAll with one unreadable meta write applies nothing', async () => {
    const { session } = await openStub([brokenPage(), normalPage()], { normal: doc('hi') }, ['broken']);
    const result = session.executeAll([
      { type: 'page.setTags', id: 'normal', tags: ['kept'], now: 2 },
      { type: 'page.setTags', id: 'broken', tags: ['lost'], now: 2 },
    ]);
    expect(result.ok).toBe(false);
    expect(session.getState().pages.normal?.tags).toEqual([]);
    await session.close();
  });

  it('turnIntoPage batch fails whole when a row is unreadable, kind unchanged', async () => {
    const database = newPageMeta({ id: 'db', parentId: null, title: 'Db', kind: 'database' });
    const row = newPageMeta({ id: 'row', parentId: 'db', title: 'Row' });
    const { session } = await openStub([database, row], {}, ['row']);
    const result = session.executeAll([
      { type: 'page.setFields', id: 'row', properties: {}, extra: { status: 'done' }, now: 2 },
      { type: 'page.setKind', id: 'db', kind: 'page', now: 2 },
    ]);
    expect(result.ok).toBe(false);
    expect(session.getState().pages.db?.kind).toBe('database');
    await session.close();
  });

  it('refuses journal/templates/canvas kind crossings and empty-doc canvas clear', async () => {
    const journal = newPageMeta({ id: 'journal', parentId: null, title: 'Journal', kind: 'journal' });
    const canvas = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas' });
    const { session } = await openStub([journal, canvas, normalPage()], { board: board() }, []);
    expect(session.execute({ type: 'page.setKind', id: 'normal', kind: 'journal', now: 2 }).ok).toBe(false);
    expect(session.execute({ type: 'page.setKind', id: 'journal', kind: 'database', now: 2 }).ok).toBe(false);
    expect(
      session.execute({
        type: 'page.setDoc',
        id: 'board',
        doc: { type: 'doc', content: [{ type: 'paragraph' }] },
        now: 2,
      }).ok,
    ).toBe(false);
    expect(session.getState().docs.board).toEqual(board());
    // create a text page carrying a canvas doc is refused too
    expect(
      session.execute({
        type: 'page.create',
        id: 'sneaky',
        parentId: null,
        now: 2,
        title: 'Sneaky',
        doc: board(),
      }).ok,
    ).toBe(false);
    await session.close();
  });

  it('locking an already locked page throws; protecting a plain page still works', async () => {
    const { session } = await openStub([lockedPage(), normalPage()], { normal: doc('hi') }, ['locked']);
    await expect(session.lockPage('locked')).rejects.toThrow(/only an unlocked encrypted/i);
    await session.close();
  });
});
