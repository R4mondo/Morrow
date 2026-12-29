// repair-queue slice 3 (kimi26): attachment lifecycle vs locked pages.
// Attack first (2026-12-21 06:52 review P0-1/P0-2/P1-1): a locked
// encrypted page's body attachments were judged "unused" and one
// Settings click deleted them for good; the same attachments sat in
// plaintext and FilesView rendered every file's name, thumbnail and
// open/reveal buttons with no encrypted filter; FilesView's own
// usedBy ignored trash and page versions, so those files showed a
// delete button there. One fileUseIndex now answers used / unknown /
// concealed for GC, FilesView and the cover picker alike.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import { fileUseIndex, isConcealedFile, unusedFileIds } from '../core/portability';

const read = (path: string) => readFileSync(path, 'utf8');
const doc = (fileId?: string): DocNode => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'words' }] },
    ...(fileId ? [{ type: 'image', attrs: { fileId, alt: '' } }] : []),
  ],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode> = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs,
});
const snap = (pageId: string, fileId: string): Snapshot => ({
  id: `snap-${pageId}-${fileId}`,
  pageId,
  title: pageId,
  doc: doc(fileId),
  createdAt: 1,
});
const ALL = [
  'attachments/cover.png',
  'attachments/secret-exhibit.pdf',
  'attachments/shared.png',
  'attachments/open.png',
  'attachments/orphan.png',
];

describe('slice3 P0-1 cleanup never deletes a locked/unreadable page’s attachments', () => {
  it('locked encrypted page (cover known, body unknown): nothing is unused', () => {
    const state = stateOf(
      [page('secret', { encrypted: true, cover: 'attachments/cover.png' }), page('open')],
      { open: doc('attachments/open.png') },
    );
    const index = fileUseIndex(state);
    expect(index.unknown).toBe(true);
    // secret-exhibit.pdf is named by no doc in memory — it must not
    // enter the unused set, and neither may a truly orphan file
    // while its ownership cannot be ruled out
    expect(unusedFileIds(index, ALL)).toEqual([]);
  });

  it('unreadable page: nothing is unused either', () => {
    const state = stateOf([page('broken'), page('open')], {
      broken: doc(),
      open: doc('attachments/open.png'),
    });
    const index = fileUseIndex(state, [], new Set(['broken']));
    expect(index.unknown).toBe(true);
    expect(unusedFileIds(index, ALL)).toEqual([]);
  });

  it('no locked/unreadable page: genuinely unused files still clean up', () => {
    const state = stateOf([page('open')], { open: doc('attachments/open.png') });
    const index = fileUseIndex(state, [snap('open', 'attachments/shared.png')]);
    expect(index.unknown).toBe(false);
    expect(unusedFileIds(index, ALL).sort()).toEqual([
      'attachments/cover.png',
      'attachments/orphan.png',
      'attachments/secret-exhibit.pdf',
    ]);
  });

  it('operations routes GC through the index and Settings confirms first (wiring)', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/fileUseIndex\(/);
    expect(operations).toMatch(/unusedFileIds\(/);
    // removeFilesLeftBehind shares the same unknown guard, unreadable included
    expect(operations).toMatch(/index\.unknown|hasUnknownFileRefs/);
    const settings = read('src/app/components/Settings.tsx');
    expect(settings).toMatch(
      /cleanUnused[\s\S]{0,400}confirmAction|confirmAction[\s\S]{0,400}deleteUnusedFiles/,
    );
  });
});

