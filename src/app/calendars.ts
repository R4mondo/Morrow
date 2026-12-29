// calendars from other apps shown beside the tasks: an .ics file brought in once, or a calendar followed by
// its address and fetched again now and then. kept for the vault in .morrow/calendars.json, so they sync
import { useSyncExternalStore } from 'react';
import { MAX_ICS_BYTES, parseIcsDetailed } from '../core/ics';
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

// patrol 1512 C1: writes are queued in call order — a follow/remove
// landing while a refresh save is in flight publishes the newer
// table, and its write must land after (not race) the refresh's
let saveQueue: Promise<void> = Promise.resolve();
async function save(next: ExternalCalendar[]): Promise<void> {
  await loadCalendars();
  publish(next);
  const text = `${JSON.stringify({ calendars: next }, null, 2)}\n`;
  const write = saveQueue.then(async () => {
    await desktop?.vault?.apply([{ op: 'write', path: FILE, text }]);
  });
  saveQueue = write.catch(() => {});
  await write;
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
    // Astra R3: the bridge is handed the byte ceiling so a native
    // fetcher stops while receiving; this side still re-checks the
    // received bytes (byte length, not UTF-16 code units, 3a)
    const text = await desktop.fetchCalendar(url.trim(), MAX_ICS_BYTES);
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
// ids the last completed pass actually refreshed: a chained forced
// pass skips them instead of re-fetching (and re-recording) what
// was refreshed seconds earlier in the same chain (patrol 1512 P2)
let lastRefreshedIds = new Set<string>();
export function refreshCalendars(force = false): Promise<void> {
  return startRefresh(force, undefined);
}
function startRefresh(force: boolean, skipIds: Set<string> | undefined): Promise<void> {
  // patrol 1412 P2: a force refresh joining a non-force flight
  // silently skipped calendars that were not due — chain a forced
  // pass after the current flight instead
  if (refreshInFlight && force && !refreshFlightForced) {
    return refreshInFlight.then(() => startRefresh(true, lastRefreshedIds));
  }
  if (!refreshInFlight) {
    refreshFlightForced = force;
    refreshInFlight = refreshCalendarsOnce(force, skipIds).finally(() => {
      refreshInFlight = null;
      refreshFlightForced = false;
    });
  }
  return refreshInFlight;
}

async function refreshCalendarsOnce(
  force: boolean,
  skipIds: Set<string> | undefined,
): Promise<void> {
  await loadCalendars();
  lastRefreshedIds = new Set();
  if (!desktop?.fetchCalendar) return;
  const due = calendars.some(
    (calendar) =>
      calendar.url &&
      !skipIds?.has(calendar.id) &&
      (force || Date.now() - calendar.updatedAt >= REFRESH_MS),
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
      let keptTruncated = 0;
      // patrol 1512 C1: collect results by id and merge into the
      // CURRENT table at save time — mapping the entry snapshot
      // and saving it whole silently rolled back every follow /
      // import / remove that landed during the fetch
      const updates = new Map<string, { url: string; events: CalendarEvent[]; updatedAt: number }>();
      await Promise.all(
        calendars.map(async (calendar) => {
          if (
            !calendar.url ||
            skipIds?.has(calendar.id) ||
            (!force && Date.now() - calendar.updatedAt < REFRESH_MS)
          )
            return;
          attempted++;
          try {
            const fetched = await desktop!.fetchCalendar!(calendar.url, MAX_ICS_BYTES);
            // Astra R3: over-limit (bytes or events) keeps the
            // previous snapshot and is reported — a truncated parse
            // never silently overwrites complete events
            if (new TextEncoder().encode(fetched).length > MAX_ICS_BYTES) {
              keptTruncated++;
              return;
            }
            const { events, truncated } = parseIcsDetailed(fetched);
            if (truncated) {
              keptTruncated++;
              return;
            }
            refreshed++;
            total += events.length;
            updates.set(calendar.id, { url: calendar.url, events, updatedAt: Date.now() });
          } catch {
            // unreachable calendar keeps what it had
          }
        }),
      );
      lastRefreshedIds = new Set(updates.keys());
      if (refreshed > 0)
        await save(
          calendars.map((calendar) => {
            const update = updates.get(calendar.id);
            return update && calendar.url === update.url
              ? { ...calendar, events: update.events, updatedAt: update.updatedAt }
              : calendar;
          }),
        );
      // patrol 1152 P2: fetches happened even when every one failed;
      // null read as "nothing imported" and hid the network egress
      const keptNote =
        keptTruncated > 0
          ? `; ${keptTruncated} over the import limit, previous snapshot kept (truncated fetch not applied)`
          : '';
      return refreshed > 0
        ? `${refreshed} calendars, ${total} events${keptNote}`
        : `${attempted} calendars attempted, none refreshed, previous events kept${keptNote}`;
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
