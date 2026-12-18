import { displayTitle } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import {
  daysUntil,
  fmtDate,
  pageByTitle,
  propLabel,
  rowsOfTitle,
  sourceLinks,
  stripDatePrefix,
} from './data';
import { effectiveLevel } from './ai';
import type { DataLevel } from './ai';

/**
 * Right-rail three questions (M0/M1 首屏形态): the assistant beside the
 * case file opens with the three things most worth the arbitrator's own
 * judgement today.
 *
 * These are computed from the vault on every render by explicit rules —
 * overdue timetable items, disputed chronology events, events still to
 * check, then the nearest upcoming milestone — never canned, and never
 * padded: when the data supports fewer than three questions, fewer are
 * returned. Every question carries `origin: 'rule'` so the rail can label
 * it as rule-derived; when a real model generates questions later (M0:
 * 规则现算打底，真模型接通后生成，标注来源) those must arrive labelled
 * 'model' instead, never silently mixed in.
 */

export type QuestionKind = 'overdue' | 'disputed' | 'to-check' | 'upcoming-milestone';

/** kind priority, highest first (M0 order: 逾期/争议/未核/临近里程碑) */
export const QUESTION_KIND_PRIORITY: readonly QuestionKind[] = [
  'overdue',
  'disputed',
  'to-check',
  'upcoming-milestone',
];

export const QUESTION_KIND_LABEL: Record<QuestionKind, string> = {
  overdue: 'Overdue',
  disputed: 'Disputed',
  'to-check': 'To check',
  'upcoming-milestone': 'Upcoming milestone',
};

/** provenance label for the rail; this module only ever emits 'rule' */
export const RULE_ORIGIN_LABEL = 'Rule-derived · from case data';

export interface QuestionSource {
  /** resolvable document id, or null when the citation is text-only */
  docId: string | null;
  title: string;
  /** where clicking lands: the document, or the board holding the entry */
  screen: 'doc' | 'chronology' | 'timetable';
}

export interface ThreeQuestion {
  /** stable across renders for the same row, e.g. `disputed:<rowId>` */
  id: string;
  kind: QuestionKind;
  origin: 'rule';
  question: string;
  /** factual basis only: dates, status, party/owner as recorded */
  detail: string;
  /** at least one citation; evidence docs where the row records them */
  sources: QuestionSource[];
  /** board the question belongs to */
  screen: 'chronology' | 'timetable';
  rowId: string;
  /** ISO due/event date as recorded, or null when absent/invalid */
  date: string | null;
  /** signed days from today for timetable questions, else null */
  daysUntil: number | null;
  /** highest classification of the row and its cited sources, so a future
   *  consumer sending this question anywhere gates on it like any egress */
  level: DataLevel;
}

const LEVEL_RANK: Record<DataLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
const highestOf = (levels: DataLevel[]): DataLevel =>
  levels.reduce<DataLevel>((best, l) => (LEVEL_RANK[l] > LEVEL_RANK[best] ? l : best), 'L0');

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  return Number.isNaN(new Date(`${value}T00:00:00`).getTime()) ? null : value;
}

const rowTitle = (row: PageMeta): string => stripDatePrefix(displayTitle(row));
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** status as a normalised label, tolerant of option-id or display-name storage */
function statusOf(row: PageMeta, parent: PageMeta | undefined): string {
  return propLabel(row, parent, 'status').trim().toLowerCase().replace(/_/g, '-');
}

const isDone = (row: PageMeta, parent: PageMeta | undefined): boolean =>
  statusOf(row, parent) === 'done' || row.properties.status === 'done';

/**
 * Citations for a chronology row: its recorded [[source]] documents,
 * resolved to ids where the vault has them. An unresolvable link stays a
 * text citation with docId null — never an invented id. A row with no
 * recorded source cites the chronology entry itself, and the detail line
 * says the source is missing rather than hiding it.
 */
function chronologySources(state: WorkspaceState, row: PageMeta): QuestionSource[] {
  const links = sourceLinks(row);
  if (links.length === 0) {
    return [{ docId: null, title: rowTitle(row), screen: 'chronology' }];
  }
  return links.map((title) => {
    const doc = pageByTitle(state, title);
    return doc
      ? { docId: doc.id, title: displayTitle(doc), screen: 'doc' as const }
      : { docId: null, title, screen: 'chronology' as const };
  });
}

