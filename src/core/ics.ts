// calendars as .ics files, the format google calendar, outlook and apple calendar all read and write. a
// database's rows go out as events on their dates, and events come in as rows

export interface CalendarEvent {
  // yyyy-mm-dd, the day the event is on
  date: string;
  // hh:mm when the event has a time of day
  time: string | null;
  title: string;
  description: string;
  uid: string;
}

const escapeText = (text: string) =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/[;,]/g, (char) => `\\${char}`);
const unescapeText = (text: string) =>
  text.replace(/\\([\\;,nN])/g, (_all, char: string) => (char === 'n' || char === 'N' ? '\n' : char));

// lines longer than 75 octets are folded, the way the format asks
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = ` ${rest.slice(74)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

const compact = (date: string) => date.replace(/-/g, '');
const nextDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  const next = new Date(Date.UTC(y!, m! - 1, d! + 1));
  return next.toISOString().slice(0, 10);
};

export function eventsToIcs(name: string, events: CalendarEvent[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Morrow//Morrow//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeText(name)}`,
  ];
  for (const event of events) {
    lines.push('BEGIN:VEVENT', `UID:${event.uid}`, `DTSTAMP:${stamp}`);
    if (event.time) {
      // a time of day is local time, the way it was written in the page
      lines.push(`DTSTART:${compact(event.date)}T${event.time.replace(':', '')}00`);
    } else {
      lines.push(
        `DTSTART;VALUE=DATE:${compact(event.date)}`,
        `DTEND;VALUE=DATE:${compact(nextDay(event.date))}`,
      );
    }
    lines.push(`SUMMARY:${escapeText(event.title)}`);
    if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// patrol 2026-12-21 NO-GO 3: an .ics is untrusted input — entrances
// refuse files past MAX_ICS_BYTES before reading them, and the parser
// itself caps events and field lengths so a followed calendar or a
// hand-fed string cannot grow without bound either.
export const MAX_ICS_BYTES = 10 * 1024 * 1024;
export const MAX_ICS_EVENTS = 10_000;
const MAX_ICS_FIELD = 1000;
const MAX_ICS_DESCRIPTION = 10_000;

// the events in an .ics file, each on the day it starts. times in utc are moved to this computer's time
export interface IcsParseResult {
  events: CalendarEvent[];
  /** events present in the input, before the cap */
  total: number;
  truncated: boolean;
}

export function parseIcs(text: string): CalendarEvent[] {
  return parseIcsDetailed(text).events;
}

export interface IcsImportOutcome {
  /** rows actually created */
  created: number;
  /** createRow returned null */
  failed: number;
  /** row created but its description write failed */
  descriptionFailed: number;
  /** events past the import limit, never attempted */
  truncated: number;
}

/**
 * Astra R3: import counts are actuals, never the theoretical
 * min(events, limit). A null from createRow is a failure, a failed
 * description write is reported separately from both, and events
 * past the limit are truncation — three different facts.
 */
export function applyIcsImport(
  parsed: IcsParseResult,
  limit: number,
  createRow: (event: CalendarEvent) => string | null,
  setDescription: (id: string, event: CalendarEvent) => boolean,
): IcsImportOutcome {
  const outcome: IcsImportOutcome = {
    created: 0,
    failed: 0,
    descriptionFailed: 0,
    truncated: Math.max(0, parsed.total - limit),
  };
  for (const event of parsed.events.slice(0, limit)) {
    const id = createRow(event);
    if (!id) {
      outcome.failed += 1;
      continue;
    }
    outcome.created += 1;
    if (event.description && !setDescription(id, event)) outcome.descriptionFailed += 1;
  }
  return outcome;
}

/** re-review 3b: truncation is reported, never posed as complete */
export function parseIcsDetailed(text: string): IcsParseResult {
  const lines = text.slice(0, MAX_ICS_BYTES).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: CalendarEvent[] = [];
  let total = 0;
  let current: Partial<CalendarEvent> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = { title: '', description: '', time: null };
    else if (line === 'END:VEVENT') {
      if (current?.date) {
        total += 1;
        if (events.length < MAX_ICS_EVENTS)
          events.push({ uid: current.uid ?? `${current.date}-${events.length}`, ...current } as CalendarEvent);
      }
      current = null;
    } else if (current) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const [key, ...params] = line.slice(0, colon).split(';');
      const value = line.slice(colon + 1);
      if (key === 'SUMMARY') current.title = unescapeText(value).slice(0, MAX_ICS_FIELD);
      else if (key === 'DESCRIPTION') current.description = unescapeText(value).slice(0, MAX_ICS_DESCRIPTION);
      else if (key === 'UID') current.uid = value.slice(0, MAX_ICS_FIELD);
      else if (key === 'DTSTART') {
        const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?$/.exec(value);
        if (!match) continue;
        const [, y, m, d, hh, mm, utc] = match;
        if (!hh || params.includes('VALUE=DATE')) {
          current.date = `${y}-${m}-${d}`;
          current.time = null;
        } else {
          const at = utc
            ? new Date(Date.UTC(+y!, +m! - 1, +d!, +hh, +mm!))
            : new Date(+y!, +m! - 1, +d!, +hh, +mm!);
          const pad = (n: number) => String(n).padStart(2, '0');
          current.date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
          current.time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
        }
      }
    }
  }
  return { events, total, truncated: total > events.length || text.length > MAX_ICS_BYTES };
}
