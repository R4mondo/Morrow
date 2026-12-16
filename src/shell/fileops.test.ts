import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import {
  canDrop,
  canDropOn,
  checkRename,
  compareFileTitles,
  descendantIds,
  dropParentFor,
  duplicateRefs,
  evidenceBadge,
  evidenceRef,
  evidenceSortKey,
  fileMenuItems,
  isDescendantOf,
  isFileDrag,
  matchesEvidenceQuery,
  movePath,
  pagePath,
  planMove,
  planRename,
  readDragPayload,
  setDragPayload,
  stripEvidenceRef,
} from './fileops';

const page = (
  id: string,
  title: string,
  parentId: string | null,
  extra: Record<string, unknown> = {},
  kind = 'page',
): PageMeta =>
  ({
    id,
    title,
    parentId,
    kind,
    extra,
    properties: {},
    trashedAt: null,
    favorite: false,
  }) as unknown as PageMeta;

// Aldermere-shaped tree: Evidence/{C-*, R-*, X-1, unnumbered}, a nested
// folder, a database screen that must stay out of file operations
const pages = [
  page('home', 'Home', null),
  page('ev', 'Evidence', null),
  page('c1', 'C-1 Framework Supply Agreement', 'ev'),
  page('c2', 'C-2 Purchase Order PO-2201', 'ev'),
  page('c10', 'C-10 Quantum Summary', 'ev'),
  page('r2', 'R-2 Email Directing Change of Bank Account', 'ev'),
  page('x1', 'X-1 Email Header Extract', 'ev'),
  page('idx', 'Document Index', 'ev'),
  page('sub', 'Submissions', 'ev', { whoop_folder: true }),
  page('deep', 'Skeleton Argument', 'sub'),
  page('trib', 'Tribunal Workspace', null, { whoop_folder: true }),
  page('draft', 'Draft Award', 'trib'),
  page('db', 'Chronology', null, {}, 'database'),
  page('row', '2025-02-14 Signed', 'db'),
];

describe('evidenceRef', () => {
  it('extracts the seed bundle references with their rest titles', () => {
    expect(evidenceRef('C-1 Framework Supply Agreement')).toMatchObject({
      prefix: 'C',
      number: 1,
      suffix: null,
      label: 'C-1',
      canonical: 'C-1',
      rest: 'Framework Supply Agreement',
    });
    expect(evidenceRef('R-2 Email Directing Change of Bank Account')?.label).toBe('R-2');
    expect(evidenceRef('X-1 Email Header Extract')?.label).toBe('X-1');
    // the purchase-order number inside the title is not the reference
    expect(evidenceRef('C-2 Purchase Order PO-2201')?.canonical).toBe('C-2');
  });

  it('normalises written variants, keeping the badge as written', () => {
    expect(evidenceRef('C-02 Order')).toMatchObject({ label: 'C-02', canonical: 'C-2', number: 2 });
    expect(evidenceRef('c3 Order')?.canonical).toBe('C-3');
    expect(evidenceRef('[PO-2] Procedural Order')?.canonical).toBe('PO-2');
    expect(evidenceRef('Exhibit R-12 Ledger')?.canonical).toBe('R-12');
    expect(evidenceRef('C-2A Annex')).toMatchObject({ label: 'C-2A', suffix: 'A' });
    expect(evidenceRef('C-2.1 Annex')).toMatchObject({ label: 'C-2.1', suffix: '1' });
    expect(evidenceRef('C-7')).toMatchObject({ label: 'C-7', rest: '' });
  });

  it('rejects non-references: order/invoice numbers, dates, plain titles', () => {
    expect(evidenceRef('PO-2201 issued 400 units')).toBeNull();
    expect(evidenceRef('INV-1041 Invoice')).toBeNull();
    expect(evidenceRef('2025-02-14 Framework Agreement signed')).toBeNull();
    expect(evidenceRef('Document Index')).toBeNull();
    expect(evidenceRef('Witness Statement Eleanor Hartley')).toBeNull();
    expect(evidenceRef('C-2Purchase')).toBeNull();
    expect(evidenceBadge('Home')).toBeNull();
    expect(stripEvidenceRef('C-10 Quantum Summary')).toBe('Quantum Summary');
    expect(stripEvidenceRef('Document Index')).toBe('Document Index');
    expect(stripEvidenceRef('C-7')).toBe('C-7');
  });
});

