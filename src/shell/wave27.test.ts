// wave27 (kimi26): cover references + search-index consistency.
// Attack first: a cover is a file reference like any other, but several
// paths treated it as a string prefix ('gradient-…') or forgot it
// entirely — a picture literally named gradient-3.png was read as a
// CSS gradient and never backed up, an encrypted page's cover/doc
// files rode into the plaintext backup its page was excluded from, a
// restored cover could dangle onto whatever local file held its id,
// deleting a page forever never collected its cover-only file, and
// the cover banner kept showing the previous page's picture when the
// new one failed to load. Search side: the AI retrieval index did not
// exclude encrypted pages the way assistant search, backup, site and
// markdown export all do, so an unlocked encrypted page with an
// explicit low classification could be retrieved into a cloud answer.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planArchiveImport } from '../core/importer';
import { emptyWorkspace, isGradientCover, newPageMeta, validCover } from '../core/model';
import type { DocNode, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import {
  backupFileIds,
  createBackup,
  fileIdsOfPages,
  planMarkdownImport,
  planRestore,
  referencedFileIds,
} from '../core/portability';
import { searchWorkspace } from '../core/search';
import { retrieve } from './ai';
import { docsFromWorkspace } from './retrieval';

const read = (path: string) => readFileSync(path, 'utf8');
const doc = (text: string, fileId?: string): DocNode => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
    ...(fileId ? [{ type: 'image', attrs: { fileId, alt: '' } }] : []),
  ],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode> = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs,
});

describe('wave27 a gradient cover is exactly gradient-1..12, not a prefix', () => {
  it('a picture named gradient-3.png is a file cover everywhere', () => {
    expect(isGradientCover('gradient-3')).toBe(true);
    expect(isGradientCover('gradient-12')).toBe(true);
    expect(isGradientCover('gradient-3.png')).toBe(false);
    expect(isGradientCover('gradient-13')).toBe(false);
    expect(isGradientCover('gradient-0')).toBe(false);
    expect(validCover('gradient-3.png')).toBe('gradient-3.png');
    const state = stateOf([page('a', { cover: 'gradient-3.png' }), page('b', { cover: 'gradient-13' })]);
    expect([...referencedFileIds(state)].sort()).toEqual(['gradient-13', 'gradient-3.png']);
  });

  it('archive import resolves a gradient-named picture cover; lone markdown drops it aloud', () => {
    let n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        {
          path: 'Note.md',
          data: new TextEncoder().encode('---\ncover: gradient-3.png\n---\n\nBody\n'),
        },
        { path: 'gradient-3.png', data: new Uint8Array([1, 2, 3]) },
      ],
      null,
      () => `id${n++}`,
      5,
    );
    expect(plan.pages.find((p) => p.title === 'Note')!.cover).toBe(plan.files[0]!.meta.id);

    let m = 0;
    const lone = planMarkdownImport(
      emptyWorkspace(),
      [{ name: 'A.md', text: '---\ncover: gradient-3.png\n---\n\nA\n' }],
      null,
      () => `x${m++}`,
      5,
    );
    expect(lone.pages[0]!.cover).toBeNull();
    expect(lone.problems.join(' ')).toMatch(/cover/i);
  });

  it('no consumer still classifies covers by the gradient- prefix (wiring)', () => {
    for (const path of [
      'src/app/components/Cover.tsx',
      'src/core/importer.ts',
      'src/core/portability.ts',
      'src/storage/vaultRepository.ts',
    ])
      expect(read(path), path).not.toMatch(/startsWith\('gradient-'\)/);
  });
});

describe('wave27 backup carries only the files of the pages it carries', () => {
  const secret = page('secret', { encrypted: true, cover: 'attachments/secret-cover.png' });
  const open = page('open', { cover: 'attachments/shared.png' });
  const state = stateOf([secret, open], {
    secret: doc('ciphertext-side words', 'attachments/secret-doc.png'),
    open: doc('open words', 'attachments/shared.png'),
    ghost: doc('deleted page words', 'attachments/ghost.png'),
  });
  const snapshot = (pageId: string, fileId: string): Snapshot => ({
    id: `snap-${pageId}`,
    pageId,
    title: pageId,
    doc: doc('old words', fileId),
    createdAt: 1,
  });

  it('encrypted-only cover/doc files and orphan docs stay out; shared files stay in', () => {
    const ids = backupFileIds(state, [
      snapshot('secret', 'attachments/secret-old.png'),
      snapshot('ghost', 'attachments/ghost-old.png'),
      snapshot('open', 'attachments/open-old.png'),
    ]);
    // B4 2026-12-21: version-only files no longer ride the backup
    expect([...ids].sort()).toEqual(['attachments/shared.png']);
    // the GC view still counts every reference, encrypted included
    expect(referencedFileIds(state).has('attachments/secret-cover.png')).toBe(true);
  });

  it('createBackup drops docs whose page is not in the backup', () => {
    const backup = createBackup(state, new Date(0));
    expect(backup.pages.map((p) => p.id)).toEqual(['open']);
    expect(Object.keys(backup.docs)).toEqual(['open']);
  });

  it('operations backupFiles goes through the backup-scoped collector (wiring)', () => {
    expect(read('src/app/operations.ts')).toMatch(/backupFileIds\(getState\(\), \[\], getSession\(\)\.unreadable\)/);
  });
});