describe('slice3 P0-2 locked/encrypted-exclusive attachments are not shown or openable', () => {
  it('locked page: cover and unattributed files are concealed, open-shared stay visible', () => {
    const state = stateOf(
      [page('secret', { encrypted: true, cover: 'attachments/cover.png' }), page('open')],
      { open: doc('attachments/shared.png') },
    );
    const index = fileUseIndex(state);
    expect(isConcealedFile(index, 'attachments/cover.png')).toBe(true);
    // could be the locked page's exhibit — fail closed
    expect(isConcealedFile(index, 'attachments/secret-exhibit.pdf')).toBe(true);
    expect(isConcealedFile(index, 'attachments/shared.png')).toBe(false);
  });

  it('unlocked encrypted page: its exclusive attachments stay concealed in Files', () => {
    const state = stateOf([page('secret', { encrypted: true }), page('open')], {
      secret: doc('attachments/secret-exhibit.pdf'),
      open: doc('attachments/shared.png'),
    });
    const index = fileUseIndex(state, [snap('secret', 'attachments/cover.png')]);
    expect(index.unknown).toBe(false);
    expect(isConcealedFile(index, 'attachments/secret-exhibit.pdf')).toBe(true);
    expect(isConcealedFile(index, 'attachments/cover.png')).toBe(true);
    expect(isConcealedFile(index, 'attachments/shared.png')).toBe(false);
    // and they are used, never cleanup candidates
    expect(unusedFileIds(index, ALL)).not.toContain('attachments/secret-exhibit.pdf');
  });

  it('unreadable-exclusive files are concealed', () => {
    const state = stateOf([page('broken', { cover: 'attachments/cover.png' })], { broken: doc() });
    const index = fileUseIndex(state, [], new Set(['broken']));
    expect(isConcealedFile(index, 'attachments/cover.png')).toBe(true);
  });

  it('FilesView and the cover picker consume the index; concealed cards get no url/open (wiring)', () => {
    const filesView = read('src/app/components/FilesView.tsx');
    expect(filesView).toMatch(/currentFileUseIndex\(/);
    expect(filesView).toMatch(/isConcealedFile\(/);
    expect(read('src/app/operations.ts')).toMatch(
      /fileUseIndex\(getState\(\), await session\.allSnapshots\(\), session\.unreadable\)/,
    );
    const cover = read('src/app/components/Cover.tsx');
    expect(cover).toMatch(/isConcealedFile\(/);
    // S5: attachment bytes are encrypted with the page, older
    // ones included — the wording says so, not the old boundary
    expect(read('src/app/i18n/locales/en.ts')).toMatch(
      /attachments are encrypted with the page, including older ones/i,
    );
  });
});

describe('slice3 P1-1 one used-set: trash and page versions count everywhere', () => {
  it('trashed-page and snapshot-only files are used, visible, and not deletable', () => {
    const state = stateOf([page('gone', { trashedAt: 5 }), page('open')], {
      gone: doc('attachments/shared.png'),
      open: doc('attachments/open.png'),
    });
    const index = fileUseIndex(state, [snap('open', 'attachments/cover.png')]);
    expect(index.used.has('attachments/shared.png')).toBe(true);
    expect(index.used.has('attachments/cover.png')).toBe(true);
    expect(unusedFileIds(index, ALL)).not.toContain('attachments/shared.png');
    expect(unusedFileIds(index, ALL)).not.toContain('attachments/cover.png');
    expect(isConcealedFile(index, 'attachments/shared.png')).toBe(false);
    expect(isConcealedFile(index, 'attachments/cover.png')).toBe(false);
    // usedBy names the trashed page instead of claiming "not used"
    expect(index.usedBy.get('attachments/shared.png')?.map((p) => p.id)).toEqual(['gone']);
    // snapshot-only: used with no live page to name
    expect(index.usedBy.get('attachments/cover.png') ?? []).toEqual([]);
  });

  it('usedBy never names an encrypted or unreadable page', () => {
    const state = stateOf([page('secret', { encrypted: true }), page('open')], {
      secret: doc('attachments/shared.png'),
      open: doc('attachments/shared.png'),
    });
    const index = fileUseIndex(state);
    expect(index.usedBy.get('attachments/shared.png')?.map((p) => p.id)).toEqual(['open']);
  });
});
