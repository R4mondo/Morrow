import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, Snapshot } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { explicitLevel, pageIsSynthetic, questionLevel } from './ai';

// S3 (0252+0312+0732): history must not be a downgrade/preview channel.
// Restoring an old version silently restored its low stamps, a trashed
// page could be rewritten through restore, and a locked encrypted
// page's pre-encryption versions previewed in plain text.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const snapshot = (pageId: PageId, extra: Record<string, unknown>): Snapshot => ({
  id: `snap-${pageId}`,
  pageId,
  title: pageId,
  doc: doc('old wording'),
  createdAt: 1,
  properties: {},
  extra,
});

async function openStub(
  pages: PageMeta[],
  docs: Record<PageId, DocNode>,
  unreadable: PageId[] = [],
  snapshots: Snapshot[] = [],
) {
  const repository: WorkspaceRepository = {
    load: () => Promise.resolve(ok({ pages, docs, problems: [], unreadable, firstRun: false })),
    write: () => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: (pageId) => Promise.resolve(snapshots.filter((s) => s.pageId === pageId)),
    allSnapshots: () => Promise.resolve(snapshots),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

const page = (id: string, extra: Record<string, unknown> = {}) =>
  newPageMeta({ id, parentId: null, title: id, extra });

describe('S3 history restore/preview fail closed', () => {
  it('restore does not silently downgrade stamps to the old version', async () => {
    const session = await openStub([page('a', { classification: 'L3' })], { a: doc('current') });
    const result = await session.restoreSnapshot(
      snapshot('a', { classification: 'L1', synthetic: true }),
    );
    expect(result.ok).toBe(true);
    const after = session.getState().pages.a!;
    expect(explicitLevel(after)).toBe('L3');
    expect(pageIsSynthetic(after)).toBe(false);
    expect(after.extra.importedClassificationClaim).toBe('L1');
    await session.close();
  });

  it('restore of a same-level version keeps its stamps', async () => {
    const session = await openStub([page('a', { classification: 'L2' })], { a: doc('current') });
    const result = await session.restoreSnapshot(snapshot('a', { classification: 'L2', note: 'old' }));
    expect(result.ok).toBe(true);
    expect(session.getState().pages.a!.extra.note).toBe('old');
    expect(explicitLevel(session.getState().pages.a!)).toBe('L2');
    await session.close();
  });

  it('a trashed page cannot be rewritten through restore', async () => {
    const trashed = { ...page('a', { classification: 'L3' }), trashedAt: 5 };
    const session = await openStub([trashed], { a: doc('current') });
    const result = await session.restoreSnapshot(snapshot('a', { classification: 'L3' }));
    expect(result.ok).toBe(false);
    expect(session.getState().docs.a).toEqual(doc('current'));
    await session.close();
  });

  it('locked encrypted/unreadable page history is not previewable', async () => {
    const locked = { ...page('a'), encrypted: true };
    const session = await openStub([locked, page('b')], {}, ['a', 'b'], [
      snapshot('a', {}),
      snapshot('b', {}),
    ]);
    expect(await session.listSnapshots('a')).toEqual([]);
    expect(await session.listSnapshots('b')).toEqual([]);
    await session.close();
  });

  it('verbatim quote of deleted history wording carries its old level', () => {
    const current = page('a', { classification: 'L1' });
    const state = { pages: { a: current }, docs: { a: doc('hearing listed in June') } };
    const old = {
      ...snapshot('a', { classification: 'L3' }),
      doc: doc('the settlement reserve figure is GBP 410000 exactly'),
    };
    const quote = 'Explain: the settlement reserve figure is GBP 410000 exactly';
    expect(questionLevel(state, quote)).toBe('L1');
    expect(questionLevel(state, quote, [old])).toBe('L3');
  });

  it('open page history still lists', async () => {
    const session = await openStub([page('a')], { a: doc('current') }, [], [snapshot('a', {})]);
    expect(await session.listSnapshots('a')).toHaveLength(1);
    await session.close();
  });
});
