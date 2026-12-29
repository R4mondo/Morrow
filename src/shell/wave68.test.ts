import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';

// wave68 attack surface: chronoTimeMath. The diversion-window case needs
// a DST fall-back between the dispute and the +14-day event, so pin the
// zone before the module (and any Date) is touched.
process.env.TZ = 'Europe/London';
const { chronologyPhases, chronologySummary, ganttModel, parseDay } = await import('./chronoTimeMath');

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

const parent = page('chron', 'Chronology', {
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

const ev = (id: string, properties: PageMeta['properties']) =>
  page(id, `Event ${id}`, { parentId: 'chron', properties });

describe('wave68 chronoTimeMath attacks', () => {
  it('a nonexistent calendar day is undated, not silently rolled into the next month', () => {
    // 2026-02-30 does not exist; Date rolls it to 2 Mar, so the row used
    // to sort/display as 30 Feb while bucketing as 2 Mar. A month-13
    // date already landed in Undated — same class, same treatment.
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('2025-02-29')).toBeNull();
    expect(parseDay('2026-04-31')).toBeNull();
    expect(parseDay('2024-02-29')).not.toBeNull();
    const phases = chronologyPhases(
      [ev('a', { date: '2026-02-30', status: 'agreed' }), ev('b', { date: '2026-03-01', status: 'agreed' })],
      parent,
    );
    expect(phases.map((p) => p.id)).toEqual(['contract', 'undated']);
    expect(phases[0]!.from).toBe('2026-03-01');
    // and a gantt due date that does not exist draws no bar
    const g = ganttModel([ev('c', { due: '2026-02-30', status: 'todo' })], new Date(2026, 0, 9));
    expect(g.bars).toEqual([]);
  });

  it('the contested-payment window is 14 calendar days, DST fall-back included', () => {
    // London clocks go back 26 Oct 2025: 20 Oct -> 3 Nov is 14 calendar
    // days but 337 absolute hours, so a millisecond window dropped the
    // +14d event into aftermath while the spring equivalent stayed in.
    const phases = chronologyPhases(
      [
        ev('a', { date: '2025-10-20', status: 'disputed' }),
        ev('b', { date: '2025-11-03', status: 'agreed' }),
        ev('c', { date: '2025-11-04', status: 'agreed' }),
      ],
      parent,
    );
    const diversion = phases.find((p) => p.id === 'diversion')!;
    expect(diversion.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(phases.find((p) => p.id === 'aftermath')!.rows.map((r) => r.id)).toEqual(['c']);
  });

  it('a non-finite amount does not poison the largest-amount figure', () => {
    // hand-edited/imported frontmatter can carry .nan/.inf amounts; one
    // such row turned every "up to £…" into £NaN / £∞.
    const rows = [
      ev('a', { date: '2025-04-08', status: 'disputed', amount: 500000 }),
      ev('b', { date: '2025-04-09', status: 'agreed', amount: NaN }),
      ev('c', { date: '2025-04-10', status: 'agreed', amount: Infinity }),
    ];
    expect(chronologySummary(rows, parent).maxAmount).toBe(500000);
    expect(chronologyPhases(rows, parent)[0]!.maxAmount).toBe(500000);
    expect(chronologySummary([ev('d', { date: '2025-04-08', amount: NaN })], parent).maxAmount).toBeNull();
  });

  it('excluded pins: real leap day, month-13 undated, spring window', () => {
    expect(parseDay('2026-13-01')).toBeNull();
    expect(parseDay('2026-01-00')).toBeNull();
    // spring forward: 17 Mar -> 31 Mar 2025 is also 14 calendar days
    const phases = chronologyPhases(
      [
        ev('a', { date: '2025-03-17', status: 'disputed' }),
        ev('b', { date: '2025-03-31', status: 'agreed' }),
      ],
      parent,
    );
    expect(phases.find((p) => p.id === 'diversion')!.rows.map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('wave68 re-attack from another angle', () => {
  it('parseDay agrees with the calendar for every month/day, small years included', () => {
    const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (const y of [2023, 2024, 2025, 2026, 1900, 2000]) {
      for (let m = 1; m <= 12; m++) {
        for (let d = 1; d <= 31; d++) {
          const v = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          expect(parseDay(v) !== null, v).toBe(d <= daysIn(y, m));
        }
      }
    }
    expect(parseDay('0099-06-15')).not.toBeNull();
    expect(parseDay('0001-01-01')).not.toBeNull();
    // only non-finite amounts: no figure at all, not -£∞
    expect(
      chronologySummary([ev('e', { date: '2025-04-08', amount: -Infinity })], parent).maxAmount,
    ).toBeNull();
  });
});
