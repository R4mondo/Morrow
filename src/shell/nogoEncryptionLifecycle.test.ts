import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository, WriteBatch } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { explicitLevel } from './ai';
import { REVISIONS_FILE, RevisionStore, hashText } from './revisionStore';

// S5 first block (0532+0652 residual): the pending-revision sidecar
// holds marked plaintext per page and survived protect/lock, so an
// encrypted page's wording stayed readable in .morrow; and the S2
// external quarantine lived in memory only, so an external plaintext
// replacement of a ciphertext page (cloud folder, another editor)
// was trusted again after a restart.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const page = (id: string, extra: Record<string, unknown> = {}, encrypted = false) =>
  newPageMeta({ id, parentId: null, title: id, extra, encrypted });

async function openStub(
  pages: PageMeta[],
  docs: Record<PageId, DocNode>,
  unreadable: PageId[] = [],
  hooks: {
    seed?: Record<string, string>;
    failReadMeta?: () => boolean;
    onProtect?: () => Promise<void>;
  } = {},
) {
  const meta = new Map<string, string>(Object.entries(hooks.seed ?? {}));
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
    readMeta: (name) =>
      hooks.failReadMeta?.()
        ? Promise.reject(new Error('disk read failed'))
        : Promise.resolve(meta.get(name) ?? null),
    writeMeta: (name, text) => {
      meta.set(name, text);
      return Promise.resolve();
    },
    protectPage: () => hooks.onProtect?.() ?? Promise.resolve(),
    unprotectPage: () => {},
    lockPage: () => {},
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return { session: opened.value, meta, writes };
}

const pendingFor = (word: string) => ({
  marked: `Case {--[id=r1]${word}--}{++[id=r1]revised ${word}++} end`,
  pending: {
    revisionIds: ['r1'],
    baseVersion: 1,
    baseHash: hashText(`Case ${word} end`),
    from: word,
    to: `revised ${word}`,
    suggestedAt: '2026-12-21T00:00:00.000Z',
  },
  tracking: true,
});

async function seedRevisions(
  meta: Map<string, string>,
  entries: Record<string, ReturnType<typeof pendingFor>>,
) {
  const store = new RevisionStore({
    read: () => Promise.resolve(meta.get(REVISIONS_FILE) ?? null),
    write: (text) => {
      meta.set(REVISIONS_FILE, text);
      return Promise.resolve();
    },
  });
  for (const [id, state] of Object.entries(entries)) await store.save(id, state);
  return store;
}

describe('S5 revision sidecar does not outlive encryption', () => {
  it('protecting a page purges its pending revisions, keeps others', async () => {
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' }), page('b', { classification: 'L1' })],
      { a: doc('secret body'), b: doc('other body') },
    );
    const store = await seedRevisions(meta, {
      a: pendingFor('secretword'),
      b: pendingFor('otherword'),
    });
    const result = await session.protectPage('a', 'correct horse');
    expect(result.ok).toBe(true);
    expect((await store.load('a')).marked).toBeNull();
    expect((await store.load('a')).pending).toBeNull();
    expect(meta.get(REVISIONS_FILE)).not.toContain('secretword');
    expect(meta.get(REVISIONS_FILE)).not.toContain('revised secretword');
    expect((await store.load('b')).marked).toContain('otherword');
    await session.close();
  });

  it('locking an unlocked encrypted page purges its pending revisions', async () => {
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' }, true)],
      { a: doc('secret body') },
    );
    const store = await seedRevisions(meta, { a: pendingFor('secretword') });
    await session.lockPage('a');
    expect((await store.load('a')).marked).toBeNull();
    expect(meta.get(REVISIONS_FILE) ?? '').not.toContain('revised secretword');
    await session.close();
  });

  it('revisions are never written for an encrypted page', async () => {
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' }, true), page('b', { classification: 'L1' })],
      { a: doc('secret body'), b: doc('other body') },
    );
    const store = new RevisionStore({
      read: () => session.readMeta(REVISIONS_FILE),
      write: (text) => session.writeMeta(REVISIONS_FILE, text),
    });
    await store.save('a', pendingFor('secretword'));
    await store.save('b', pendingFor('otherword'));
    expect(meta.get(REVISIONS_FILE) ?? '').not.toContain('secretword');
    expect(meta.get(REVISIONS_FILE) ?? '').toContain('otherword');
    await session.close();
  });
});

