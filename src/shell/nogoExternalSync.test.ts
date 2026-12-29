import { describe, expect, it } from 'vitest';
import { splitFrontmatter } from '../core/vault/frontmatter';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta } from '../core/model';
import { ok } from '../core/result';
import { searchWorkspace } from '../core/search';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { effectiveLevel, explicitLevel, pageIsSynthetic } from './ai';

// S2 (0212+0152+0222): external sync must not silently downgrade stamps.
// A frontmatter-only rewrite, a file dropped into the vault mid-session,
// duplicate YAML keys (last-wins), and an external file swap that locks
// or decrypts a page all used to bypass the import quarantine.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function openStub(pages: PageMeta[], docs: Record<PageId, DocNode>, unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () => Promise.resolve(ok({ pages, docs, problems: [], unreadable, firstRun: false })),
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
  return opened.value;
}

const page = (id: string, extra: Record<string, unknown> = {}, tags: string[] = []) =>
  newPageMeta({ id, parentId: null, title: id, extra, tags });

describe('S2 external frontmatter-only downgrade is quarantined', () => {
  it('classification L3 -> L0 with identical doc/title does not take effect', async () => {
    const session = await openStub([page('a', { classification: 'L3' })], { a: doc('secret body') });
    session.applyExternal({
      pages: [page('a', { classification: 'L0' })],
      docs: { a: doc('secret body') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    const after = session.getState().pages.a!;
    expect(explicitLevel(after)).toBe('L3');
    expect(after.extra.importedClassificationClaim).toBe('L0');
    await session.close();
  });

  it('unmarked (effective L3) -> L1 tag added externally is quarantined', async () => {
    const session = await openStub([page('a')], { a: doc('body') });
    session.applyExternal({
      pages: [page('a', {}, ['l1'])],
      docs: { a: doc('body') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    const after = session.getState().pages.a!;
    expect(effectiveLevel(after, session.getState())).toBe('L3');
    expect(after.tags).not.toContain('l1');
    await session.close();
  });

  it('synthetic stamp added externally is stripped, forged claim too', async () => {
    const session = await openStub([page('a', { classification: 'L3' })], { a: doc('body') });
    session.applyExternal({
      pages: [page('a', { classification: 'L3', synthetic: true, importedClassificationClaim: 'L0' })],
      docs: { a: doc('body') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    const after = session.getState().pages.a!;
    expect(pageIsSynthetic(after)).toBe(false);
    expect(after.extra.importedClassificationClaim).toBeUndefined();
    await session.close();
  });

  it('a page arriving mid-session is quarantined like an import', async () => {
    const session = await openStub([page('a', { classification: 'L3' })], { a: doc('body') });
    session.applyExternal({
      pages: [page('new', { classification: 'L1', synthetic: true })],
      docs: { new: doc('dropped in') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    const after = session.getState().pages.new!;
    expect(explicitLevel(after)).toBe('L3');
    expect(pageIsSynthetic(after)).toBe(false);
    expect(after.extra.importedClassificationClaim).toBe('L1');
    await session.close();
  });

  it('external upgrade and same-level rewrite still apply', async () => {
    const session = await openStub([page('a', { classification: 'L1' })], { a: doc('body') });
    session.applyExternal({
      pages: [page('a', { classification: 'L3' })],
      docs: { a: doc('body') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    expect(explicitLevel(session.getState().pages.a!)).toBe('L3');
    session.applyExternal({
      pages: [page('a', { classification: 'L3', note: 'kept' })],
      docs: { a: doc('body v2') },
      removed: [],
      unreadable: [],
      readable: [],
    });
    expect(session.getState().pages.a!.extra.note).toBe('kept');
    await session.close();
  });
});

describe('S2 duplicate frontmatter keys fail closed', () => {
  const read = (yaml: string) => splitFrontmatter(`---\n${yaml}\n---\nbody\n`);

  it('classification duplicate: highest wins, not last', () => {
    const split = read('classification: L3\nclassification: L0');
    const p = page('a', split.data ?? {});
    expect(explicitLevel(p)).toBe('L3');
  });

  it('classification case-variant duplicates: highest wins', () => {
    const split = read('Classification: L2\nclassification: L0');
    expect(explicitLevel(page('a', split.data ?? {}))).toBe('L2');
  });

  it('synthetic duplicate with a false: not synthetic', () => {
    const split = read('synthetic: false\nsynthetic: true');
    expect(pageIsSynthetic(page('a', split.data ?? {}))).toBe(false);
  });

  it('tags duplicate: union keeps the l3 tag', () => {
    const split = read('tags: [l3]\ntags: [l0]');
    const tags = split.data?.tags;
    expect(Array.isArray(tags) && tags).toContain('l3');
  });

  it('ordinary duplicate keys keep last-wins', () => {
    const split = read('note: first\nnote: second');
    expect(split.data?.note).toBe('second');
  });
});

describe('S2 external file swap leaves no searchable plaintext', () => {
  it('page turned unreadable/encrypted externally drops its retained doc', async () => {
    const session = await openStub([page('a', { classification: 'L3' })], { a: doc('nightingale secret') });
    const locked = { ...page('a', { classification: 'L3' }), encrypted: true };
    session.applyExternal({ pages: [locked], docs: {}, removed: [], unreadable: ['a'], readable: [] });
    expect(session.getState().docs.a).toBeUndefined();
    expect(searchWorkspace(session.getState(), 'nightingale')).toEqual([]);
    await session.close();
  });

  it('encrypted page replaced by plaintext externally is quarantined to L3', async () => {
    const locked = { ...page('a', { classification: 'L1' }), encrypted: true };
    const session = await openStub([locked], {}, ['a']);
    session.applyExternal({
      pages: [page('a', { classification: 'L1', synthetic: true })],
      docs: { a: doc('now plain') },
      removed: [],
      unreadable: [],
      readable: ['a'],
    });
    const after = session.getState().pages.a!;
    expect(after.encrypted).toBeFalsy();
    expect(explicitLevel(after)).toBe('L3');
    expect(pageIsSynthetic(after)).toBe(false);
    await session.close();
  });
});
