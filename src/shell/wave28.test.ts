// wave28 (kimi26): restore doc file references + snapshot cover GC.
// Attack first: wave27 dropped a restored cover whose file was not in
// the backup, but the same dangling/cross-wired reference inside the
// doc body (image, attachment, canvas file card, kept card) restored
// as-is — onto whatever different local file held that id. And a
// snapshot never recorded the cover, so the old cover file had no
// version reference keeping it alive, no backup carriage, and no
// delete-forever GC candidate once the cover changed.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { dropMissingFileRefs, fileIdsInDoc } from '../core/doc';
import { emptyWorkspace, newPageMeta } from '../core/model';
import type { DocNode, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import { backupFileIds, planRestore, snapshotFileIds } from '../core/portability';
import { openRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const read = (path: string) => readFileSync(path, 'utf8');
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode> = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs,
});
const para = (text: string): DocNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

describe('wave28 restored doc references never dangle onto a local file', () => {
  const body: DocNode = {
    type: 'doc',
    content: [
      para('words'),
      {
        type: 'image',
        attrs: { fileId: 'attachments/elsewhere.png', alt: 'exhibit', src: 'https://example.invalid/x.png' },
      },
      { type: 'image', attrs: { fileId: 'attachments/carried.png', alt: 'kept' } },
      { type: 'fileAttachment', attrs: { fileId: 'attachments/missing.pdf', name: 'bundle.pdf', size: 9 } },
      {
        type: 'canvas',
        attrs: {
          nodes: [
            { id: 'c1', type: 'file', file: 'attachments/card.png', x: 0, y: 0, width: 10, height: 10 },
            { id: 'c2', type: 'file', file: 'attachments/carried.png', x: 0, y: 0, width: 10, height: 10 },
          ],
          edges: [{ id: 'e1', fromNode: 'c1', toNode: 'c2' }],
          keptNodes: [
            {
              id: 'k1',
              type: 'file',
              file: 'attachments/kept-missing.png',
              x: 0,
              y: 0,
              width: 10,
              height: 10,
            },
          ],
        },
      },
    ],
  };

  it('missing image/attachment/canvas references are unlinked and said; carried ones keep', () => {
    const backup = {
      pages: [page('a', { title: 'A' })],
      docs: { a: body },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(
      emptyWorkspace(),
      backup,
      () => `new${n++}`,
      new Set(),
      new Set(['attachments/carried.png']),
    );
    const doc = plan.docs.a!;
    // only the carried file is still referenced, anywhere in the doc
    expect(fileIdsInDoc(doc)).toEqual(['attachments/carried.png']);
    const image = doc.content![1]!;
    expect(image.attrs).toMatchObject({ fileId: null, alt: 'exhibit' });
    // the smuggled src must not go live once the fileId is unlinked
    expect(image.attrs?.src ?? null).toBeNull();
    const attachment = doc.content![3]!;
    expect(attachment.attrs).toMatchObject({ fileId: null, name: 'bundle.pdf' });
    const canvas = doc.content![4]!;
    const nodes = canvas.attrs!.nodes as Array<Record<string, unknown>>;
    // the missing card stays as a text card under the same id, so its
    // edges survive; the carried card is untouched
    expect(nodes[0]).toMatchObject({ id: 'c1', type: 'text' });
    expect(String(nodes[0]!.text)).toContain('card.png');
    expect(nodes[1]).toMatchObject({ id: 'c2', type: 'file', file: 'attachments/carried.png' });
    const kept = canvas.attrs!.keptNodes as Array<Record<string, unknown>>;
    expect(kept[0]).toMatchObject({ id: 'k1', type: 'text' });
    expect(plan.problems.join(' ')).toMatch(/attachment/i);
    // the backup's own doc object is not mutated by planning
    expect(fileIdsInDoc(body)).toContain('attachments/elsewhere.png');
  });

  it('a differing carried file keeps its reference for the fresh-id remap (guard)', () => {
    const backup = {
      pages: [page('a', { title: 'A' })],
      docs: { a: { type: 'doc', content: [{ type: 'image', attrs: { fileId: 'f1', alt: '' } }] } },
      files: [],
      problems: [],
    };
    const plan = planRestore(emptyWorkspace(), backup, () => 'copy0', new Set(['f1']), new Set(['f1']));
    expect(fileIdsInDoc(plan.docs.a!)).toEqual(['f1']);
    expect(plan.problems).toEqual([]);
  });

  it('an identical page already here still skips, unlinked references or not (guard)', () => {
    const existing = stateOf([page('a', { title: 'A' })], { a: body });
    const backup = { pages: [page('a', { title: 'A' })], docs: { a: body }, files: [], problems: [] };
    const plan = planRestore(existing, backup, () => 'copy0', new Set(), new Set());
    expect(plan.pages).toEqual([]);
    expect(plan.skipped).toBe(1);
  });

  it('legacy copy unlinks what it could not copy, snapshots included (wiring)', () => {
    const source = read('src/app/legacy.ts');
    expect(source).toMatch(/dropMissingFileRefs/);
    expect(source).toMatch(/snapshotFileIds/);
  });
});

describe('wave28 a snapshot records the cover it versions', () => {
  const snapshot = (pageId: string, cover: string | null): Snapshot => ({
    id: `snap-${pageId}`,
    pageId,
    title: pageId,
    doc: { type: 'doc', content: [para('old')] },
    createdAt: 1,
    cover,
  });

  it('snapshotFileIds counts doc files and the cover, never a gradient', () => {
    expect([...snapshotFileIds([snapshot('a', 'attachments/old-cover.png')])]).toEqual([
      'attachments/old-cover.png',
    ]);
    expect([...snapshotFileIds([snapshot('a', 'gradient-3')])]).toEqual([]);
    expect([...snapshotFileIds([snapshot('a', null)])]).toEqual([]);
  });

  it('backup carries a carried page snapshot cover; encrypted/deleted stay out', () => {
    const state = stateOf([
      page('open', { cover: 'attachments/current.png' }),
      page('secret', { encrypted: true }),
    ]);
    const ids = backupFileIds(state, [
      snapshot('open', 'attachments/old-cover.png'),
      snapshot('secret', 'attachments/secret-cover.png'),
      snapshot('ghost', 'attachments/ghost-cover.png'),
    ]);
    expect([...ids].sort()).toEqual(['attachments/current.png', 'attachments/old-cover.png']);
  });

  it('GC and delete-forever candidates go through the snapshot collector (wiring)', () => {
    const source = read('src/app/operations.ts');
    // wave29: state rides along so snapshot files-property values resolve
    // slice3: GC reads the shared fileUseIndex, which folds snapshots in
    expect(source).toMatch(/fileUseIndex\(getState\(\), await session\.allSnapshots\(\), session\.unreadable\)/);
    expect(source).toMatch(/filesOfWithHistory/);
  });

  it('vault history keeps and sanitises the cover, dedupe sees it (wiring)', () => {
    const source = read('src/storage/vaultRepository.ts');
    expect(source).toMatch(/validCover\(snapshot\.cover\)/);
    expect(source).toMatch(/item\.cover/);
  });

  it('the history diff shows a cover change (wiring)', () => {
    expect(read('src/app/components/HistoryDialog.tsx')).toMatch(/snapshot\.cover/);
  });
});

describe('wave28 restoring a version restores its cover', () => {
  const names: string[] = [];
  let count = 0;
  afterEach(async () => {
    while (names.length) {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(names.pop()!);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      });
    }
  });
  const open = async (): Promise<WorkspaceSession> => {
    const name = `morrow-wave28-${count++}`;
    names.push(name);
    const session = await WorkspaceSession.open(await openRepository(name));
    if (!session.ok) throw new Error(session.error);
    return session.value;
  };
  const doc = (text: string): DocNode => ({ type: 'doc', content: [para(text)] });

  it('snapshotOf records the cover; restore brings it back and keeps the replaced cover', async () => {
    const session = await open();
    session.execute({ type: 'page.create', id: 'p', parentId: null, now: 1, title: 'Notes' });
    session.execute({ type: 'page.setCover', id: 'p', cover: 'attachments/first.png', now: 2 });
    session.execute({ type: 'page.setDoc', id: 'p', doc: doc('first draft'), now: 3 });
    await session.flush();
    const versions = await session.listSnapshots('p');
    expect(versions).toHaveLength(1);
    expect(versions[0]!.cover).toBe('attachments/first.png');

    session.execute({ type: 'page.setCover', id: 'p', cover: 'gradient-4', now: 4 });
    const restored = await session.restoreSnapshot(versions[0]!);
    expect(restored.ok).toBe(true);
    expect(session.getState().pages.p!.cover).toBe('attachments/first.png');
    // the version kept before restoring holds the cover it replaced
    const after = await session.listSnapshots('p');
    expect(after.map((version) => version.cover)).toContain('gradient-4');
    await session.close();
  });

  it('a version kept before covers were recorded leaves the cover alone (guard)', async () => {
    const session = await open();
    session.execute({ type: 'page.create', id: 'p', parentId: null, now: 1, title: 'Notes' });
    session.execute({ type: 'page.setCover', id: 'p', cover: 'attachments/now.png', now: 2 });
    session.execute({ type: 'page.setDoc', id: 'p', doc: doc('words'), now: 3 });
    await session.flush();
    const legacy: Snapshot = {
      id: 'old',
      pageId: 'p',
      title: 'Notes',
      doc: doc('older words'),
      createdAt: 1,
    };
    const restored = await session.restoreSnapshot(legacy);
    expect(restored.ok).toBe(true);
    expect(session.getState().pages.p!.cover).toBe('attachments/now.png');
    await session.close();
  });
});

