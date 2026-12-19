// times in a time zone picked in settings rather than the one this computer is in
import { getPreferences } from './platform/preferences';

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function allTimeZones(): string[] {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const zones = supported ? supported('timeZone') : [];
  // the supported list never names UTC, and may not name this computer's
  // zone either; the picker holds one or the other as its value, so both
  // belong in the list, once each
  const missing = ['UTC', systemTimeZone()].filter((zone) => !zones.includes(zone));
  return [...new Set([...missing, ...zones])];
}

// how far ahead of utc the zone's clocks are at a moment, in milliseconds
function offsetAt(zone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return wall - Math.floor(at / 1000) * 1000;
}

const DAY_MS = 86_400_000;

// the moment a clock in the zone shows this day and time. without a zone picked, this computer's clock
export function zonedMoment(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  zone: string | null = getPreferences().timeZone,
): number {
  if (!zone) return new Date(year, month, day, hour, minute).getTime();
  const wall = Date.UTC(year, month, day, hour, minute);
  // a field that is not a number makes no moment, picked zone or not;
  // formatting an invalid date would throw instead of saying so
  if (!Number.isFinite(wall)) return Number.NaN;
  // the offsets a day either side of the wall time cover a clock change
  // landing on it. each gives a candidate moment: one whose clock really
  // shows the time asked for wins, the earlier of the two when the clocks
  // went back and it shows twice, as this computer's own clock reads it
  const offsets = new Set([offsetAt(zone, wall - DAY_MS), offsetAt(zone, wall + DAY_MS)]);
  const candidates = [...offsets].map((offset) => {
    const at = wall - offset;
    return { at, shown: at + offsetAt(zone, at) };
  });
  const showing = candidates.filter((candidate) => candidate.shown === wall);
  if (showing.length) return Math.min(...showing.map((candidate) => candidate.at));
  // the clocks went forward over this time, so it never shows: land as
  // far past it as it sat into the gap, again as the local clock reads it
  const past = candidates.filter((candidate) => candidate.shown > wall).sort((a, b) => a.shown - b.shown);
  return (past[0] ?? candidates[0]!).at;
}

// a moment as the zone's clock shows it, "UTC+05:30", for the list of zones
export function zoneOffsetLabel(zone: string, at = Date.now()): string {
  const minutes = Math.round(offsetAt(zone, at) / 60_000);
  const sign = minutes < 0 ? '−' : '+';
  const abs = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}
