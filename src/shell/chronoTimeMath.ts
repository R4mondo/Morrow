// Lane C presentation logic for Chronology + Timetable: phase grouping,
// Gantt scale maths and the local case-work clock. Pure functions only —
// rendering lives in ChronoTimetable.tsx, persistence in the vault /
// localStorage, so everything here is unit-testable without a DOM.
import { displayTitle } from '../core/model';
import type { PageMeta } from '../core/model';
import { daysUntil, fmtDate, propLabel, stripDatePrefix } from './data';

const DAY = 86_400_000;
const isoOf = (t: number): string => {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const parseDay = (value: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const t = new Date(`${value}T00:00:00`).getTime();
  // Date rolls a nonexistent day into the next month (30 Feb -> 2 Mar)
  // instead of failing; the row would sort and display as the written
  // date while bucketing as the rolled one. Round-trip or undated —
  // the same treatment a month-13 date already got.
  return Number.isNaN(t) || isoOf(t) !== value ? null : t;
};

// ---------------------------------------------------------------- Chronology

export interface ChronoPhase {
  id: string;
  label: string;
  from: string;
  to: string;
  rows: PageMeta[];
  disputed: number;
  toCheck: number;
  /** largest single amount — amounts repeat across events (the same
   * £500k is ordered, invoiced, diverted…), so a sum would invent
   * exposure that does not exist */
  maxAmount: number | null;
}

const statusOf = (row: PageMeta, parent: PageMeta | undefined) =>
  propLabel(row, parent, 'status');

/**
 * Group events into the phases of the dispute, anchored on the record
 * itself rather than hard-coded dates:
 *   1. before the first disputed event — contract & performance
 *   2. the first disputed cluster (14 days from its start) — the
 *      contested payment window
 *   3. after that, before proceedings — further performance / invoices
 *   4. from "Request for Arbitration" — proceedings
 * A case without those anchors degrades to fewer, still honest phases.
 */
export function chronologyPhases(
  rows: PageMeta[],
  parent: PageMeta | undefined,
): ChronoPhase[] {
  const dated = rows.filter((r) => parseDay(String(r.properties.date ?? '')) !== null);
  const undated = rows.filter((r) => parseDay(String(r.properties.date ?? '')) === null);
  const sorted = [...dated].sort((a, b) =>
    String(a.properties.date).localeCompare(String(b.properties.date)),
  );
  const proceedingsAt = sorted.findIndex((r) =>
    /request for arbitration|notice of arbitration/i.test(displayTitle(r)),
  );
  const disputeAt = sorted.findIndex((r) => statusOf(r, parent) === 'Disputed');
  const disputeStart =
    disputeAt >= 0 ? parseDay(String(sorted[disputeAt]!.properties.date))! : null;

  const bucket = (r: PageMeta, i: number): string => {
    if (proceedingsAt >= 0 && i >= proceedingsAt) return 'proceedings';
    if (disputeStart === null || i < disputeAt) return 'contract';
    const t = parseDay(String(r.properties.date))!;
    // 14 calendar days: across a DST fall-back that span is 337
    // absolute hours, so a raw millisecond window would drop the
    // +14d event the spring equivalent keeps
    return Math.round((t - disputeStart) / DAY) <= 14 ? 'diversion' : 'aftermath';
  };
  const labels: Record<string, string> = {
    contract: 'Contract & performance',
    diversion: 'The contested payment',
    aftermath: 'Further orders & outstanding invoices',
    proceedings: 'Proceedings',
    undated: 'Undated',
  };
  const order = ['contract', 'diversion', 'aftermath', 'proceedings', 'undated'];
  const groups = new Map<string, PageMeta[]>();
  sorted.forEach((r, i) => {
    const id = bucket(r, i);
    groups.set(id, [...(groups.get(id) ?? []), r]);
  });
  if (undated.length) groups.set('undated', undated);
  if (groups.size === 1) labels[order.find((id) => groups.has(id))!] = 'Events';

  return order
    .filter((id) => groups.has(id))
    .map((id) => {
      const group = groups.get(id)!;
      const dates = group
        .map((r) => String(r.properties.date ?? ''))
        .filter((d) => parseDay(d) !== null)
        .sort();
      const amounts = group
        .map((r) => r.properties.amount)
        .filter((a): a is number => typeof a === 'number' && Number.isFinite(a));
      return {
        id,
        label: labels[id]!,
        from: dates[0] ?? '',
        to: dates[dates.length - 1] ?? '',
        rows: group,
        disputed: group.filter((r) => statusOf(r, parent) === 'Disputed').length,
        toCheck: group.filter((r) => statusOf(r, parent) === 'To check').length,
        maxAmount: amounts.length ? Math.max(...amounts) : null,
      };
    });
}

export interface ChronoSummary {
  total: number;
  disputed: number;
  toCheck: number;
  agreed: number;
  maxAmount: number | null;
  span: string;
}

export function chronologySummary(
  rows: PageMeta[],
  parent: PageMeta | undefined,
): ChronoSummary {
  const amounts = rows
    .map((r) => r.properties.amount)
    .filter((a): a is number => typeof a === 'number' && Number.isFinite(a));
  const dates = rows
    .map((r) => String(r.properties.date ?? ''))
    .filter((d) => parseDay(d) !== null)
    .sort();
  return {
    total: rows.length,
    disputed: rows.filter((r) => statusOf(r, parent) === 'Disputed').length,
    toCheck: rows.filter((r) => statusOf(r, parent) === 'To check').length,
    agreed: rows.filter((r) => statusOf(r, parent) === 'Agreed').length,
    maxAmount: amounts.length ? Math.max(...amounts) : null,
    span:
      dates.length > 1
        ? `${fmtDate(dates[0]!)} – ${fmtDate(dates[dates.length - 1]!)}`
        : dates.length === 1
          ? fmtDate(dates[0]!)
          : '',
  };
}

export const fmtAmount = (amount: number): string =>
  `£${amount.toLocaleString('en-GB')}`;

// ----------------------------------------------------------------- Timetable

export interface GanttBar {
  row: PageMeta;
  title: string;
  due: string;
  /** preparation window: from the previous deadline (or today) to due */
  start: string;
  left: number;
  width: number;
  milestone: boolean;
  done: boolean;
  overdueDays: number;
  daysLeft: number;
}

export interface GanttModel {
  bars: GanttBar[];
  ticks: { label: string; left: number }[];
  todayLeft: number | null;
  from: string;
  to: string;
}

export function ganttModel(rows: PageMeta[], today: Date): GanttModel {
  const dated = rows
    .filter((r) => parseDay(String(r.properties.due ?? '')) !== null)
    .sort((a, b) => String(a.properties.due).localeCompare(String(b.properties.due)));
  if (!dated.length) return { bars: [], ticks: [], todayLeft: null, from: '', to: '' };
  const todayT = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const dues = dated.map((r) => parseDay(String(r.properties.due))!);
  // domain: a fortnight of air at both ends, always containing today so
  // the today line and the overdue stretch are visible
  const from = Math.min(todayT, dues[0]!) - 14 * DAY;
  const to = Math.max(todayT, dues[dues.length - 1]!) + 14 * DAY;
  const pct = (t: number) => ((t - from) / (to - from)) * 100;

  const bars = dated.map((row, i) => {
    const due = dues[i]!;
    // previous *distinct* deadline: two items due the same day share a
    // preparation window instead of the second collapsing to a sliver
    const prevDistinct = [...dues.slice(0, i)].reverse().find((d) => d < due);
    const prev = prevDistinct ?? todayT;
    const done = row.properties.status === 'done';
    const overdueDays = !done && due < todayT ? Math.round((todayT - due) / DAY) : 0;
    const start = Math.min(prev, due);
    // an overdue open item's bar stretches to today: the work is still
    // outstanding, and the chart should say so in red
    const end = overdueDays > 0 ? todayT : due;
    return {
      row,
      title: stripDatePrefix(displayTitle(row)),
      due: String(row.properties.due),
      start: isoOf(start),
      left: pct(start),
      width: Math.max(pct(end) - pct(start), 0.8),
      milestone: row.properties.milestone === true,
      done,
      overdueDays,
      daysLeft: daysUntil(String(row.properties.due), today),
    };
  });

  const ticks: { label: string; left: number }[] = [];
  const cursor = new Date(from);
  cursor.setDate(1);
  if (cursor.getTime() < from) cursor.setMonth(cursor.getMonth() + 1);
  while (cursor.getTime() <= to) {
    ticks.push({
      label: cursor.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }),
      left: pct(cursor.getTime()),
    });
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return {
    bars,
    ticks,
    todayLeft: todayT >= from && todayT <= to ? pct(todayT) : null,
    from: isoOf(from),
    to: isoOf(to),
  };
}

// ------------------------------------------------------------- case work clock

export const WORKTIME_KEY = 'whoop-case-worktime-v1';
/** seconds without pointer/key/scroll activity before the clock pauses */
export const IDLE_LIMIT_SECONDS = 300;

export interface WorkTime {
  totalSeconds: number;
  sessions: number;
}

export function parseWorkTime(raw: string | null): WorkTime {
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<WorkTime>) : null;
    const total = Number(parsed?.totalSeconds);
    const sessions = Number(parsed?.sessions);
    return {
      totalSeconds: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
      sessions: Number.isFinite(sessions) && sessions > 0 ? Math.floor(sessions) : 0,
    };
  } catch {
    return { totalSeconds: 0, sessions: 0 };
  }
}

/** one tick counts only while the case is actually in front of the
 * arbitrator: tab visible, window focused, not idle */
export function countsAsWork(input: {
  visible: boolean;
  focused: boolean;
  idleSeconds: number;
}): boolean {
  if (!input.visible || input.idleSeconds >= IDLE_LIMIT_SECONDS) return false;
  // focused, or operated within the last minute (split-screen reading
  // and embedded frames report unfocused while plainly in use)
  return input.focused || input.idleSeconds < 60;
}

export function fmtWorkTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}
