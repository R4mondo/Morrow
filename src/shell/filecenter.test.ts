// File centre pure logic (brief 72 §12/13): group resolution,
// breadcrumbs, bundle ordering and the Evidence drill-in.
import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import type { FileNode } from './data';
import {
  ROOT_TARGET,
  countDocuments,
  evidenceGroups,
  nodePath,
  resolveCenter,
  sortEntries,
} from './filecenter';
import type { CenterEntry } from './filecenter';

const page = (id: string, title: string): PageMeta =>
  ({ id, title, kind: 'page', parentId: null, updatedAt: 0 }) as unknown as PageMeta;
const file = (id: string, title: string): FileNode => ({ page: page(id, title), children: [], folder: false });
const folder = (id: string, title: string, children: FileNode[]): FileNode => ({
  page: page(id, title),
  children,
  folder: true,
});

const evidence = folder('ev', 'Evidence', [
  file('c10', 'C-10 Delivery Notes'),
  file('c2', 'C-2 Purchase Order'),
  file('c1', 'C-1 Framework Agreement'),
  file('r1', 'R-1 Standard Terms'),
  file('x1', 'X-1 Procedural Order'),
  file('ws', 'Witness Statement of A'),
  folder('sub', 'Submissions', [file('sk', 'Skeleton Argument')]),
]);
const tree: FileNode[] = [file('home', 'Home'), evidence, folder('notes', 'Notes', [])];

describe('evidenceGroups', () => {
  it('groups by bundle family in hearing order, unnumbered + subfolders under Other', () => {
    const groups = evidenceGroups(evidence.children);
    expect(groups.map((g) => g.id)).toEqual(['c', 'r', 'x', 'other']);
    expect(groups[0]!.children.map((c) => c.page.id)).toEqual(['c10', 'c2', 'c1']);
    expect(groups[3]!.children.map((c) => c.page.id)).toEqual(['ws', 'sub']);
  });
});

describe('resolveCenter', () => {
  it('root lists folders first, then files, with recursive document counts', () => {
    const view = resolveCenter(tree, ROOT_TARGET);
    expect(view.title).toBe('Files');
    expect(view.crumbs.map((c) => c.label)).toEqual(['Files']);
    expect(view.entries.map((e) => e.title)).toEqual(['Evidence', 'Notes', 'Home']);
    expect(view.entries[0]!.count).toBe(7); // 6 documents + Skeleton Argument
    expect(view.entries[1]!.count).toBe(0);
    expect(view.total).toBe(8);
  });

  it('Evidence opens onto its bundle families as drill-in folders', () => {
    const view = resolveCenter(tree, { folderId: 'ev', groupId: null });
    expect(view.title).toBe('Evidence');
    expect(view.crumbs.map((c) => c.label)).toEqual(['Files', 'Evidence']);
    expect(view.entries.map((e) => [e.title, e.count])).toEqual([
      ['C — Claimant', 3],
      ['R — Respondent', 1],
      ['X — Other evidence', 1],
      ['Other documents', 1], // the subfolder is not itself a document
    ]);
    expect(view.entries[0]!.target).toEqual({ folderId: 'ev', groupId: 'c' });
    expect(view.folderPage?.id).toBe('ev');
  });

  it('a group lists its documents in bundle order with refs split out', () => {
    const view = resolveCenter(tree, { folderId: 'ev', groupId: 'c' });
    expect(view.title).toBe('C — Claimant');
    expect(view.crumbs.map((c) => c.label)).toEqual(['Files', 'Evidence', 'C — Claimant']);
    expect(view.entries.map((e) => [e.ref, e.title])).toEqual([
      ['C-1', 'Framework Agreement'],
      ['C-2', 'Purchase Order'],
      ['C-10', 'Delivery Notes'],
    ]);
    expect(view.total).toBe(3);
  });

  it('a plain folder lists children; nested crumbs carry the way back', () => {
    const view = resolveCenter(tree, { folderId: 'sub', groupId: null });
    expect(view.crumbs.map((c) => c.label)).toEqual(['Files', 'Evidence', 'Submissions']);
    expect(view.crumbs[1]!.target).toEqual({ folderId: 'ev', groupId: null });
    expect(view.entries.map((e) => e.title)).toEqual(['Skeleton Argument']);
  });

  it('a stale folder or group id falls back instead of blanking', () => {
    expect(resolveCenter(tree, { folderId: 'gone', groupId: null }).title).toBe('Files');
    expect(resolveCenter(tree, { folderId: 'c1', groupId: null }).title).toBe('Files');
    expect(resolveCenter(tree, { folderId: 'ev', groupId: 'gone' }).title).toBe('Evidence');
  });
});

describe('sortEntries / nodePath / countDocuments', () => {
  it('folders first, then C-2 before C-10, unnumbered last', () => {
    const mk = (kind: CenterEntry['kind'], ref: string | null, title: string): CenterEntry => ({
      kind,
      id: title,
      title,
      ref,
      count: null,
      page: null,
      target: null,
    });
    const sorted = sortEntries([
      mk('file', null, 'Witness Statement'),
      mk('file', 'C-10', 'Delivery Notes'),
      mk('folder', null, 'Submissions'),
      mk('file', 'C-2', 'Purchase Order'),
    ]);
    expect(sorted.map((e) => e.title)).toEqual([
      'Submissions',
      'Purchase Order',
      'Delivery Notes',
      'Witness Statement',
    ]);
  });

  it('nodePath and countDocuments walk the tree', () => {
    expect(nodePath(tree, 'sk').map((n) => n.page.id)).toEqual(['ev', 'sub', 'sk']);
    expect(nodePath(tree, 'nope')).toEqual([]);
    expect(countDocuments(evidence)).toBe(7);
  });
});