describe('wave27 restored covers never dangle onto a local file', () => {
  it('a cover whose file is not in the backup is dropped and said; carried covers keep', () => {
    const backup = {
      pages: [
        page('a', { title: 'A', cover: 'attachments/elsewhere.png' }),
        page('b', { title: 'B', cover: 'attachments/carried.png' }),
        page('c', { title: 'C', cover: 'gradient-4' }),
      ],
      docs: {},
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(emptyWorkspace(), backup, () => `new${n++}`, new Set(), new Set(['attachments/carried.png']));
    expect(plan.pages.find((p) => p.id === 'a')!.cover).toBeNull();
    expect(plan.pages.find((p) => p.id === 'b')!.cover).toBe('attachments/carried.png');
    expect(plan.pages.find((p) => p.id === 'c')!.cover).toBe('gradient-4');
    expect(plan.problems.join(' ')).toMatch(/cover/i);
  });
});

describe('wave27 deleting a page forever collects its cover-only file', () => {
  it('fileIdsOfPages counts doc, canvas and cover references', () => {
    const state = stateOf(
      [page('a', { cover: 'attachments/cover.png' }), page('b', { cover: 'gradient-2' })],
      { a: doc('words', 'attachments/body.png'), b: doc('other') },
    );
    expect([...fileIdsOfPages(state, ['a'])].sort()).toEqual([
      'attachments/body.png',
      'attachments/cover.png',
    ]);
    expect([...fileIdsOfPages(state, ['b'])]).toEqual([]);
  });

  it('operations filesOf uses the shared collector (wiring)', () => {
    expect(read('src/app/operations.ts')).toMatch(/fileIdsOfPages\(getState\(\), ids\)/);
  });
});

describe('wave27 the cover banner never shows the previous picture', () => {
  it('useCover keys the loaded image to the cover it was loaded for (wiring)', () => {
    const source = read('src/app/components/Cover.tsx');
    expect(source).toMatch(/loaded\?\.cover === cover/);
  });
});

describe('wave27 search/retrieval consistency with page changes', () => {
  it('rename, edit, trash and delete leave no stale hits', () => {
    const before = stateOf([page('a', { title: 'Nightingale' })], { a: doc('nightingale reserve') });
    expect(searchWorkspace(before, 'nightingale')).toHaveLength(1);
    const renamed = stateOf([page('a', { title: 'Sparrow' })], { a: doc('sparrow reserve') });
    expect(searchWorkspace(renamed, 'nightingale')).toEqual([]);
    expect(searchWorkspace(renamed, 'sparrow')).toHaveLength(1);
    const trashed = stateOf(
      [page('parent', { trashedAt: 1 }), page('a', { title: 'Nightingale', parentId: 'parent' })],
      { a: doc('nightingale reserve') },
    );
    expect(searchWorkspace(trashed, 'nightingale')).toEqual([]);
    expect(searchWorkspace(stateOf([], {}), 'nightingale')).toEqual([]);
  });

  it('assistant-style exclusion withholds encrypted snippets before the limit', () => {
    const state = stateOf(
      [
        page('secret', { title: 'Nightingale secret', encrypted: true, updatedAt: 99 }),
        page('open', { title: 'Nightingale open', updatedAt: 1 }),
      ],
      { secret: doc('nightingale cipher'), open: doc('nightingale open') },
    );
    const results = searchWorkspace(state, 'nightingale', 1, 1, { exclude: (p) => p.encrypted });
    expect(results.map((r) => r.page.id)).toEqual(['open']);
  });

  it('AI retrieval never indexes an encrypted page, even unlocked and labelled L1', () => {
    const state = stateOf(
      [
        page('secret', {
          title: 'Nightingale secret',
          encrypted: true,
          extra: { classification: 'L1' },
        }),
        page('open', { title: 'Nightingale open', extra: { classification: 'L1' } }),
      ],
      { secret: doc('nightingale cipher reserve'), open: doc('nightingale open reserve') },
    );
    expect(retrieve(state, 'nightingale reserve').map((p) => p.pageId)).toEqual(['open']);
    expect(docsFromWorkspace(state).map((d) => d.id)).toEqual(['open']);
  });
});

describe('wave27 re-attack from another angle', () => {
  it('backup still carries trashed plain pages and their covers (only encrypted leave)', () => {
    const state = stateOf([page('bin', { trashedAt: 1, cover: 'attachments/bin.png' })], {
      bin: doc('trashed words'),
    });
    expect([...backupFileIds(state)]).toEqual(['attachments/bin.png']);
    expect(createBackup(state, new Date(0)).pages.map((p) => p.id)).toEqual(['bin']);
  });

  it('canvas kept-node files follow the same encrypted/backup split', () => {
    const canvas: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'canvas',
          attrs: {
            nodes: [],
            edges: [],
            keptNodes: [{ id: 'k', type: 'file', file: 'attachments/kept.png', x: 0, y: 0, width: 1, height: 1 }],
          },
        },
      ],
    };
    const state = stateOf([page('board', { kind: 'canvas', encrypted: true })], { board: canvas });
    expect([...backupFileIds(state)]).toEqual([]);
    expect(referencedFileIds(state).has('attachments/kept.png')).toBe(true);
    expect([...fileIdsOfPages(state, ['board'])]).toEqual(['attachments/kept.png']);
  });

  it('search finds an edited page by its new words only, cache notwithstanding', () => {
    const docA = doc('nightingale first wording');
    const stateA = stateOf([page('a', { title: 'A' })], { a: docA });
    expect(searchWorkspace(stateA, 'nightingale')).toHaveLength(1);
    const stateB = stateOf([page('a', { title: 'A' })], { a: doc('sparrow second wording') });
    expect(searchWorkspace(stateB, 'nightingale')).toEqual([]);
    expect(searchWorkspace(stateB, 'sparrow')).toHaveLength(1);
  });
});