function timetableQuestions(
  state: WorkspaceState,
  today: Date,
): Record<'overdue' | 'upcoming-milestone', ThreeQuestion[]> {
  const parent = pageByTitle(state, 'Timetable');
  const rows = rowsOfTitle(state, 'Timetable')
    .map((row) => ({ row, due: isoDate(row.properties.due) }))
    .filter((r): r is { row: PageMeta; due: string } => r.due !== null && !isDone(r.row, parent))
    .map((r) => ({ ...r, days: daysUntil(r.due, today) }))
    .sort((a, b) => a.due.localeCompare(b.due) || rowTitle(a.row).localeCompare(rowTitle(b.row)));

  const build = (r: (typeof rows)[number], kind: 'overdue' | 'upcoming-milestone'): ThreeQuestion => {
    const title = rowTitle(r.row);
    const owner = propLabel(r.row, parent, 'owner').trim();
    const status = propLabel(r.row, parent, 'status').trim();
    const facts = [
      `Due ${fmtDate(r.due)}`,
      kind === 'overdue'
        ? `${plural(-r.days, 'day')} overdue`
        : r.days === 0
          ? 'due today'
          : `in ${plural(r.days, 'day')}`,
      owner ? `owner: ${owner}` : null,
      status ? `status: ${status}` : null,
    ].filter((f): f is string => f !== null);
    return {
      id: `${kind}:${r.row.id}`,
      kind,
      origin: 'rule',
      question:
        kind === 'overdue'
          ? `What is the position on “${title}”, now ${plural(-r.days, 'day')} overdue?`
          : r.days === 0
            ? `Are the parties ready for “${title}”, due today?`
            : `Are the parties ready for “${title}” in ${plural(r.days, 'day')}?`,
      detail: facts.join(' · '),
      // timetable rows record no source document; the entry itself is the citation
      sources: [{ docId: null, title, screen: 'timetable' }],
      screen: 'timetable',
      level: effectiveLevel(r.row, state),
      rowId: r.row.id,
      date: r.due,
      daysUntil: r.days,
    };
  };

  return {
    // most overdue first (earliest due date)
    overdue: rows.filter((r) => r.days < 0).map((r) => build(r, 'overdue')),
    // nearest milestone first; exact distance is stated, so no window is
    // hidden — a far milestone only surfaces when nothing nearer exists
    'upcoming-milestone': rows
      .filter((r) => r.days >= 0 && r.row.properties.milestone === true)
      .map((r) => build(r, 'upcoming-milestone')),
  };
}

function chronologyQuestions(
  state: WorkspaceState,
): Record<'disputed' | 'to-check', ThreeQuestion[]> {
  const parent = pageByTitle(state, 'Chronology');
  // rowsOfTitle already sorts by event date: earliest unresolved first
  const rows = rowsOfTitle(state, 'Chronology');

  const build = (row: PageMeta, kind: 'disputed' | 'to-check'): ThreeQuestion => {
    const title = rowTitle(row);
    const date = isoDate(row.properties.date);
    const party = propLabel(row, parent, 'party').trim();
    const links = sourceLinks(row);
    const facts = [
      date ? fmtDate(date) : null,
      `chronology status: ${kind === 'disputed' ? 'Disputed' : 'To check'}`,
      party ? `party: ${party}` : null,
      links.length ? `source: ${links.join(' · ')}` : 'no source recorded',
    ].filter((f): f is string => f !== null);
    return {
      id: `${kind}:${row.id}`,
      kind,
      origin: 'rule',
      question:
        kind === 'disputed'
          ? `How should the tribunal treat “${title}”${date ? ` (${fmtDate(date)})` : ''}, which is marked disputed?`
          : `What remains to verify about “${title}”${date ? ` (${fmtDate(date)})` : ''}?`,
      detail: facts.join(' · '),
      sources: chronologySources(state, row),
      level: highestOf([
        effectiveLevel(row, state),
        ...sourceLinks(row)
          .map((title) => pageByTitle(state, title))
          .filter((doc): doc is PageMeta => doc !== undefined)
          .map((doc) => effectiveLevel(doc, state)),
      ]),
      screen: 'chronology',
      rowId: row.id,
      date,
      daysUntil: null,
    };
  };

  // tolerate the option id ('to-check') leaking through as the stored value
  const byStatus = (wanted: string[], kind: 'disputed' | 'to-check'): ThreeQuestion[] =>
    rows.filter((r) => wanted.includes(statusOf(r, parent))).map((r) => build(r, kind));

  return {
    disputed: byStatus(['disputed'], 'disputed'),
    'to-check': byStatus(['to check', 'to-check'], 'to-check'),
  };
}

/**
 * Up to `limit` (default three) questions for the right rail.
 *
 * Selection is round-robin across kinds in QUESTION_KIND_PRIORITY order:
 * the best overdue, then the best disputed, then the best to-check, then
 * the nearest milestone, then second items in the same order. Priority
 * therefore decides which kind leads and which kinds make the three,
 * while one-per-kind first stops three near-identical overdue items from
 * crowding out a disputed fact and tomorrow's milestone. Within a kind:
 * most overdue / earliest unresolved event / nearest milestone first.
 *
 * Honesty rules: done items, invalid dates and agreed events never
 * generate a question; if the vault supports only one or two, that is
 * what is returned — the rail should show fewer cards, not filler.
 */
export function deriveThreeQuestions(
  state: WorkspaceState,
  today: Date,
  limit = 3,
): ThreeQuestion[] {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0) return [];
  const timetable = timetableQuestions(state, today);
  const chronology = chronologyQuestions(state);
  const queues: Record<QuestionKind, ThreeQuestion[]> = {
    overdue: timetable.overdue,
    disputed: chronology.disputed,
    'to-check': chronology['to-check'],
    'upcoming-milestone': timetable['upcoming-milestone'],
  };

  const out: ThreeQuestion[] = [];
  const seen = new Set<string>();
  let progressed = true;
  while (out.length < cap && progressed) {
    progressed = false;
    for (const kind of QUESTION_KIND_PRIORITY) {
      if (out.length >= cap) break;
      const next = queues[kind].shift();
      if (!next) continue;
      progressed = true;
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      out.push(next);
    }
  }
  return out;
}