describe('S5 external quarantine is persisted to disk', () => {
  it('plaintext replacing ciphertext is written back quarantined', async () => {
    const { session, writes } = await openStub(
      [page('a', { classification: 'L3' }, true)],
      {},
      ['a'],
    );
    session.applyExternal({
      pages: [page('a', { classification: 'L0' })],
      docs: { a: doc('now plain secret') },
      removed: [],
      unreadable: [],
      readable: ['a'],
    });
    const after = session.getState().pages.a!;
    expect(explicitLevel(after)).toBe('L3');
    await session.flush();
    const written = writes.flatMap((batch) => batch.pages).find((p) => p.id === 'a');
    expect(written).toBeDefined();
    expect(explicitLevel(written!)).toBe('L3');
    expect(written!.extra.importedClassificationClaim).toBe('L0');
    await session.close();
  });

  it('a frontmatter-only downgrade is written back, a same-level edit is not', async () => {
    const { session, writes } = await openStub([page('a', { classification: 'L3' })], {
      a: doc('body'),
    });
    session.applyExternal({
      pages: [page('a', { classification: 'L1' })],
      docs: { a: doc('body') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    await session.flush();
    expect(writes.flatMap((batch) => batch.pages).some((p) => p.id === 'a')).toBe(true);
    writes.length = 0;
    session.applyExternal({
      pages: [page('a', { classification: 'L3', note: 'kept' })],
      docs: { a: doc('body v2') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    await session.flush();
    expect(writes.flatMap((batch) => batch.pages).some((p) => p.id === 'a')).toBe(false);
    await session.close();
  });
});

describe('1222 D1-D3 sidecar purge fails closed and migrates', () => {
  it('D1: a sidecar read failure blocks protect and lock, plaintext not left behind a success', async () => {
    let failRead = false;
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' }), page('b', { classification: 'L3' }, true)],
      { a: doc('secret body'), b: doc('secret body') },
      [],
      { failReadMeta: () => failRead },
    );
    await seedRevisions(meta, { a: pendingFor('secretword'), b: pendingFor('otherword') });
    failRead = true;
    const result = await session.protectPage('a', 'correct horse');
    expect(result.ok).toBe(false);
    expect(session.getState().pages.a!.encrypted).toBe(false);
    await expect(session.lockPage('b')).rejects.toThrow();
    expect(session.unreadable.has('b')).toBe(false);
    await session.close();
  });

  it('D2: a sidecar save inside the protect window does not resurrect the purged entry', async () => {
    let sessionRef: WorkspaceSession | null = null;
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' })],
      { a: doc('secret body') },
      [],
      {
        onProtect: async () => {
          // RevisionStore read-modify-write landing mid-protect, with
          // the pre-purge content it read earlier
          const stale = JSON.stringify({
            version: 1,
            docs: { a: pendingFor('secretword') },
          });
          await sessionRef!.writeMeta(REVISIONS_FILE, stale);
        },
      },
    );
    sessionRef = session;
    await seedRevisions(meta, { a: pendingFor('secretword') });
    const result = await session.protectPage('a', 'correct horse');
    expect(result.ok).toBe(true);
    expect(session.getState().pages.a!.encrypted).toBe(true);
    expect(meta.get(REVISIONS_FILE) ?? '').not.toContain('secretword');
    await session.close();
  });

  it('D3: opening a session migrates away sidecar entries for already-encrypted pages', async () => {
    const seed = JSON.stringify({
      version: 1,
      docs: { a: pendingFor('secretword'), b: pendingFor('otherword') },
    });
    const { session, meta } = await openStub(
      [page('a', { classification: 'L3' }, true), page('b', { classification: 'L1' })],
      { b: doc('other body') },
      ['a'],
      { seed: { [REVISIONS_FILE]: seed } },
    );
    expect(meta.get(REVISIONS_FILE) ?? '').not.toContain('secretword');
    expect(meta.get(REVISIONS_FILE) ?? '').toContain('otherword');
    await session.close();
  });
});
