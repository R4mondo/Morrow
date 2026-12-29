// wave85 (kimi26): onThisDay promises daily notes from this date in
// earlier years, or a month ago when there are none. The month-ago
// fallback built `new Date(year, month - 1, day)`, which overflows
// into the current month whenever last month is shorter (Mar 31 ->
// "Feb 31" -> Mar 3), so it resurfaced a note from days ago and
// missed the real month-ago note. The same-day branch also accepted
// future daily notes (next year's same date) as "earlier years".
import { describe, expect, it } from 'vitest';
import { activityWeeks, onThisDay, rediscover, streak, totalWords } from './insights';
import { newPageMeta, type WorkspaceState } from './model';

function stateWith(dates: Record<string, string>): WorkspaceState {
  const pages: Record<string, ReturnType<typeof newPageMeta>> = {};
  for (const [id, dailyDate] of Object.entries(dates)) {
    pages[id] = newPageMeta({ id, parentId: null, dailyDate, title: id });
  }
  return { pages, docs: {} };
}

const ids = (state: WorkspaceState, today: Date) => onThisDay(state, today).map((page) => page.id);

describe('wave85 onThisDay month-ago fallback and future notes', () => {
  it('A1 Mar 31 falls back to Feb 28, not Mar 3', () => {
    const state = stateWith({ feb28: '2026-02-28', mar3: '2026-03-03' });
    expect(ids(state, new Date(2026, 2, 31))).toEqual(['feb28']);
  });

  it('A2 May 31 falls back to Apr 30, not May 1', () => {
    const state = stateWith({ apr30: '2026-04-30', may1: '2026-05-01' });
    expect(ids(state, new Date(2026, 4, 31))).toEqual(['apr30']);
  });

  it('A3 a future same-date note is not an earlier year; month-ago fallback still runs', () => {
    const state = stateWith({ nextYear: '2027-10-15', monthAgo: '2026-09-15' });
    expect(ids(state, new Date(2026, 9, 15))).toEqual(['monthAgo']);
  });

  it('B1 earlier years on this date, newest first, today excluded', () => {
    const state = stateWith({ y2024: '2024-10-15', y2025: '2025-10-15', today: '2026-10-15' });
    expect(ids(state, new Date(2026, 9, 15))).toEqual(['y2025', 'y2024']);
  });

  it('B2 ordinary month-ago fallback crosses the year', () => {
    const state = stateWith({ dec15: '2025-12-15' });
    expect(ids(state, new Date(2026, 0, 15))).toEqual(['dec15']);
  });

  it('B3 leap year Mar 31 falls back to Feb 29', () => {
    const state = stateWith({ feb29: '2024-02-29', mar2: '2024-03-02' });
    expect(ids(state, new Date(2024, 2, 31))).toEqual(['feb29']);
  });
});

describe('wave85 re-attack: rest of insights', () => {
  it('C1 Dec 31 falls back to Nov 30; Feb 29 falls back to Jan 29', () => {
    expect(ids(stateWith({ nov30: '2026-11-30', dec1: '2026-12-01' }), new Date(2026, 11, 31))).toEqual([
      'nov30',
    ]);
    expect(ids(stateWith({ jan29: '2024-01-29' }), new Date(2024, 1, 29))).toEqual(['jan29']);
  });

  it('C2 streak crosses month and year, today-empty counts from yesterday', () => {
    const activity = { '2025-12-30': 1, '2025-12-31': 1, '2026-01-01': 1 };
    expect(streak(activity, new Date(2026, 0, 1))).toBe(3);
    expect(streak(activity, new Date(2026, 0, 2))).toBe(3);
    expect(streak(activity, new Date(2026, 0, 3))).toBe(0);
  });

  it('C3 activityWeeks honours weekStart 0 and 6 and marks future days', () => {
    const today = new Date(2026, 9, 15); // Thursday
    const sunday = activityWeeks({}, today, 2, 0);
    expect(sunday[1]![0]!.key).toBe('2026-10-11');
    expect(sunday[1]!.filter((day) => day.future).map((day) => day.key)).toEqual([
      '2026-10-16',
      '2026-10-17',
    ]);
    const saturday = activityWeeks({}, today, 2, 6);
    expect(saturday[1]![0]!.key).toBe('2026-10-10');
  });

  it('C4 rediscover: exactly a month old is not older; short and daily pages excluded', () => {
    const today = new Date(2026, 9, 15);
    const month = 30 * 24 * 60 * 60 * 1000;
    const words = Array.from({ length: 15 }, (_, i) => `w${i}`).join(' ');
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
    const page = (id: string, extra: object) => newPageMeta({ id, parentId: null, title: id, ...extra });
    const state: WorkspaceState = {
      pages: {
        exact: page('exact', { updatedAt: today.getTime() - month }),
        daily: page('daily', { updatedAt: 0, dailyDate: '2020-01-01' }),
        old: page('old', { updatedAt: today.getTime() - month - 1 }),
      },
      docs: { exact: doc, daily: doc, old: doc },
    };
    expect(rediscover(state, today)?.id).toBe('old');
    expect(rediscover(state, today)?.id).toBe(rediscover(state, today)?.id);
  });

  it('C5 totalWords counts live pages only', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one two three' }] }],
    };
    const state: WorkspaceState = {
      pages: {
        live: newPageMeta({ id: 'live', parentId: null }),
        gone: newPageMeta({ id: 'gone', parentId: null, trashedAt: 1 }),
      },
      docs: { live: doc, gone: doc },
    };
    expect(totalWords(state)).toBe(3);
  });
});
