import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, Snapshot } from '../core/model';
import { ok } from '../core/result';
import { MemoryVault } from './memoryVault';
import { openRepository } from './repository';
import type { WorkspaceRepository, WriteBatch } from './repository';
import { WorkspaceSession } from './session';
import { VaultRepository } from './vaultRepository';

// W-01/W-02: the unreadable/encrypted guard must hold on every command path
// (execute and executeAll alike) and again at the repository write boundary,
// so a locked or corrupt page can never be rewritten or snapshotted in plain text.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const snapshot = (pageId: PageId, text: string): Snapshot => ({
  id: `snap-${pageId}`,
  pageId,
  title: 'Secret title',
  doc: doc(text),
  createdAt: 1,
  properties: {},
  extra: {},
});

interface Stub {
  repository: WorkspaceRepository;
  writes: WriteBatch[];
}

function stubRepository(
  pages: PageMeta[],
  docs: Record<PageId, DocNode>,
  unreadable: PageId[],
): Stub {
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

async function openStub(
  pages: PageMeta[],
  docs: Record<PageId, DocNode>,
  unreadable: PageId[],
): Promise<{ session: WorkspaceSession; writes: WriteBatch[]; repository: WorkspaceRepository }> {
  const { repository, writes } = stubRepository(pages, docs, unreadable);
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return { session: opened.value, writes, repository };
}

const lockedPage = () =>
  newPageMeta({ id: 'locked', parentId: null, title: 'Diary', encrypted: true });
const brokenPage = () => newPageMeta({ id: 'broken', parentId: null, title: 'Broken' });
const normalPage = () => newPageMeta({ id: 'normal', parentId: null, title: 'Notes' });

describe('W-01 executeAll honours the unreadable guard', () => {
  it('rejects setDoc on a locked encrypted page and writes nothing for it', async () => {
    const { session, writes } = await openStub([lockedPage(), normalPage()], { normal: doc('hi') }, [
      'locked',
    ]);
    const result = session.executeAll([
      { type: 'page.setDoc', id: 'normal', doc: doc('edited'), now: 2 },
      { type: 'page.setDoc', id: 'locked', doc: doc('plain overwrite'), now: 2 },
    ]);
    expect(result.ok).toBe(false);
    // atomic: the innocent first command is not applied either
    expect(session.getState().docs.locked).toBeUndefined();
    expect(session.getState().docs.normal).toEqual(doc('hi'));
    await session.flush();
    expect(writes.flatMap((batch) => batch.docs.map((record) => record.id))).not.toContain('locked');
    await session.close();
  });

  it('rejects setDoc and task.setChecked on a corrupt unreadable page', async () => {
    const { session, writes } = await openStub([brokenPage()], {}, ['broken']);
    expect(
      session.executeAll([{ type: 'page.setDoc', id: 'broken', doc: doc('overwrite'), now: 1 }]).ok,
    ).toBe(false);
    const checked = session.executeAll([
      { type: 'task.setChecked', pageId: 'broken', index: 0, checked: true, now: 1 },
    ]);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.error).toMatch(/protected/);
    expect(session.getState().docs.broken).toBeUndefined();
    await session.flush();
    expect(writes).toEqual([]);
    await session.close();
  });

  it('still applies a batch of setDoc commands to normal pages', async () => {
    const other = newPageMeta({ id: 'other', parentId: null, title: 'Other' });
    const { session, writes } = await openStub([normalPage(), other], {}, []);
    const result = session.executeAll([
      { type: 'page.setDoc', id: 'normal', doc: doc('one'), now: 2 },
      { type: 'page.setDoc', id: 'other', doc: doc('two'), now: 2 },
    ]);
    expect(result.ok).toBe(true);
    expect(session.getState().docs.normal).toEqual(doc('one'));
    expect(session.getState().docs.other).toEqual(doc('two'));
    await session.flush();
    expect(writes.flatMap((batch) => batch.docs.map((record) => record.id)).sort()).toEqual([
      'normal',
      'other',
    ]);
    await session.close();
  });

  it('rejects duplicating or re-flagging an unreadable or encrypted page', async () => {
    const { session } = await openStub(
      [lockedPage(), { ...normalPage(), id: 'open-secret', encrypted: true }],
      { 'open-secret': doc('secret') },
      ['locked'],
    );
    expect(session.execute({ type: 'page.duplicate', id: 'locked', newId: 'copy1', now: 2 }).ok).toBe(
      false,
    );
    // a copy would inherit encrypted:true with a plain doc and no key
    expect(
      session.execute({ type: 'page.duplicate', id: 'open-secret', newId: 'copy2', now: 2 }).ok,
    ).toBe(false);
    expect(session.execute({ type: 'page.setEncrypted', id: 'locked', encrypted: false, now: 2 }).ok).toBe(
      false,
    );
    expect(session.getState().pages.copy1).toBeUndefined();
    expect(session.getState().pages.copy2).toBeUndefined();
    await session.close();
  });

  it('rejects inserting an encrypted page with a plain doc', async () => {
    const { session } = await openStub([normalPage()], {}, []);
    const incoming = newPageMeta({ id: 'imported', parentId: null, title: 'Imported', encrypted: true });
    const result = session.execute({
      type: 'pages.insert',
      pages: [incoming],
      docs: { imported: doc('plain import') },
    });
    expect(result.ok).toBe(false);
    expect(session.getState().pages.imported).toBeUndefined();
    await session.close();
  });
});

