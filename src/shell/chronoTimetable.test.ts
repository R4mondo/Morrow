import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import {
  chronologyPhases,
  chronologySummary,
  countsAsWork,
  fmtWorkTime,
  ganttModel,
  parseWorkTime,
} from './chronoTimetable';

const page = (id: string, title: string, extra: Partial<PageMeta> = {}): PageMeta =>
  ({
    id,
    parentId: null,
    title,
    kind: 'page',
    order: 0,
    trashedAt: null,
    archivedAt: null,
    properties: {},
    ...extra,
  }) as PageMeta;

const chronParent = page('chron', 'Chronology', {
  kind: 'database',
  database: {
    properties: [
      {
        id: 'status',
        name: 'status',
        type: 'select',
        options: [
          { id: 'agreed', name: 'Agreed' },
          { id: 'disputed', name: 'Disputed' },
          { id: 'to-check', name: 'To check' },
        ],
      },
    ],
    views: [],
  } as unknown as PageMeta['database'],
});

const ev = (id: string, title: string, properties: PageMeta['properties']) =>
  page(id, title, { parentId: 'chron', properties });

// the Aldermere shape, trimmed: contract, diverted payment, second
// order, proceedings
const events = [
  ev('1', '2025-02-14 Framework Agreement signed', { date: '2025-02-14', status: 'agreed' }),
  ev('2', '2025-03-20 Invoice INV-1041 issued', {
    date: '2025-03-20',
    status: 'agreed',
    amount: 500000,
  }),
  ev('3', '2025-04-08 Impersonation email changes bank account', {
    date: '2025-04-08',
    status: 'disputed',
    amount: 500000,
  }),
  ev('4', '2025-04-15 Payment to impersonator account', {
    date: '2025-04-15',
    status: 'agreed',
    amount: 500000,
  }),
  ev('5', '2025-04-19 INV-1041 due date unpaid', {
    date: '2025-04-19',
    status: 'disputed',
    amount: 500000,
  }),
  ev('6', '2025-04-28 PO-2202 issued', { date: '2025-04-28', status: 'disputed', amount: 300000 }),
  ev('7', '2025-05-01 Draft Amendment No 1 circulated', {
    date: '2025-05-01',
    status: 'to-check',
  }),
  ev('8', '2025-09-02 Request for Arbitration filed', {
    date: '2025-09-02',
    status: 'agreed',
    amount: 800000,
  }),
  ev('9', '2025-12-09 Procedural Order No 1 issued', { date: '2025-12-09', status: 'agreed' }),
];

describe('chronologyPhases', () => {
  it('groups the record into contract / contested payment / aftermath / proceedings', () => {
    const phases = chronologyPhases(events, chronParent);
    expect(phases.map((p) => p.id)).toEqual(['contract', 'diversion', 'aftermath', 'proceedings']);
    expect(phases.map((p) => p.rows.length)).toEqual([2, 3, 2, 2]);
    expect(phases[1]!.label).toBe('The contested payment');
    expect(phases[1]!.from).toBe('2025-04-08');
    expect(phases[1]!.to).toBe('2025-04-19');
    expect(phases[1]!.disputed).toBe(2);
    expect(phases[2]!.toCheck).toBe(1);
  });

  it('reports the largest amount per phase, never a sum of repeats', () => {
    const phases = chronologyPhases(events, chronParent);
    // three £500k rows in the diversion phase are one sum of money
    expect(phases[1]!.maxAmount).toBe(500000);
    expect(phases[3]!.maxAmount).toBe(800000);
  });

  it('degrades honestly without dispute/proceedings anchors', () => {
    const plain = [
      ev('a', '2025-01-01 One', { date: '2025-01-01', status: 'agreed' }),
      ev('b', '2025-02-01 Two', { date: '2025-02-01', status: 'agreed' }),
    ];
    const phases = chronologyPhases(plain, chronParent);
    expect(phases).toHaveLength(1);
    expect(phases[0]!.label).toBe('Events');
  });

  it('keeps undated rows visible in their own phase', () => {
    const phases = chronologyPhases(
      [...events, ev('x', 'Mystery note', { status: 'to-check' })],
      chronParent,
    );
    expect(phases[phases.length - 1]!.id).toBe('undated');
    expect(phases[phases.length - 1]!.rows).toHaveLength(1);
  });
});

describe('chronologySummary', () => {
  it('counts statuses and spans the record', () => {
    const s = chronologySummary(events, chronParent);
    expect(s).toMatchObject({ total: 9, disputed: 3, toCheck: 1, agreed: 5, maxAmount: 800000 });
    expect(s.span).toBe('14 Feb 2025 – 9 Dec 2025');
  });
});

