// calendars from other apps shown beside the tasks: an .ics file brought in once, or a calendar followed by
// its address and fetched again now and then. kept for the vault in .morrow/calendars.json, so they sync
import { useSyncExternalStore } from 'react';
import { MAX_ICS_BYTES, parseIcs, parseIcsDetailed } from '../core/ics';
import type { CalendarEvent } from '../core/ics';
import { desktop } from './platform/desktop';
import { newId } from './platform/files';
import { recordedImport } from './platform/recordedSave';

export interface ExternalCalendar {
  id: string;
  name: string;
  // the address it is fetched from, null for a file brought in once
  url: string | null;
  events: CalendarEvent[];
  updatedAt: number;
}

const FILE = '.morrow/calendars.json';
// a followed calendar is fetched again once it is this old
const REFRESH_MS = 60 * 60 * 1000;
let calendars: ExternalCalendar[] = [];
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: ExternalCalendar[]): void {
  calendars = next;
  listeners.forEach((listener) => listener());
}

function read(raw: unknown): ExternalCalendar[] {
  const list = (raw as { calendars?: unknown } | null)?.calendars;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: Partial<ExternalCalendar>) =>
    item && typeof item.id === 'string' && typeof item.name === 'string' && Array.isArray(item.events)
      ? [
          {
            id: item.id,
            name: item.name.slice(0, 80),
            url: typeof item.url === 'string' ? item.url : null,
            events: item.events.filter(
              (event): event is CalendarEvent =>
                !!event && typeof event.date === 'string' && typeof event.title === 'string',
            ),
            updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
          },
        ]
      : [],
  );
}

export function loadCalendars(): Promise<void> {
  loaded ??= (async () => {
    try {
      const text = await desktop?.vault?.readText(FILE);
      publish(text ? read(JSON.parse(text)) : []);
    } catch {
      // no calendars brought in yet
    }
  })();
  return loaded;
}

export function useCalendars(): ExternalCalendar[] {
  void loadCalendars();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => calendars,
  );
}

async function save(next: ExternalCalendar[]): Promise<void> {
  await loadCalendars();
  publish(next);
  await desktop?.vault?.apply([
    { op: 'write', path: FILE, text: `${JSON.stringify({ calendars: next }, null, 2)}\n` },
  ]);
}

// the name a calendar gives itself, or the file's or address's own
function calendarName(text: string, fallback: string): string {
  const name = /^X-WR-CALNAME:(.+)$/m.exec(text)?.[1]?.trim();
  return (name || fallback).slice(0, 80);
}

export async function importCalendarFile(file: File): Promise<number> {
  // size gate before the file is read into memory (NO-GO 3)
  if (file.size > MAX_ICS_BYTES) throw new Error('That calendar file is too large to import.');
  let count = 0;
  await recordedImport('calendar (.ics) import', async () => {
    await loadCalendars();
    const text = await file.text();
    const { events, truncated, total } = parseIcsDetailed(text);
    if (truncated)
      throw new Error(`That calendar has ${total} events; only the first ${events.length} fit the import limit, so nothing was imported.`);
    const name = calendarName(text, file.name.replace(/\.ics$/i, ''));
    await save([...calendars, { id: newId(), name, url: null, events, updatedAt: Date.now() }]);
    count = events.length;
    return `${count} events`;
  });
  return count;
}

export async function followCalendar(url: string): Promise<number> {
  let count = 0;
  await recordedImport('calendar subscription import', async () => {
    await loadCalendars();
    if (!desktop?.fetchCalendar) throw new Error('Not available.');
    const text = await desktop.fetchCalendar(url.trim());
    // byte length, not UTF-16 code units (re-review 3a); the fetch
    // itself is desktop-side, this gate bounds what is kept/parsed
    if (new TextEncoder().encode(text).length > MAX_ICS_BYTES)
      throw new Error('That calendar is too large to import.');
    const { events, truncated, total } = parseIcsDetailed(text);
    if (truncated)
      throw new Error(`That calendar has ${total} events; only the first ${events.length} fit the import limit, so nothing was imported.`);
    const fallback = (() => {
      try {
        return new URL(url.replace(/^webcal:/i, 'https:')).hostname;
      } catch {
        return 'Calendar';
      }
    })();
    await save([
      ...calendars,
      { id: newId(), name: calendarName(text, fallback), url: url.trim(), events, updatedAt: Date.now() },
    ]);
    count = events.length;
    return `${count} events`;
  });
  return count;
}

export function removeCalendar(id: string): Promise<void> {
  return save(calendars.filter((calendar) => calendar.id !== id));
}

// followed calendars that are an hour old or more are fetched again, one that can't be reached keeps what
// it had. Patrol 1152 P2: concurrent refreshes join one flight —
// two callers used to double-fetch and double-log the same refresh.
let refreshInFlight: Promise<void> | null = null;
let refreshFlightForced = false;
export function refreshCalendars(force = false): Promise<void> {
  // patrol 1412 P2: a force refresh joining a non-force flight
  // silently skipped calendars that were not due — chain a forced
  // pass after the current flight instead
  if (refreshInFlight && force && !refreshFlightForced) {
    return refreshInFlight.then(() => refreshCalendars(true));
  }
  if (!refreshInFlight) {
    refreshFlightForced = force;
    refreshInFlight = refreshCalendarsOnce(force).finally(() => {
      refreshInFlight = null;
      refreshFlightForced = false;
    });
  }
  return refreshInFlight;
}

async function refreshCalendarsOnce(force: boolean): Promise<void> {
  await loadCalendars();
  if (!desktop?.fetchCalendar) return;
  const due = calendars.some(
    (calendar) => calendar.url && (force || Date.now() - calendar.updatedAt >= REFRESH_MS),
  );
  if (!due) return;
  // E2: the hourly auto-refresh is a network fetch + import with no
  // user click; it records like the first subscription did. A broken
  // disclosure log fetches nothing (fail-closed) and keeps old events.
  try {
    await recordedImport('calendar subscription refresh', async () => {
      let refreshed = 0;
      let attempted = 0;
      let total = 0;
      const next = await Promise.all(
        calendars.map(async (calendar) => {
          if (!calendar.url || (!force && Date.now() - calendar.updatedAt < REFRESH_MS))
            return calendar;
          attempted++;
          try {
            const fetched = await desktop!.fetchCalendar!(calendar.url);
            if (new TextEncoder().encode(fetched).length > MAX_ICS_BYTES) return calendar;
            const events = parseIcs(fetched);
            refreshed++;
            total += events.length;
            return { ...calendar, events, updatedAt: Date.now() };
          } catch {
            return calendar;
          }
        }),
      );
      if (refreshed > 0) await save(next);
      // patrol 1152 P2: fetches happened even when every one failed;
      // null read as "nothing imported" and hid the network egress
      return refreshed > 0
        ? `${refreshed} calendars, ${total} events`
        : `${attempted} calendars attempted, none refreshed, previous events kept`;
    });
  } catch {
    // intent line unwritable: nothing fetched, old events stay
  }
}

// every event on each day, from all the calendars
export function eventsByDay(
  list: ExternalCalendar[],
): Map<string, Array<CalendarEvent & { calendar: string }>> {
  const days = new Map<string, Array<CalendarEvent & { calendar: string }>>();
  for (const calendar of list)
    for (const event of calendar.events) {
      const entry = { ...event, calendar: calendar.name };
      const day = days.get(event.date);
      if (day) day.push(entry);
      else days.set(event.date, [entry]);
    }
  for (const day of days.values()) day.sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99'));
  return days;
}