describe('storage P2-4 deletion commands honour the unreadable guard', () => {
  it('rejects trash, deleteForever and trash.empty for unreadable pages', async () => {
    const trashedLocked = { ...lockedPage(), trashedAt: 5 };
    const { session } = await openStub([brokenPage(), trashedLocked], {}, ['broken', 'locked']);
    expect(session.execute({ type: 'page.trash', id: 'broken', now: 6 }).ok).toBe(false);
    expect(session.executeAll([{ type: 'page.trash', id: 'broken', now: 6 }]).ok).toBe(false);
    expect(session.execute({ type: 'page.deleteForever', id: 'locked' }).ok).toBe(false);
    expect(session.execute({ type: 'trash.empty' }).ok).toBe(false);
    expect(session.getState().pages.broken?.trashedAt).toBeNull();
    expect(session.getState().pages.locked).toBeDefined();
    await session.close();
  });

  it('rejects deleteForever of a trashed parent whose child is unreadable', async () => {
    const parent = { ...newPageMeta({ id: 'parent', parentId: null, title: 'Folder' }), trashedAt: 5 };
    const child = newPageMeta({ id: 'locked', parentId: 'parent', title: 'Diary', encrypted: true });
    const { session } = await openStub([parent, child], {}, ['locked']);
    expect(session.execute({ type: 'page.deleteForever', id: 'parent' }).ok).toBe(false);
    expect(session.getState().pages.parent).toBeDefined();
    expect(session.getState().pages.locked).toBeDefined();
    await session.close();
  });

  it('still trashes and deletes normal pages', async () => {
    const { session } = await openStub([normalPage()], { normal: doc('hi') }, []);
    expect(session.execute({ type: 'page.trash', id: 'normal', now: 2 }).ok).toBe(true);
    expect(session.execute({ type: 'page.deleteForever', id: 'normal' }).ok).toBe(true);
    expect(session.getState().pages.normal).toBeUndefined();
    await session.close();
  });
});

describe('W-02 snapshots never keep a plain copy of an encrypted page', () => {
  it('rejects importSnapshots for an encrypted page, accepts normal ones', async () => {
    const secret = { ...normalPage(), id: 'secret', encrypted: true };
    const { session, writes } = await openStub(
      [secret, normalPage()],
      { secret: doc('secret'), normal: doc('hi') },
      [],
    );
    await expect(session.importSnapshots([snapshot('secret', 'secret')])).rejects.toThrow(/encrypted/);
    expect(writes.flatMap((batch) => batch.snapshots ?? [])).toEqual([]);
    await session.importSnapshots([snapshot('normal', 'hi')]);
    expect(writes.flatMap((batch) => (batch.snapshots ?? []).map((item) => item.pageId))).toEqual([
      'normal',
    ]);
    await session.close();
  });

  it('rejects restoreSnapshot for an encrypted page without writing a plain current version', async () => {
    const secret = { ...normalPage(), id: 'secret', encrypted: true };
    const { session, writes } = await openStub([secret], { secret: doc('current secret') }, []);
    const result = await session.restoreSnapshot(snapshot('secret', 'old secret'));
    expect(result.ok).toBe(false);
    expect(session.getState().docs.secret).toEqual(doc('current secret'));
    expect(writes.flatMap((batch) => batch.snapshots ?? [])).toEqual([]);
    await session.close();
  });

  it('rejects restoreSnapshot for an unreadable page without writing a snapshot', async () => {
    const { session, writes } = await openStub([lockedPage()], {}, ['locked']);
    const result = await session.restoreSnapshot(snapshot('locked', 'old secret'));
    expect(result.ok).toBe(false);
    expect(session.getState().docs.locked).toBeUndefined();
    expect(writes.flatMap((batch) => batch.snapshots ?? [])).toEqual([]);
    await session.close();
  });
});

describe('repository.write second layer (indexeddb)', () => {
  it('refuses a plain doc or snapshot for an encrypted page', async () => {
    const name = `morrow-guard-${Date.now()}`;
    const repository = await openRepository(name);
    try {
      const secret = { ...normalPage(), id: 'secret', encrypted: true };
      // the page meta alone is fine, it carries no content
      await repository.write({ pages: [secret, normalPage()], docs: [], removed: [] });
      await expect(
        repository.write({ pages: [], docs: [{ id: 'secret', doc: doc('plain') }], removed: [] }),
      ).rejects.toThrow(/encrypted/);
      // snapshot-only batches carry no state, the stored meta must still be consulted
      await expect(
        repository.write({ pages: [], docs: [], removed: [], snapshots: [snapshot('secret', 'plain')] }),
      ).rejects.toThrow(/encrypted/);
      // normal pages are unaffected
      await repository.write({
        pages: [],
        docs: [{ id: 'normal', doc: doc('hi') }],
        removed: [],
        snapshots: [snapshot('normal', 'hi')],
      });
    } finally {
      repository.close();
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      });
    }
  });
});

