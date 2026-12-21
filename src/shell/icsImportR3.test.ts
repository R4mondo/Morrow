// Astra verdict 2026-12-22 R3 (kimi26): ICS counts must be actuals.
// Database import: createRow returning null is a failure, a failed
// description write is reported separately, truncation is distinct
// from partial failure. Calendar auto-refresh: an over-limit fetch
// keeps the previous snapshot and says so instead of silently
// overwriting with a truncated parse.
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: '',
  records: [] as string[],
  fetchResult: '',
  fetchArgs: [] as unknown[][],
}));
vi.mock('../app/platform/desktop', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    desktop: {
      vault: {
        readText: async () => h.store || null,
        apply: async (ops: { text: string }[]) => {
          h.store = ops[0]!.text;
          return [{ ok: true }];
        },
      },
      fetchCalendar: (...args: unknown[]) => {
        h.fetchArgs.push(args);
        return Promise.resolve(h.fetchResult);
      },
    },
  };
});
vi.mock('../app/platform/recordedSave', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    recordedImport: async (label: string, run: () => Promise<string | null>) => {
      const summary = await run();
      h.records.push(`${label}: ${summary ?? ''}`);
      return summary;
    },
  };
});

const event = (i: number, description = '') =>
  `BEGIN:VEVENT\nUID:u${i}\nDTSTART;VALUE=DATE:20270101\nSUMMARY:Event ${i}\n${
    description ? `DESCRIPTION:${description}\n` : ''
  }END:VEVENT`;
const ics = (count: number) =>
  `BEGIN:VCALENDAR\n${Array.from({ length: count }, (_, i) => event(i)).join('\n')}\nEND:VCALENDAR`;

describe('R3 database ICS import counts actuals', () => {
  it('createRow null = failed, setDoc failure separate, truncation distinct', async () => {
    const core = (await import('../core/ics')) as Record<string, unknown>;
    const apply = core.applyIcsImport as
      | ((
          parsed: { events: unknown[]; total: number; truncated: boolean },
          limit: number,
          createRow: (event: never) => string | null,
          setDoc: (id: string, event: never) => boolean,
        ) => { created: number; failed: number; descriptionFailed: number; truncated: number })
      | undefined;
    expect(typeof apply).toBe('function');
    const { parseIcsDetailed } = await import('../core/ics');
    const text = `BEGIN:VCALENDAR\n${event(1, 'notes one')}\n${event(2, 'notes two')}\n${event(3)}\n${event(4)}\nEND:VCALENDAR`;
    const parsed = parseIcsDetailed(text);
    let calls = 0;
    const result = apply!(
      parsed,
      3, // limit below total: 1 truncated away, distinct from failures
      () => (++calls === 2 ? null : `row-${calls}`),
      (id) => id !== 'row-1', // first description write fails
    );
    expect(result).toEqual({ created: 2, failed: 1, descriptionFailed: 1, truncated: 1 });
  });
});

describe('R3 calendar auto-refresh truncation keeps the snapshot', () => {
  it('over-limit refresh does not overwrite, and the record says so', async () => {
    vi.resetModules();
    h.store = JSON.stringify({
      calendars: [
        {
          id: 'cal1',
          name: 'Followed',
          url: 'https://example.com/cal.ics',
          events: [{ date: '2026-12-25', time: null, title: 'Kept event', description: '', uid: 'k1' }],
          updatedAt: 0,
        },
      ],
    });
    h.records = [];
    h.fetchArgs = [];
    h.fetchResult = ics(10_001); // past MAX_ICS_EVENTS: parse truncates
    const calendars = await import('../app/calendars');
    await calendars.refreshCalendars(true);
    const stored = JSON.parse(h.store) as { calendars: Array<{ events: Array<{ title: string }> }> };
    expect(stored.calendars[0]!.events.map((e) => e.title)).toEqual(['Kept event']);
    expect(h.records.join('\n')).toMatch(/truncat|over.*limit|kept/i);
    // the bridge is told the byte ceiling so a native fetcher can
    // stop while receiving, not after the whole body lands
    expect(h.fetchArgs[0]![1]).toBe(10 * 1024 * 1024);
  });

  it('in-limit refresh still replaces the snapshot', async () => {
    vi.resetModules();
    h.store = JSON.stringify({
      calendars: [
        {
          id: 'cal1',
          name: 'Followed',
          url: 'https://example.com/cal.ics',
          events: [{ date: '2026-12-25', time: null, title: 'Old event', description: '', uid: 'k1' }],
          updatedAt: 0,
        },
      ],
    });
    h.records = [];
    h.fetchResult = ics(2);
    const calendars = await import('../app/calendars');
    await calendars.refreshCalendars(true);
    const stored = JSON.parse(h.store) as { calendars: Array<{ events: Array<{ title: string }> }> };
    expect(stored.calendars[0]!.events).toHaveLength(2);
  });
});
