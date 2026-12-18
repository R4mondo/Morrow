import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import { checkNewName, daysUntil, demoToday, dueToday, fileTree, nextMilestone, overdue, todayKey } from './data';

const row = (due: string, extra: Record<string, unknown> = {}): PageMeta =>
  ({
    id: due,
    title: `Item ${due}`,
    properties: { due, status: 'todo', milestone: true, ...extra },
  }) as unknown as PageMeta;

describe('demo clock', () => {
  it('defaults to the real today and ignores invalid pins', () => {
    const now = new Date('2026-12-16T15:30:00');
    expect(todayKey(demoToday('', now))).toBe('2026-12-16');
    expect(todayKey(demoToday(null, now))).toBe('2026-12-16');
    expect(todayKey(demoToday('not-a-date', now))).toBe('2026-12-16');
    expect(todayKey(demoToday('2026-13-40', now))).toBe('2026-12-16');
  });

  it('pins the board maths without touching seed dates', () => {
    const rows = [row('2026-01-16'), row('2026-02-27'), row('2026-05-15')];
    const pinned = demoToday('2026-01-09');
    expect(nextMilestone(rows, pinned)?.properties.due).toBe('2026-01-16');
    expect(daysUntil('2026-01-16', pinned)).toBe(7);
    expect(overdue(rows, pinned)).toHaveLength(0);
    expect(dueToday(rows, demoToday('2026-01-16'))).toHaveLength(1);
    // same rows under the real (later) clock honestly report overdue
    expect(overdue(rows, demoToday('2026-12-16'))).toHaveLength(3);
    expect(nextMilestone(rows, demoToday('2026-12-16'))).toBeUndefined();
  });
});

describe('files tree', () => {
  const page = (id: string, title: string, parentId: string | null, extra: Record<string, unknown> = {}, kind = 'page'): PageMeta =>
    ({ id, title, parentId, kind, extra, properties: {} }) as unknown as PageMeta;
  const pages = [
    page('home', 'Home', null),
    page('ev', 'Evidence', null),
    page('c10', 'C-10 Quantum', 'ev'),
    page('c2', 'C-2 Order', 'ev'),
    page('sub', 'Submissions', 'ev', { whoop_folder: true }),
    page('db', 'Chronology', null, {}, 'database'),
    page('row', '2025-02-14 Signed', 'db'),
    page('canvas', 'Map', null, {}, 'canvas'),
  ];

  it('groups subpages under their folder page, folders first, database rows out', () => {
    const tree = fileTree(pages);
    expect(tree.map((n) => n.page.title)).toEqual(['Evidence', 'Home']);
    const evidence = tree[0]!;
    expect(evidence.folder).toBe(true);
    expect(evidence.children.map((n) => n.page.title)).toEqual(['Submissions', 'C-2 Order', 'C-10 Quantum']);
    // an empty marked folder still renders as a folder
    expect(evidence.children[0]!.folder).toBe(true);
    expect(evidence.children[0]!.children).toEqual([]);
  });

  it('rejects empty, path-like and duplicate sibling names', () => {
    expect(checkNewName(pages, null, '  ')).toContain('empty');
    expect(checkNewName(pages, null, 'a/b')).toContain('cannot contain');
    expect(checkNewName(pages, 'ev', 'c-2 order')).toContain('already exists');
    expect(checkNewName(pages, null, 'C-2 Order')).toBeNull();
    expect(checkNewName(pages, 'ev', 'Skeleton Argument')).toBeNull();
  });
});

describe('docText revision safety', () => {
  it('never carries deleted wording or markup to consumers', async () => {
    const { docText } = await import('./data');
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Vostrel {--[id=r1]requested--}{++[id=r1]purportedly requested++} payment.',
            },
          ],
        },
      ],
    } as never;
    const out = docText(doc);
    expect(out).toBe('Vostrel purportedly requested payment.');
    expect(out).not.toContain('{--');
    expect(out).not.toContain('Vostrel requested');
  });

  it('never carries nested, bracket-prefixed or unclosed deletions (W-05)', async () => {
    const { docText } = await import('./data');
    const docOf = (text: string) =>
      ({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      }) as never;
    const nested = docText(docOf('{++[id=r2]见 {--和解金额 800 万--}++}'));
    expect(nested).not.toContain('和解金额');
    expect(nested).not.toContain('{--');
    expect(docText(docOf('报价 {--[redacted]--} 已定'))).not.toContain('redacted');
    expect(docText(docOf('报价 {--800 万'))).not.toContain('800');
  });
});