describe('repository.write second layer (vault)', () => {
  it('refuses a plain doc for a locked page and any snapshot of an encrypted page', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    let counter = 0;
    const repository = new VaultRepository(vault, () => `id${++counter}`);
    const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    const session = opened.value;
    const diary = Object.values(session.getState().pages)[0]!.id;
    expect((await session.protectPage(diary, 'hunter2 but longer')).ok).toBe(true);
    await session.lockPage(diary);
    const state = session.getState();
    await expect(
      repository.write({ pages: [], docs: [{ id: diary, doc: doc('plain overwrite') }], removed: [], state }),
    ).rejects.toThrow(/locked|encrypted/);
    await expect(
      repository.write({ pages: [], docs: [], removed: [], snapshots: [snapshot(diary, 'plain')], state }),
    ).rejects.toThrow(/locked|encrypted/);
    expect(vault.text('Diary.md')).not.toContain('plain');
    expect([...vault.files.keys()].some((path) => path.startsWith('.morrow/history/'))).toBe(false);
    await session.close();
  });
});

describe('wave2 session guard (kimi26)', () => {
  it('direct setEncrypted without a key is refused; external removal clears stale unreadable', async () => {
    const { session } = await openStub([normalPage()], { normal: doc('hi') }, []);
    expect(session.execute({ type: 'page.setEncrypted', id: 'normal', encrypted: true, now: 1 }).ok).toBe(false);
    const locked = { ...normalPage(), id: 'gone', encrypted: true };
    const second = await openStub([locked], {}, ['gone']);
    second.session.applyExternal({ pages: [], docs: {}, removed: ['gone'], unreadable: [], readable: [] });
    const inserted = second.session.execute({
      type: 'pages.insert',
      pages: [{ ...normalPage(), id: 'gone' }],
      docs: { gone: doc('fresh') },
    });
    expect(inserted.ok).toBe(true);
    expect(second.session.execute({ type: 'page.setDoc', id: 'gone', doc: doc('edit'), now: 2 }).ok).toBe(true);
  });
});

describe('R1 flush failure never flips encryption state open (kimi26)', () => {
  it('unprotect rolls back to encrypted when the save fails; key kept', async () => {
    const secret = { ...normalPage(), id: 'secret', encrypted: true };
    const { session, writes, repository } = await openStub([secret], { secret: doc('secret') }, []);
    let failWrites = true;
    let unprotectCalls = 0;
    repository.write = (batch) => {
      if (failWrites) return Promise.reject(new Error('disk full'));
      writes.push(batch);
      return Promise.resolve();
    };
    repository.unprotectPage = () => {
      unprotectCalls += 1;
    };
    const result = await session.unprotectPage('secret');
    expect(result.ok).toBe(false);
    // memory must not claim plain while disk still holds ciphertext:
    // a later retry would otherwise write the page out in plain text
    expect(session.getState().pages.secret?.encrypted).toBe(true);
    expect(unprotectCalls).toBe(0);
    failWrites = false;
    expect(await session.flush()).toBe(true);
    const lastPages = writes.flatMap((batch) => batch.pages).filter((p) => p.id === 'secret');
    expect(lastPages.at(-1)?.encrypted).toBe(true);
    await session.close();
  });

  it('lock leaves the page unlocked and readable when the save fails', async () => {
    const secret = { ...normalPage(), id: 'secret', encrypted: true };
    const { session, repository } = await openStub([secret], { secret: doc('secret') }, []);
    let lockCalls = 0;
    repository.write = () => Promise.reject(new Error('disk full'));
    repository.lockPage = () => {
      lockCalls += 1;
    };
    session.execute({ type: 'page.setDoc', id: 'secret', doc: doc('edited secret'), now: 2 });
    await expect(session.lockPage('secret')).rejects.toThrow(/left unlocked/);
    expect(session.getState().docs.secret).toEqual(doc('edited secret'));
    expect(lockCalls).toBe(0);
    await session.close();
  });

  it('protect stays encrypted in memory when the post-flip save fails', async () => {
    const { session, writes, repository } = await openStub([normalPage()], { normal: doc('hi') }, []);
    let failWrites = true;
    repository.write = (batch) => {
      if (failWrites) return Promise.reject(new Error('disk full'));
      writes.push(batch);
      return Promise.resolve();
    };
    repository.protectPage = () => Promise.resolve();
    const result = await session.protectPage('normal', 'hunter2 but longer');
    expect(result.ok).toBe(false);
    // fail-closed direction: never fall back to plain once a key exists
    expect(session.getState().pages.normal?.encrypted).toBe(true);
    failWrites = false;
    expect(await session.flush()).toBe(true);
    const lastPages = writes.flatMap((batch) => batch.pages).filter((p) => p.id === 'normal');
    expect(lastPages.at(-1)?.encrypted).toBe(true);
    await session.close();
  });
});