describe('evidence sorting', () => {
  it('orders numerically within a family and groups families', () => {
    const titles = [
      'Document Index',
      'X-1 Email Header Extract',
      'C-10 Quantum Summary',
      'R-2 Email',
      'C-2 Order',
      'C-1 Agreement',
      'R-1 Terms',
      'Witness Statement',
      'C-2A Annex',
    ];
    expect([...titles].sort(compareFileTitles)).toEqual([
      'C-1 Agreement',
      'C-2 Order',
      'C-2A Annex',
      'C-10 Quantum Summary',
      'R-1 Terms',
      'R-2 Email',
      'X-1 Email Header Extract',
      'Document Index',
      'Witness Statement',
    ]);
    expect(evidenceSortKey('C-2 Order') < evidenceSortKey('C-10 Quantum')).toBe(true);
  });

  it('matches ⌘K-style reference queries', () => {
    expect(matchesEvidenceQuery('C-3 Order Confirmation Emails', 'C3')).toBe(true);
    expect(matchesEvidenceQuery('C-3 Order Confirmation Emails', 'c-03')).toBe(true);
    expect(matchesEvidenceQuery('C-3 Order Confirmation Emails', 'C 3')).toBe(true);
    expect(matchesEvidenceQuery('C-3 Order Confirmation Emails', 'C-30')).toBe(false);
    expect(matchesEvidenceQuery('C-3 Order Confirmation Emails', 'order')).toBe(false);
    expect(matchesEvidenceQuery('Document Index', 'C3')).toBe(false);
  });

  it('finds duplicate references across folders, zeros ignored', () => {
    const dup = [...pages, page('c2b', 'C-02 Duplicate Order', 'trib')];
    const found = duplicateRefs(dup);
    expect([...found.keys()]).toEqual(['C-2']);
    expect(
      found
        .get('C-2')!
        .map((p) => p.id)
        .sort(),
    ).toEqual(['c2', 'c2b']);
    expect(duplicateRefs(pages).size).toBe(0);
  });
});

describe('tree shape and paths', () => {
  it('walks ancestors, descendants and vault paths', () => {
    expect(isDescendantOf(pages, 'deep', 'ev')).toBe(true);
    expect(isDescendantOf(pages, 'ev', 'deep')).toBe(false);
    expect([...descendantIds(pages, 'ev')].sort()).toEqual(
      ['c1', 'c10', 'c2', 'deep', 'idx', 'r2', 'sub', 'x1'].sort(),
    );
    expect(pagePath(pages, 'deep')).toBe('Evidence/Submissions/Skeleton Argument');
    expect(pagePath(pages, 'home')).toBe('Home');
    expect(pagePath(pages, 'nope')).toBe('');
  });
});

describe('canDrop / planMove', () => {
  it('allows a file into another folder and to the root', () => {
    expect(canDrop(pages, 'c1', 'trib')).toEqual({ ok: true, parentId: 'trib' });
    expect(canDrop(pages, 'c1', null)).toEqual({ ok: true, parentId: null });
    const plan = planMove(pages, 'sub', 'trib');
    expect(plan).toMatchObject({
      ok: true,
      fromPath: 'Evidence/Submissions',
      toPath: 'Tribunal Workspace/Submissions',
      movedCount: 2,
    });
    expect(movePath(pages, 'c1', null)).toBe('C-1 Framework Supply Agreement');
  });

  it('rejects self, descendant, same-parent and name-clash drops', () => {
    expect(canDrop(pages, 'ev', 'ev')).toMatchObject({ ok: false, code: 'self' });
    expect(canDrop(pages, 'ev', 'sub')).toMatchObject({ ok: false, code: 'descendant' });
    expect(canDrop(pages, 'ev', 'deep')).toMatchObject({ ok: false, code: 'descendant' });
    expect(canDrop(pages, 'c1', 'ev')).toMatchObject({ ok: false, code: 'same-parent' });
    const clash = [...pages, page('idx2', 'document index', 'trib')];
    expect(canDrop(clash, 'idx', 'trib')).toMatchObject({ ok: false, code: 'name-clash' });
    expect(movePath(pages, 'ev', 'deep')).toBeNull();
  });

  it('rejects screens and missing pages on both sides', () => {
    expect(canDrop(pages, 'db', null)).toMatchObject({ ok: false, code: 'not-a-file' });
    expect(canDrop(pages, 'c1', 'db')).toMatchObject({ ok: false, code: 'target-not-a-file' });
    expect(canDrop(pages, 'nope', null)).toMatchObject({ ok: false, code: 'missing' });
    expect(canDrop(pages, 'c1', 'nope')).toMatchObject({ ok: false, code: 'target-missing' });
  });

  it('resolves the row under the pointer: folder = inside, file = beside', () => {
    expect(dropParentFor(pages, 'trib')).toBe('trib');
    expect(dropParentFor(pages, 'draft')).toBe('trib');
    expect(dropParentFor(pages, 'home')).toBeNull();
    expect(dropParentFor(pages, null)).toBeNull();
    expect(dropParentFor(pages, 'db')).toBeUndefined();
    // dropping C-1 onto Draft Award lands it beside Draft Award
    expect(canDropOn(pages, 'c1', 'draft')).toEqual({ ok: true, parentId: 'trib' });
    // dropping Evidence beside its own child means inside itself;
    // beside a grandchild means inside its own subfolder — both refused
    expect(canDropOn(pages, 'ev', 'c1')).toMatchObject({ ok: false, code: 'self' });
    expect(canDropOn(pages, 'ev', 'deep')).toMatchObject({ ok: false, code: 'descendant' });
  });
});