describe('wave28 re-attack from another angle', () => {
  it('nested references unlink too; reserved and empty ids behave', () => {
    const nested: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'callout',
          attrs: { tone: 'note' },
          content: [
            { type: 'image', attrs: { fileId: '.morrow/history/secret.png', alt: 'x' } },
            { type: 'image', attrs: { fileId: '', alt: 'empty' } },
            { type: 'image', attrs: { fileId: null, src: 'https://example.invalid/y.png', alt: 'web' } },
            { type: 'futureBlock', attrs: { fileId: 'attachments/unknown.png' } },
          ],
        },
      ],
    };
    const { doc, dropped } = dropMissingFileRefs(nested, new Set());
    expect(dropped).toEqual(['.morrow/history/secret.png']);
    const inner = doc.content![0]!.content!;
    expect(inner[0]!.attrs).toMatchObject({ fileId: null, alt: 'x' });
    // already-unlinked and web pictures are not this rule's business,
    // and an unknown node's attrs ride verbatim (read-only, uncounted)
    expect(inner[1]!.attrs).toMatchObject({ fileId: '' });
    expect(inner[2]!.attrs).toMatchObject({ src: 'https://example.invalid/y.png' });
    expect(inner[3]!.attrs).toMatchObject({ fileId: 'attachments/unknown.png' });
  });

  it('a gradient-named picture as a snapshot cover still counts as a file', () => {
    const snap: Snapshot = {
      id: 's',
      pageId: 'a',
      title: 'a',
      doc: { type: 'doc', content: [para('old')] },
      createdAt: 1,
      cover: 'gradient-3.png',
    };
    expect([...snapshotFileIds([snap])]).toEqual(['gradient-3.png']);
  });

  it('a version recording an unacceptable cover refuses whole, writing nothing', async () => {
    const name = `morrow-wave28-attack-${Math.random().toString(36).slice(2)}`;
    const session = await WorkspaceSession.open(await openRepository(name));
    if (!session.ok) throw new Error(session.error);
    const s = session.value;
    s.execute({ type: 'page.create', id: 'p', parentId: null, now: 1, title: 'Notes' });
    s.execute({ type: 'page.setCover', id: 'p', cover: 'attachments/now.png', now: 2 });
    s.execute({ type: 'page.setDoc', id: 'p', doc: { type: 'doc', content: [para('words')] }, now: 3 });
    await s.flush();
    const before = await s.listSnapshots('p');
    const crafted: Snapshot = {
      id: 'crafted',
      pageId: 'p',
      title: 'Notes',
      doc: { type: 'doc', content: [para('crafted words')] },
      createdAt: 1,
      cover: 'https://example.invalid/cover.png',
    };
    const restored = await s.restoreSnapshot(crafted);
    expect(restored.ok).toBe(false);
    expect(s.getState().pages.p!.cover).toBe('attachments/now.png');
    expect(JSON.stringify(s.getState().docs.p)).toContain('words');
    expect(await s.listSnapshots('p')).toHaveLength(before.length);
    await s.close();
  });

  it('a cover-only change is version-worthy for keepVersion', async () => {
    const name = `morrow-wave28-attack-${Math.random().toString(36).slice(2)}`;
    const session = await WorkspaceSession.open(await openRepository(name));
    if (!session.ok) throw new Error(session.error);
    const s = session.value;
    s.execute({ type: 'page.create', id: 'p', parentId: null, now: 1, title: 'Notes' });
    s.execute({ type: 'page.setCover', id: 'p', cover: 'attachments/first.png', now: 2 });
    s.execute({ type: 'page.setDoc', id: 'p', doc: { type: 'doc', content: [para('words')] }, now: 3 });
    await s.flush();
    s.execute({ type: 'page.setCover', id: 'p', cover: 'attachments/second.png', now: 4 });
    await s.keepVersion('p');
    const versions = await s.listSnapshots('p');
    expect(versions.map((version) => version.cover)).toContain('attachments/second.png');
    await s.close();
  });
});
