import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import { daysUntil, demoToday, dueToday, nextMilestone, overdue, todayKey } from './data';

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