describe('rename', () => {
  it('mirrors checkNewName but excludes the page itself', () => {
    expect(checkRename(pages, 'c1', '  ')).toContain('empty');
    expect(checkRename(pages, 'c1', 'a/b')).toContain('cannot contain');
    expect(checkRename(pages, 'c1', 'c-2 purchase order po-2201')).toContain('already exists');
    expect(checkRename(pages, 'c1', 'C-1 Framework Supply Agreement')).toBeNull();
    expect(checkRename(pages, 'c1', 'c-1 framework supply agreement')).toBeNull();
    expect(checkRename(pages, 'c1', 'C-1 Supply Agreement (signed)')).toBeNull();
    expect(checkRename(pages, 'nope', 'X')).toContain('no longer exists');
  });

  it('plans renames and warns, without blocking, on reference collisions', () => {
    expect(planRename(pages, 'c1', 'C-1 Framework Supply Agreement')).toMatchObject({
      ok: true,
      changed: false,
      refWarning: null,
    });
    const colliding = planRename(pages, 'idx', 'C-2 Second Index');
    expect(colliding).toMatchObject({ ok: true, changed: true });
    if (colliding.ok) expect(colliding.refWarning).toContain('C-2 is already used by');
    expect(planRename(pages, 'c1', '')).toMatchObject({ ok: false });
  });
});

describe('fileMenuItems', () => {
  it('builds folder, file and root menus', () => {
    const folderActions = fileMenuItems(pages[1]!, { folder: true }).map((i) => i.action);
    expect(folderActions).toEqual([
      'open',
      'new-file',
      'new-folder',
      'rename',
      'duplicate',
      'toggle-favorite',
      'trash',
    ]);
    const fileItems = fileMenuItems(pages[3]!); // C-2, inside Evidence
    expect(fileItems.map((i) => i.action)).toEqual([
      'open',
      'rename',
      'duplicate',
      'copy-citation',
      'toggle-favorite',
      'move-to-root',
      'trash',
    ]);
    expect(fileItems.find((i) => i.action === 'copy-citation')?.label).toBe('Copy citation C-2');
    expect(fileItems.at(-1)).toMatchObject({ danger: true, separatorBefore: true });
    expect(fileMenuItems(null).map((i) => i.action)).toEqual(['new-file', 'new-folder']);
    // an unnumbered root file gets no citation or move-to-root entry
    expect(fileMenuItems(pages[0]!).map((i) => i.action)).not.toContain('copy-citation');
    expect(fileMenuItems(pages[0]!).map((i) => i.action)).not.toContain('move-to-root');
  });
});

describe('drag payload', () => {
  it('round-trips the page id and recognises foreign drags', () => {
    const store = new Map<string, string>();
    const dt = {
      types: ['application/x-whoop-file', 'text/plain'],
      setData: (format: string, data: string) => void store.set(format, data),
      getData: (format: string) => store.get(format) ?? '',
    };
    setDragPayload(dt, 'c1', 'C-1 Framework Supply Agreement');
    expect(isFileDrag(dt)).toBe(true);
    expect(readDragPayload(dt)).toBe('c1');
    expect(isFileDrag({ types: ['text/plain'] })).toBe(false);
    expect(readDragPayload({ getData: () => '' })).toBeNull();
  });
});
