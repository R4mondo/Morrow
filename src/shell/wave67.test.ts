import { describe, expect, it } from 'vitest';

import { allTimeZones, systemTimeZone, zonedMoment, zoneOffsetLabel } from '../app/zones';

// wave67: zones (never attacked before; only a candidate mention in the
// wave66 ledger). The picked zone comes from preferences (validated on
// load), the wall-clock fields from a task/reminder date and time, and
// allTimeZones feeds the settings picker whose value is the picked zone
// or, while automatic, the system zone. Intl.supportedValuesOf('timeZone')
// never lists UTC, so a UTC system turning automatic off holds a value
// the picker cannot show as chosen or pick again. And a non-finite field
// must not throw only when a zone is picked: without one the same call
// quietly returns NaN.

describe('wave67 zones', () => {
  it('the picker list always contains UTC and the system zone, once each', () => {
    const zones = allTimeZones();
    expect(zones.filter((zone) => zone === 'UTC')).toHaveLength(1);
    expect(zones.filter((zone) => zone === systemTimeZone())).toHaveLength(1);
    expect(new Set(zones).size).toBe(zones.length);
  });

  it('a non-finite field returns NaN with a zone picked, as without one', () => {
    expect(zonedMoment(2026, 0, 1, Number.NaN, 0, 'Asia/Kolkata')).toBeNaN();
    expect(zonedMoment(2026, 0, 1, 9, Number.POSITIVE_INFINITY, 'UTC')).toBeNaN();
    expect(zonedMoment(Number.NaN, 0, 1, 9, 0, 'America/New_York')).toBeNaN();
    expect(zonedMoment(2026, 0, 1, Number.NaN, 0, null)).toBeNaN();
  });

  it('an ambiguous fall-back time takes its first showing, like the local clock', () => {
    // 2026-11-01 01:30 in New York shows twice; the local Date picks the
    // first (EDT), and picking the zone explicitly must agree
    expect(new Date(zonedMoment(2026, 10, 1, 1, 30, 'America/New_York')).toISOString()).toBe(
      '2026-11-01T05:30:00.000Z',
    );
    // Lord Howe falls back only half an hour: 01:45 on 2026-04-05 twice
    expect(new Date(zonedMoment(2026, 3, 5, 1, 45, 'Australia/Lord_Howe')).toISOString()).toBe(
      '2026-04-04T14:45:00.000Z',
    );
    // east of UTC the same rule: Berlin 02:30 on 2026-10-25, Casablanca
    // 02:30 on 2026-02-15 (Ramadan clocks go back) both show twice
    expect(new Date(zonedMoment(2026, 9, 25, 2, 30, 'Europe/Berlin')).toISOString()).toBe(
      '2026-10-25T00:30:00.000Z',
    );
    expect(new Date(zonedMoment(2026, 1, 15, 2, 30, 'Africa/Casablanca')).toISOString()).toBe(
      '2026-02-15T01:30:00.000Z',
    );
  });

  it('a skipped spring-forward time shifts forward past the gap', () => {
    expect(new Date(zonedMoment(2026, 2, 8, 2, 30, 'America/New_York')).toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
    // Lord Howe springs forward half an hour: 02:15 on 2026-10-04 never shows
    expect(new Date(zonedMoment(2026, 9, 4, 2, 15, 'Australia/Lord_Howe')).toISOString()).toBe(
      '2026-10-03T15:45:00.000Z',
    );
    // Berlin 02:30 on 2026-03-29 never shows; Apia skipped 2011-12-30
    // whole, so 09:00 that day lands 09:00 on the 31st, not the 29th
    expect(new Date(zonedMoment(2026, 2, 29, 2, 30, 'Europe/Berlin')).toISOString()).toBe(
      '2026-03-29T01:30:00.000Z',
    );
    expect(new Date(zonedMoment(2011, 11, 30, 9, 0, 'Pacific/Apia')).toISOString()).toBe(
      '2011-12-30T19:00:00.000Z',
    );
  });

  it('quarter-hour and dateline zones land on the wall time asked for', () => {
    expect(new Date(zonedMoment(2026, 0, 15, 9, 0, 'Asia/Kathmandu')).toISOString()).toBe(
      '2026-01-15T03:15:00.000Z',
    );
    expect(new Date(zonedMoment(2026, 0, 15, 9, 0, 'Pacific/Kiritimati')).toISOString()).toBe(
      '2026-01-14T19:00:00.000Z',
    );
    expect(new Date(zonedMoment(2026, 0, 15, 9, 0, 'Pacific/Chatham')).toISOString()).toBe(
      '2026-01-14T19:15:00.000Z',
    );
  });

  it('two-hour, quarter-hour and midnight clock changes read the same way', () => {
    // Troll falls back two hours: 01:30 on 2026-10-25 shows twice
    expect(new Date(zonedMoment(2026, 9, 25, 1, 30, 'Antarctica/Troll')).toISOString()).toBe(
      '2026-10-24T23:30:00.000Z',
    );
    // Chatham falls back 2026-04-05 and springs forward 2026-09-27,
    // three quarters of an hour off the hour both times
    expect(new Date(zonedMoment(2026, 3, 5, 3, 15, 'Pacific/Chatham')).toISOString()).toBe(
      '2026-04-04T13:30:00.000Z',
    );
    expect(new Date(zonedMoment(2026, 8, 27, 3, 15, 'Pacific/Chatham')).toISOString()).toBe(
      '2026-09-26T14:30:00.000Z',
    );
    // Santiago changes at midnight: 00:30 on 2026-09-06 never shows,
    // 23:30 on 2026-04-04 shows twice
    expect(new Date(zonedMoment(2026, 8, 6, 0, 30, 'America/Santiago')).toISOString()).toBe(
      '2026-09-06T04:30:00.000Z',
    );
    expect(new Date(zonedMoment(2026, 3, 4, 23, 30, 'America/Santiago')).toISOString()).toBe(
      '2026-04-05T02:30:00.000Z',
    );
    // Casablanca springs forward out of Ramadan: 02:30 on 2026-03-22
    expect(new Date(zonedMoment(2026, 2, 22, 2, 30, 'Africa/Casablanca')).toISOString()).toBe(
      '2026-03-22T02:30:00.000Z',
    );
  });

  it('offset labels cover the extremes and negative half hours', () => {
    const winter = Date.UTC(2026, 11, 19, 12);
    expect(zoneOffsetLabel('Pacific/Kiritimati', winter)).toBe('UTC+14:00');
    expect(zoneOffsetLabel('Asia/Kathmandu', winter)).toBe('UTC+05:45');
    expect(zoneOffsetLabel('America/St_Johns', winter)).toBe('UTC−03:30');
    expect(zoneOffsetLabel('Pacific/Niue', winter)).toBe('UTC−11:00');
  });
});