const tt = (id: string, title: string, properties: PageMeta['properties']) =>
  page(id, title, { parentId: 'tt', properties });

describe('ganttModel', () => {
  const today = new Date(2026, 0, 9); // demo date 9 Jan 2026
  const rows = [
    tt('1', '2026-01-16 Joint chronology exchange', {
      due: '2026-01-16',
      status: 'todo',
      milestone: true,
    }),
    tt('2', '2026-02-27 Witness statements', { due: '2026-02-27', status: 'todo', milestone: true }),
    tt('3', '2026-05-15 Hearing', { due: '2026-05-15', status: 'todo', milestone: true }),
  ];

  it('bars run from the previous deadline to each due date', () => {
    const g = ganttModel(rows, today);
    expect(g.bars.map((b) => b.start)).toEqual(['2026-01-09', '2026-01-16', '2026-02-27']);
    expect(g.bars[0]!.daysLeft).toBe(7);
    expect(g.bars.every((b) => b.width > 0 && b.left >= 0 && b.left + b.width <= 100.01)).toBe(true);
    expect(g.todayLeft).not.toBeNull();
    expect(g.ticks.length).toBeGreaterThanOrEqual(4);
    expect(g.ticks[0]!.label).toMatch(/Jan/);
  });

  it('same-day deadlines share a preparation window, not a sliver', () => {
    const g = ganttModel(
      [
        tt('1', '2026-01-16 AI disclosure log update', { due: '2026-01-16', status: 'doing' }),
        tt('2', '2026-01-16 Joint chronology exchange', {
          due: '2026-01-16',
          status: 'todo',
          milestone: true,
        }),
      ],
      today,
    );
    expect(g.bars.map((b) => b.start)).toEqual(['2026-01-09', '2026-01-09']);
    expect(g.bars[1]!.width).toBeGreaterThan(2);
  });

  it('an overdue open item stretches to today and counts the days', () => {
    const g = ganttModel(
      [tt('1', '2025-12-20 Costs submissions', { due: '2025-12-20', status: 'doing' })],
      today,
    );
    expect(g.bars[0]!.overdueDays).toBe(20);
    expect(g.bars[0]!.left + g.bars[0]!.width).toBeCloseTo(g.todayLeft!, 5);
  });

  it('a done item is never overdue, however late it was', () => {
    const g = ganttModel(
      [tt('1', '2025-12-20 Costs submissions', { due: '2025-12-20', status: 'done' })],
      today,
    );
    expect(g.bars[0]!.overdueDays).toBe(0);
    expect(g.bars[0]!.done).toBe(true);
  });

  it('empty and undated rows produce an empty chart, not NaN', () => {
    expect(ganttModel([], today).bars).toEqual([]);
    expect(ganttModel([tt('1', 'Someday', { status: 'todo' })], today).bars).toEqual([]);
  });
});

describe('case work clock', () => {
  it('parses stored totals and rejects garbage', () => {
    expect(parseWorkTime('{"totalSeconds":3661,"sessions":4}')).toEqual({
      totalSeconds: 3661,
      sessions: 4,
    });
    expect(parseWorkTime(null)).toEqual({ totalSeconds: 0, sessions: 0 });
    expect(parseWorkTime('not json')).toEqual({ totalSeconds: 0, sessions: 0 });
    expect(parseWorkTime('{"totalSeconds":-5,"sessions":"x"}')).toEqual({
      totalSeconds: 0,
      sessions: 0,
    });
  });

  it('counts only visible, focused, non-idle seconds', () => {
    expect(countsAsWork({ visible: true, focused: true, idleSeconds: 10 })).toBe(true);
    expect(countsAsWork({ visible: false, focused: true, idleSeconds: 10 })).toBe(false);
    expect(countsAsWork({ visible: true, focused: false, idleSeconds: 10 })).toBe(true);
    expect(countsAsWork({ visible: true, focused: false, idleSeconds: 120 })).toBe(false);
    expect(countsAsWork({ visible: true, focused: true, idleSeconds: 300 })).toBe(false);
  });

  it('formats durations for the header chip', () => {
    expect(fmtWorkTime(0)).toBe('0s');
    expect(fmtWorkTime(95)).toBe('1m');
    expect(fmtWorkTime(3600)).toBe('1h');
    expect(fmtWorkTime(4980)).toBe('1h 23m');
  });
});
