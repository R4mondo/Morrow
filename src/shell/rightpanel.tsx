// Whoop Whoop right rail: resident AI + tab system (M1, polished in
// WW-POLISH-01 Lane D under briefs/59 — D owns this UI only).
//
// M0 locks: no AI Insight nav screen; the assistant lives in the right
// rail. Default tab is AI: today's three questions first (rule-derived
// from vault data, source labelled on the card), then chat. "+" opens extra
// AI threads, Notes, Compare, Disclosure and Browser tabs; tabs close /
// switch / rename (double-click). Selected text arrives as `pendingQuote`
// (Select & Ask) and is passed to onAsk separately as ctx.quote — askAi
// classifies it by source page before folding it into the question (Lane A;
// never fold an unclassified quote into the question text here).
// Icon-first, little text; Obsidian tab bar + Word paper.
//
// Lane D boundaries (briefs/59 §1.7/§1.8), Lane A storage rules on top:
//   - Skills: only registered local-rule skills execute, computed in this
//     panel from props already here. Local-model skills need Lane A's local
//     gateway, which is not wired into this panel, so they are shown
//     disabled as not connected — never simulated. No shell, no script
//     execution, no scanning personal skill directories, no external calls.
//   - Browser: real networking is cut in this batch. Cookie/storage
//     isolation is unproven (an iframe/sandbox is not evidence), so the
//     capability is `unavailable` and the tab renders a disabled state with
//     the reason. Whether browsing is ever allowed is Lane A's policy call
//     (`browserPolicy` prop); this file never loads a remote page.
//   - Storage: no body text in localStorage/sessionStorage — no threads,
//     drafts, notes, compare texts, quotes, skill input/output, browsing
//     addresses or card text. Only tab structure (id/kind), the active tab
//     and the suggestion order (stable ids) persist, under `ww.polish.v1.*`.
//     Everything else is memory-only; notes/compare bodies re-read from the
//     vault props after a reload. The legacy `whoop-rightpanel-v1` plaintext
//     key is removed on mount (Lane A cleanup), never read back.
//   - Styling lives in polish-rail.css (independent file, .rp-* scoped).
//
// Thread ownership: the main AI tab (RP_MAIN_AI_TAB_ID) displays the
// `chat` prop — Shell owns it. Extra AI tabs own their thread inside this
// component (memory only); for those, onAsk must resolve with the AI
// message to append. Closing the main tab is allowed; "+" → AI chat
// recreates it and the shared thread reappears.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import {
  ArrowUp,
  Blocks,
  Calculator,
  Cloud,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  EyeOff,
  FileSearch,
  FileText,
  Globe,
  GripVertical,
  HardDrive,
  Lightbulb,
  ListChecks,
  Monitor,
  Lock,
  Pencil,
  Plus,
  Quote,
  RotateCw,
  Scale,
  ScanText,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StickyNote,
  Unplug,
  X,
} from 'lucide-react';
import type { AiConfig, AiMode, AskResult, Passage, Reminder } from './ai';
import { modeNoteLabel, providerLocalityLabel, readAiConfig } from './ai';
import { citedSourceNumbers, parseAnswer } from './answerText';
import type { AnswerInline } from './answerText';
import { isSubmitEnter } from './ime';
import './polish-rail.css';
import type { DisclosureEntry } from './disclosure';

// ------------------------------------------------------- citation jump
// 2026-12-20 (kimi26): a source chip opens the document AND scrolls to
// the cited passage, highlighted briefly. Matching is by passage text
// first (normalised prefix), then by heading anchor; field/title
// citations land on the heading or simply open the document. No Shell
// layout change: the editor DOM is searched after open, with retries
// while the document renders.
const normPassageText = (t: string): string =>
  t.toLowerCase().replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function findPassageElement(
  root: ParentNode,
  passage: Pick<Passage, 'text' | 'anchor'> & { title?: string },
): HTMLElement | null {
  // editor only: falling back to the whole document matched the right
  // rail's own answer text before the document mounted (sweep-caught).
  // No editor yet -> null, jumpToPassage retries while it renders.
  const pool = [...root.querySelectorAll<HTMLElement>(
    '.ProseMirror p, .ProseMirror li, .ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror td, .ProseMirror blockquote',
  )];
  const needle = normPassageText(passage.text).slice(0, 80);
  if (needle.length >= 12) {
    // longest shared prefix wins, so a near-duplicate paragraph later in
    // the document does not steal the jump from the cited one
    let best: HTMLElement | null = null;
    let bestLen = 0;
    for (const el of pool) {
      const hay = normPassageText(el.textContent ?? '');
      let n = 0;
      while (n < needle.length && n < hay.length && needle[n] === hay[n]) n++;
      const contained = hay.includes(needle.slice(0, 48)) ? 48 : 0;
      // table cells render as separate blocks: a cell fully inside the
      // cited passage text is that passage (¶5 invoice row)
      const reverse = hay.length >= 24 && needle.includes(hay) ? hay.length : 0;
      const score = Math.max(n, contained, reverse);
      if (score > bestLen) { bestLen = score; best = el; }
    }
    if (best && bestLen >= 24) return best;
  }
  // field citations (amount: 500000) have no paragraph to land on: find
  // the value in the body (comma variants folded), else the title heading
  const fieldValue = /^[^:]{1,30}:\s*(.+)$/.exec(passage.text.trim())?.[1];
  if (passage.anchor === 'properties' && fieldValue) {
    const digits = fieldValue.replace(/[^\d]/g, '');
    const valueNorm = normPassageText(fieldValue);
    const hit = pool.find((el) => {
      const hay = normPassageText(el.textContent ?? '');
      return (valueNorm.length >= 3 && hay.includes(valueNorm)) ||
        (digits.length >= 4 && hay.replace(/ /g, '').includes(digits));
    });
    if (hit) return hit;
  }
  const anchor = normPassageText(passage.anchor);
  if (anchor && anchor !== 'properties' && anchor !== 'title') {
    const heading = pool.find(
      (el) => /^H[1-6]$/.test(el.tagName) && normPassageText(el.textContent ?? '') === anchor,
    );
    if (heading) return heading;
  }
  if (passage.title) {
    const titleNorm = normPassageText(passage.title).replace(/^\d{4} \d{2} \d{2} /, '');
    const heading = pool.find((el) => {
      if (!/^H[1-6]$/.test(el.tagName)) return false;
      const hay = normPassageText(el.textContent ?? '');
      return hay === titleNorm || titleNorm.includes(hay) || hay.includes(titleNorm);
    });
    if (heading) return heading;
  }
  return null;
}

let activeJumpCleanup: (() => void) | null = null;

export function jumpToPassage(passage: Pick<Passage, 'text' | 'anchor' | 'title'>): void {
  if (typeof document === 'undefined') return;
  activeJumpCleanup?.();
  activeJumpCleanup = null;
  document.querySelectorAll('[data-citation-jump="true"]').forEach((n) => n.remove());

  let cancelled = false;
  let retryTimer: number | null = null;
  let pollTimer: number | null = null;
  let fadeTimer: number | null = null;
  let overlay: HTMLDivElement | null = null;

  const cleanup = () => {
    cancelled = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    if (pollTimer !== null) window.clearInterval(pollTimer);
    if (fadeTimer !== null) window.clearTimeout(fadeTimer);
    overlay?.remove();
    overlay = null;
  };
  activeJumpCleanup = cleanup;

  const attempt = (tries: number) => {
    if (cancelled) return;
    const el = findPassageElement(document, passage);
    if (!el) {
      if (tries > 0) retryTimer = window.setTimeout(() => attempt(tries - 1), 250);
      return;
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // overlay, not inline style: ProseMirror re-renders wipe style/dataset
    // off its nodes before a frame paints (sweep-caught, three times).
    // z-index 50 stays below mobile/iPad overlay drawers (z-index 58-60) so
    // re-opening the side panel never lets a highlight bleed across it.
    overlay = document.createElement('div');
    overlay.dataset.citationJump = 'true';
    overlay.style.cssText =
      'position:fixed;z-index:50;pointer-events:none;border:2px solid rgba(255,193,7,0.95);' +
      'background:rgba(255,213,79,0.35);border-radius:4px;transition:opacity 0.4s ease;';
    document.body.appendChild(overlay);
    const place = () => {
      if (!overlay) return;
      const node = findPassageElement(document, passage);
      if (!node) {
        cleanup();
        return;
      }
      const r = node.getBoundingClientRect();
      overlay.style.left = `${r.left - 4}px`;
      overlay.style.top = `${r.top - 2}px`;
      overlay.style.width = `${r.width + 8}px`;
      overlay.style.height = `${r.height + 4}px`;
    };
    place();
    let ticks = 0;
    pollTimer = window.setInterval(() => {
      ticks += 1;
      if (ticks >= 14) {
        if (pollTimer !== null) window.clearInterval(pollTimer);
        pollTimer = null;
        if (overlay) overlay.style.opacity = '0';
        fadeTimer = window.setTimeout(cleanup, 450);
        return;
      }
      place();
    }, 300);
  };
  retryTimer = window.setTimeout(() => attempt(16), 60); // doc mount can take seconds (IndexedDB)
}

// ---------------------------------------------------------------- types

export type RpTabKind = 'ai' | 'notes' | 'compare' | 'disclosure' | 'browser';

/** briefs/59 SkillDescriptor execution kinds */
export type RpSkillExecution = 'local-rule' | 'local-model' | 'unavailable';

export interface RpSkill {
  id: string;
  label: string;
  hint: string;
  execution: RpSkillExecution;
}

/** briefs/59 browser contract — Lane A decides, Lane D only renders it */
export type RpBrowserCapability = 'isolated' | 'unavailable';
export interface RpBrowserDecision {
  allowed: boolean;
  reason?: 'L3' | 'UNKNOWN_LEVEL' | 'NO_ISOLATION' | 'DISABLED';
}
export interface RpBrowserPolicy {
  capability: RpBrowserCapability;
  decision: RpBrowserDecision;
  contextEpoch?: number;
}

/** until Lane A proves isolation and a host adapter exists: unavailable */
export const RP_BROWSER_UNAVAILABLE: RpBrowserPolicy = {
  capability: 'unavailable',
  decision: { allowed: false, reason: 'NO_ISOLATION' },
};

/** one skill invocation, rendered as a card inside the thread */
export interface RpSkillRun {
  id: string;
  skillId: string;
  label: string;
  execution: 'local-rule';
  status: 'running' | 'done' | 'error';
  /** honest provenance line, e.g. where it ran and what left the machine */
  detail: string;
  /** local skills: the computed result lines */
  lines?: string[];
  /** thread position: rendered after this many messages */
  after: number;
  ts: string;
}

export interface RpSuggestion {
  id: string;
  label: string;
  hint: string;
  question: string;
}

/** structurally identical to Shell's ChatMessage */
export interface RpChatMessage {
  role: 'user' | 'ai';
  text: string;
  result?: AskResult;
}

/** a passage selected in the main workspace, carried into Ask AI */
export interface RpQuote {
  text: string;
  sourceTitle?: string;
  pageId?: string;
  anchor?: string;
}

export interface RpCompareDoc {
  id: string;
  title: string;
  text: string;
}

export interface RpAskContext {
  tabId: string;
  /** true for the main AI tab whose thread is the `chat` prop */
  isMainThread: boolean;
  quote?: RpQuote;
}

export interface RpTab {
  id: string;
  kind: RpTabKind;
  title: string;
  /** extra AI tabs only; the main tab renders the `chat` prop instead */
  thread?: RpChatMessage[];
  /** unsent composer text, kept per tab across switches */
  draft?: string;
  noteText?: string;
  noteSavedText?: string;
  compareAId?: string;
  compareBId?: string;
  compareAText?: string;
  compareBText?: string;
  /** AI tabs: skill invocation cards, in run order */
  skillRuns?: RpSkillRun[];
}

export interface RpTabsState {
  tabs: RpTab[];
  activeId: string;
  /** dismissed Today cards — memory only: labels are card body text and
      must never be persisted (briefs/59 §1.8) */
  dismissedReminders: string[];
  /** user order for Today cards, by label — memory only, same reason;
      persisting it needs stable card ids from upstream */
  reminderOrder: string[];
  /** user order for empty-state suggestion cards, by suggestion id */
  suggestionOrder: string[];
}

export const RP_MAIN_AI_TAB_ID = 'ai-main';
export const RP_STORAGE_KEY = 'ww.polish.v1.rail';

const MAX_TABS = 12;
const MAX_THREAD = 50;
const MAX_SKILL_RUNS = 20;
const TAB_KINDS: RpTabKind[] = ['ai', 'notes', 'compare', 'disclosure', 'browser'];
const KIND_LABEL: Record<RpTabKind, string> = {
  ai: 'AI',
  notes: 'Notes',
  compare: 'Compare',
  disclosure: 'Disclosure',
  browser: 'Browser',
};

// ------------------------------------------------------- pure tab logic

export function defaultTabsState(notesSeed = ''): RpTabsState {
  return {
    tabs: [
      { id: RP_MAIN_AI_TAB_ID, kind: 'ai', title: KIND_LABEL.ai },
      { id: 'notes-1', kind: 'notes', title: 'Notes', noteText: notesSeed, noteSavedText: notesSeed },
    ],
    activeId: RP_MAIN_AI_TAB_ID,
    dismissedReminders: [],
    reminderOrder: [],
    suggestionOrder: [],
  };
}

function nextTabId(state: RpTabsState, kind: RpTabKind): string {
  let max = 0;
  for (const tab of state.tabs) {
    const m = new RegExp(`^${kind}-(\\d+)$`).exec(tab.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${kind}-${max + 1}`;
}

function titleForKind(state: RpTabsState, kind: RpTabKind): string {
  const base = KIND_LABEL[kind];
  const taken = new Set(state.tabs.map((t) => t.title));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/**
 * Open a new tab of `kind` and activate it. Asking for an AI tab when the
 * main AI tab was closed recreates that tab (shared `chat` thread)
 * instead of a fresh extra thread. At MAX_TABS the state is returned
 * unchanged — the "+" menu disables itself there too.
 */
export function addTab(state: RpTabsState, kind: RpTabKind, seed: Partial<RpTab> = {}): RpTabsState {
  if (state.tabs.length >= MAX_TABS) return state;
  if (kind === 'ai' && !state.tabs.some((t) => t.id === RP_MAIN_AI_TAB_ID)) {
    const tab: RpTab = { id: RP_MAIN_AI_TAB_ID, kind: 'ai', title: KIND_LABEL.ai, ...seed };
    return { ...state, tabs: [...state.tabs, tab], activeId: tab.id };
  }
  const tab: RpTab = {
    id: nextTabId(state, kind),
    kind,
    title: titleForKind(state, kind),
    ...(kind === 'ai' ? { thread: [], skillRuns: [] } : {}),
    ...(kind === 'notes' ? { noteText: '', noteSavedText: '' } : {}),
    ...(kind === 'compare' ? { compareAText: '', compareBText: '' } : {}),
    ...(kind === 'browser' ? { draft: '' } : {}),
    ...seed,
  };
  return { ...state, tabs: [...state.tabs, tab], activeId: tab.id };
}

/** Close a tab; the rail never ends up empty, focus moves to a neighbour. */
export function closeTab(state: RpTabsState, id: string): RpTabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (tabs.length === 0) return defaultTabsState();
  const activeId =
    state.activeId === id ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? tabs[0]!.id) : state.activeId;
  return { ...state, tabs, activeId };
}

export function activateTab(state: RpTabsState, id: string): RpTabsState {
  return state.tabs.some((t) => t.id === id) ? { ...state, activeId: id } : state;
}

export function renameTab(state: RpTabsState, id: string, title: string): RpTabsState {
  const clean = title.trim().slice(0, 40);
  if (!clean) return state;
  return { ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, title: clean } : t)) };
}

export function updateTab(state: RpTabsState, id: string, patch: Partial<RpTab>): RpTabsState {
  return { ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}

export function withThreadMessage(state: RpTabsState, id: string, message: RpChatMessage): RpTabsState {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === id ? { ...t, thread: [...(t.thread ?? []), message].slice(-MAX_THREAD) } : t,
    ),
  };
}

export function dismissReminder(state: RpTabsState, label: string): RpTabsState {
  return state.dismissedReminders.includes(label)
    ? state
    : { ...state, dismissedReminders: [...state.dismissedReminders, label].slice(-30) };
}

/** move one entry of a list; out-of-range moves return the list unchanged */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** stable-sort items by a saved key order; unknown keys keep their place last */
export function applyOrder<T>(items: T[], order: string[], key: (item: T) => string): T[] {
  if (!order.length) return items;
  const rank = new Map(order.map((k, i) => [k, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(key(item)) }))
    .sort((a, b) => (a.r ?? Number.MAX_SAFE_INTEGER) - (b.r ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .map((x) => x.item);
}

/**
 * today's questions: at most three, dismissed ones gone, user order first.
 * Reordering the visible cards only rewrites their relative order; a card
 * revealed later (after a dismissal) joins after the ones already ranked.
 */
export function topReminders(
  reminders: Reminder[],
  dismissed: string[],
  limit = 3,
  order: string[] = [],
): Reminder[] {
  const gone = new Set(dismissed);
  return applyOrder(
    reminders.filter((r) => !gone.has(r.label)),
    order,
    (r) => r.label,
  ).slice(0, limit);
}

export function setReminderOrder(state: RpTabsState, visibleLabels: string[]): RpTabsState {
  const rest = state.reminderOrder.filter((l) => !visibleLabels.includes(l));
  return { ...state, reminderOrder: [...visibleLabels, ...rest].slice(0, 50) };
}

export function setSuggestionOrder(state: RpTabsState, ids: string[]): RpTabsState {
  return { ...state, suggestionOrder: [...new Set(ids)].slice(0, 20) };
}

/** append/replace a skill-run card on a tab, capped */
export function withSkillRun(state: RpTabsState, tabId: string, run: RpSkillRun): RpTabsState {
  return {
    ...state,
    tabs: state.tabs.map((t) => {
      if (t.id !== tabId) return t;
      const runs = [...(t.skillRuns ?? []).filter((r) => r.id !== run.id), run].slice(-MAX_SKILL_RUNS);
      return { ...t, skillRuns: runs };
    }),
  };
}

export function withoutSkillRun(state: RpTabsState, tabId: string, runId: string): RpTabsState {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === tabId ? { ...t, skillRuns: (t.skillRuns ?? []).filter((r) => r.id !== runId) } : t,
    ),
  };
}

/** fold a selected passage into the question sent to the AI layer */
export function composeAskQuestion(question: string, quote?: RpQuote): string {
  const q = question.trim();
  if (!quote?.text.trim()) return q;
  const where = quote.sourceTitle
    ? ` from "${quote.sourceTitle}"${quote.anchor ? ` (${quote.anchor})` : ''}`
    : '';
  const passage = quote.text.trim().replace(/\s+/g, ' ').slice(0, 600);
  return q
    ? `About this passage${where}: "${passage}"\n\n${q}`
    : `Explain this passage${where} and flag anything that needs checking: "${passage}"`;
}

// ----------------------------------------------------------------- skills
//
// Registered local capabilities only (briefs/59 §1.7). Local-rule skills
// really compute here from data the panel already holds. Local-model skills
// would need Lane A's local gateway, which is not wired into this panel, so
// they are listed disabled as not connected — never simulated, and never
// routed around the gateway through the chat path. No shell, no arbitrary
// scripts, no scanning personal skill directories, no external services.

export const RP_SKILLS: RpSkill[] = [
  {
    id: 'disclosure-audit',
    label: 'Disclosure audit',
    hint: 'Counts and chain status of the AI-use log',
    execution: 'local-rule',
  },
  {
    id: 'vault-stats',
    label: 'Document stats',
    hint: 'Word counts across the case documents',
    execution: 'local-rule',
  },
  {
    id: 'text-analyse',
    label: 'Analyse text',
    hint: 'Dates, amounts and citations in the composer text',
    execution: 'local-rule',
  },
  {
    id: 'today-triage',
    label: 'Today triage',
    hint: "Today's cards grouped by screen",
    execution: 'local-rule',
  },
  {
    id: 'chronology-audit',
    label: 'Chronology audit',
    hint: 'Disputed, unsourced or out-of-sequence events',
    execution: 'local-model',
  },
  {
    id: 'issue-spotting',
    label: 'Issue spotting',
    hint: 'The questions the tribunal will have to decide',
    execution: 'local-model',
  },
  {
    id: 'tribunal-questions',
    label: 'Tribunal questions',
    hint: 'Draft questions for the next hearing or order',
    execution: 'local-model',
  },
  {
    id: 'source-check',
    label: 'Source check',
    hint: 'Which claims rest on which exhibit',
    execution: 'local-model',
  },
  {
    id: 'web-research',
    label: 'Web research',
    hint: 'Search authorities and commentary online',
    execution: 'unavailable',
  },
  {
    id: 'exhibit-ocr',
    label: 'Exhibit OCR',
    hint: 'Extract text from scanned exhibits',
    execution: 'unavailable',
  },
  {
    id: 'email-draft',
    label: 'Email draft',
    hint: 'Draft to counsel from the vault',
    execution: 'unavailable',
  },
];

export const RP_SUGGESTIONS: RpSuggestion[] = [
  {
    id: 'check-first',
    label: 'What should I check first?',
    hint: 'Disputed and unsourced items, in order',
    question: 'What should I check first in this case? List disputed or unsourced chronology events and anything overdue.',
  },
  {
    id: 'disputed-events',
    label: 'Summarise the disputed events',
    hint: 'Each side, with sources',
    question: 'Summarise the disputed chronology events: what happened, who says what, and the source for each.',
  },
  {
    id: 'payment-trail',
    label: 'Trace the payment instructions',
    hint: 'Accounts, amounts and who authorised',
    question: 'Trace the payment instructions in this case: which accounts and amounts, who sent and authorised them, with sources.',
  },
  {
    id: 'deadlines',
    label: 'What deadlines are coming?',
    hint: 'Timetable, next milestones first',
    question: 'What timetable deadlines are coming up in this case, and what is due first?',
  },
];

export interface RpLocalSkillContext {
  disclosureEntries: DisclosureEntry[];
  chainOk: boolean | null;
  compareDocs: RpCompareDoc[];
  reminders: Reminder[];
  /** composer draft or quoted passage, for text-analyse */
  text: string;
}

const countWords = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0);

const tally = (values: string[]): [string, number][] => {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

/**
 * Local-rule skills: deterministic computation over panel data — no model,
 * no network, nothing leaves the machine. Null for anything else.
 */
export function runLocalSkill(
  skillId: string,
  ctx: RpLocalSkillContext,
): { lines: string[] } | null {
  switch (skillId) {
    case 'disclosure-audit': {
      const entries = ctx.disclosureEntries;
      if (!entries.length) return { lines: ['No disclosure entries yet — nothing has been logged.'] };
      const byActor = tally(entries.map((e) => e.actor))
        .map(([k, n]) => `${k} ${n}`)
        .join(' · ');
      const byKind = tally(entries.map((e) => e.kind))
        .slice(0, 4)
        .map(([k, n]) => `${k} ${n}`)
        .join(' · ');
      const latest = entries[entries.length - 1]!;
      return {
        lines: [
          `${entries.length} entries · ${byActor}`,
          `By kind: ${byKind}`,
          `Hash chain: ${ctx.chainOk === null ? 'not checked yet' : ctx.chainOk ? 'verified' : 'BROKEN — investigate before relying on the log'}`,
          `Latest #${latest.seq} · ${latest.ts.slice(0, 16).replace('T', ' ')} · ${latest.summary.length > 140 ? `${latest.summary.slice(0, 139)}…` : latest.summary}`,
        ],
      };
    }
    case 'vault-stats': {
      const docs = ctx.compareDocs;
      if (!docs.length) return { lines: ['No case documents are loaded in this panel.'] };
      const sized = docs.map((d) => ({ title: d.title, words: countWords(d.text) })).sort((a, b) => b.words - a.words);
      const total = sized.reduce((sum, d) => sum + d.words, 0);
      return {
        lines: [
          `${docs.length} documents · ${total.toLocaleString('en-GB')} words · average ${Math.round(total / docs.length).toLocaleString('en-GB')}`,
          `Longest: ${sized[0]!.title} (${sized[0]!.words.toLocaleString('en-GB')} words)`,
          `Shortest: ${sized[sized.length - 1]!.title} (${sized[sized.length - 1]!.words.toLocaleString('en-GB')} words)`,
          `${sized.filter((d) => d.words === 0).length} empty document(s)`,
        ],
      };
    }
    case 'text-analyse': {
      const text = ctx.text.trim();
      if (!text) {
        return {
          lines: ['Nothing to analyse yet — type or paste text in the composer (or quote a passage), then run this again.'],
        };
      }
      const dates = text.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4}\b/gi) ?? [];
      const amounts = text.match(/[£$€]\s?[\d,]+(?:\.\d{2})?/g) ?? [];
      const citations = text.match(/\[\d+\]|¶\s?\d+/g) ?? [];
      const sentences = text.split(/[.!?]+(?:\s|$)/).filter((s) => s.trim()).length;
      return {
        lines: [
          `${countWords(text)} words · ${sentences} sentence(s) · ${text.length} characters`,
          `Dates (${dates.length}): ${dates.slice(0, 6).join(', ') || 'none found'}`,
          `Amounts (${amounts.length}): ${amounts.slice(0, 6).join(', ') || 'none found'}`,
          `Citations (${citations.length}): ${citations.slice(0, 8).join(', ') || 'none found'}`,
        ],
      };
    }
    case 'today-triage': {
      if (!ctx.reminders.length) return { lines: ['Nothing on Today — no cards need review.'] };
      const byScreen = tally(ctx.reminders.map((r) => r.screen))
        .map(([k, n]) => `${k} ${n}`)
        .join(' · ');
      return {
        lines: [
          `${ctx.reminders.length} card(s) · ${byScreen}`,
          ...ctx.reminders.map((r, i) => `${i + 1}. ${r.label} (${r.screen})`),
        ],
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- browser
//
// Real networking is cut in this batch (briefs/59 §1.7): cookie/storage
// isolation is unproven, an iframe or sandbox attribute is not evidence, so
// the capability is unavailable and this tab never loads a remote page.
// Lane A owns the allow/deny policy; Lane D only renders the decision.
// Address validation stays as UI feedback (http/https only, no embedded
// credentials, no loopback/private/intranet hosts) so a future host adapter
// inherits a checked address — but a valid address still does not load.

export type RpBrowserUrlResult =
  | { ok: true; url: string; host: string; secure: boolean }
  | { ok: false; error: string };

export function isPrivateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/\.(local|internal|intranet|lan|home|corp)$/.test(host)) return true;
  if (!host.includes('.') && !host.includes(':')) return true; // bare intranet name
  if (host.includes(':')) {
    // IPv6 literal: loopback, link-local, unique-local, unspecified
    if (host === '::1' || host === '::' || /^fe[89ab]/.test(host) || /^f[cd]/.test(host)) return true;
    // wave4: IPv4-mapped (::ffff:a.b.c.d, URL-normalised to hex) and
    // NAT64-translated (64:ff9b::/96, 64:ff9b:1::/48) forms embed an
    // IPv4 address — judge the embedded address, not the wrapper
    const embedded = /^(?:::ffff:|64:ff9b(?::1)?::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (embedded) {
      const hi = parseInt(embedded[1]!, 16);
      const lo = parseInt(embedded[2]!, 16);
      return isPrivateHost(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return false;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 240) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  }
  return false;
}

export function parseBrowserUrl(raw: string): RpBrowserUrlResult {
  const input = raw.trim();
  if (!input) return { ok: false, error: 'Enter an address first.' };
  if (/\s/.test(input)) return { ok: false, error: 'Addresses cannot contain spaces.' };
  // a scheme has no dot; "example.com:8080" and "localhost:11434" are
  // host:port, not schemes — the private-host check below judges those
  const schemeMatch = /^([a-z][a-z0-9+-]*):(\d+(?:[/?#]|$))?/i.exec(input);
  const scheme = schemeMatch && !schemeMatch[2] ? schemeMatch : null;
  let candidate = input;
  if (scheme) {
    const name = scheme[1]!.toLowerCase();
    if (name !== 'http' && name !== 'https') {
      return { ok: false, error: `Only http and https addresses are accepted here — "${name}:" is refused.` };
    }
  } else if (input.startsWith('//')) {
    candidate = `https:${input}`;
  } else {
    candidate = `https://${input}`;
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'That does not look like a valid address.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https addresses are accepted here.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Addresses with embedded credentials (user:password@) are refused.' };
  }
  if (!url.hostname) return { ok: false, error: 'That address has no hostname.' };
  if (isPrivateHost(url.hostname)) {
    return {
      ok: false,
      error: `"${url.hostname}" is a local or private-network host — this tab never opens local or private sites.`,
    };
  }
  return { ok: true, url: url.href, host: url.hostname, secure: url.protocol === 'https:' };
}

// ------------------------------------------------------------ persistence
//
// briefs/59 §1.8: no body text in browser plaintext storage. Persisted, under
// a `ww.polish.v1.*` key, is only tab structure (id/kind), the active tab and
// the suggestion order (stable card ids). Threads, drafts, notes, compare
// texts, quotes, skill input/output, browser addresses, custom tab titles,
// dismissed Today cards and Today order (labels are card body text) are
// memory-only and die with the session. Anything body-shaped found in stored
// JSON — including from older builds — is dropped on parse, never restored.

function sanitizeTab(raw: unknown): RpTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(r.id)) return null;
  if (!TAB_KINDS.includes(r.kind as RpTabKind)) return null;
  const kind = r.kind as RpTabKind;
  // titles are not persisted (a renamed title is user text); the caller
  // re-numbers duplicates from the kind label
  return { id: r.id, kind, title: KIND_LABEL[kind] };
}

const sanitizeOrder = (raw: unknown, cap: number): string[] =>
  Array.isArray(raw)
    ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9-]{0,60}$/.test(x)))].slice(0, cap)
    : [];

export function serializeTabsState(state: RpTabsState): string {
  // Persist tab structure (id/kind), active tab and suggestion order only.
  // Drafts, titles, compare ids and all body text stay in memory (D is
  // stricter than A's metadata-only rule; stricter wins).
  return JSON.stringify({
    tabs: state.tabs.slice(0, MAX_TABS).map((t) => ({ id: t.id, kind: t.kind })),
    activeId: state.activeId,
    suggestionOrder: sanitizeOrder(state.suggestionOrder, 20),
  });
}

/** parse persisted state; anything malformed falls back to null (defaults) */
export function parseTabsState(raw: string | null): RpTabsState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(parsed.tabs)) return null;
    const seen = new Set<string>();
    const tabs = parsed.tabs
      .map(sanitizeTab)
      .filter((t): t is RpTab => !!t && !seen.has(t.id) && (seen.add(t.id), true))
      .slice(0, MAX_TABS);
    if (tabs.length === 0) return null;
    // re-number duplicate kind titles (AI, AI 2, …) as addTab would
    const counts = new Map<string, number>();
    for (const tab of tabs) {
      const n = (counts.get(tab.title) ?? 0) + 1;
      counts.set(tab.title, n);
      if (n > 1) tab.title = `${tab.title} ${n}`;
      if (tab.kind === 'ai' && tab.id !== RP_MAIN_AI_TAB_ID) tab.thread = [];
      if (tab.kind === 'ai') tab.skillRuns = [];
      if (tab.kind === 'notes') {
        tab.noteText = '';
        tab.noteSavedText = '';
      }
      if (tab.kind === 'compare') {
        tab.compareAText = '';
        tab.compareBText = '';
      }
    }
    const activeId =
      typeof parsed.activeId === 'string' && tabs.some((t) => t.id === parsed.activeId)
        ? parsed.activeId
        : tabs[0]!.id;
    return {
      tabs,
      activeId,
      // memory-only by policy, whatever an older build stored
      dismissedReminders: [],
      reminderOrder: [],
      suggestionOrder: sanitizeOrder(parsed.suggestionOrder, 20),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- compare

export interface RpDiffRow {
  type: 'same' | 'del' | 'add' | 'change';
  a?: string;
  b?: string;
}

const MAX_DIFF_LINES = 600;

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(0, MAX_DIFF_LINES);
}

/**
 * Line-level LCS diff for the Compare tab. Adjacent delete/add runs are
 * zipped into 'change' rows so the two columns stay aligned side by side.
 */
export function diffLines(aText: string, bText: string): RpDiffRow[] {
  const a = splitLines(aText);
  const b = splitLines(bText);
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS length of a[i..] and b[j..]
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const raw: RpDiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ type: 'same', a: a[i], b: b[j] });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      raw.push({ type: 'del', a: a[i] });
      i++;
    } else {
      raw.push({ type: 'add', b: b[j] });
      j++;
    }
  }
  while (i < n) raw.push({ type: 'del', a: a[i++] });
  while (j < m) raw.push({ type: 'add', b: b[j++] });

  const rows: RpDiffRow[] = [];
  for (let k = 0; k < raw.length; k++) {
    if (raw[k]!.type === 'del') {
      const dels: string[] = [];
      const adds: string[] = [];
      while (k < raw.length && raw[k]!.type === 'del') dels.push(raw[k++]!.a!);
      while (k < raw.length && raw[k]!.type === 'add') adds.push(raw[k++]!.b!);
      k--;
      const pairs = Math.min(dels.length, adds.length);
      for (let p = 0; p < pairs; p++) rows.push({ type: 'change', a: dels[p], b: adds[p] });
      for (let p = pairs; p < dels.length; p++) rows.push({ type: 'del', a: dels[p] });
      for (let p = pairs; p < adds.length; p++) rows.push({ type: 'add', b: adds[p] });
    } else {
      rows.push(raw[k]!);
    }
  }
  return rows;
}

// ------------------------------------------------------------------- props

export interface RightPanelTabsProps {
  /** main AI thread, owned by the shell */
  chat: RpChatMessage[];
  busy?: boolean;
  aiMode: AiMode;
  /** endpoint config for the locality note; defaults to readAiConfig()
   *  (env), the same config askAi falls back to — the note must describe
   *  the endpoint that will actually be called, not the mode name */
  aiConfig?: AiConfig;
  /**
   * Ask from any AI tab. For the main thread (ctx.isMainThread) append to
   * `chat` as today and return void; for extra tabs resolve with the AI
   * message to append to that tab's own thread.
   */
  onAsk: (question: string, ctx: RpAskContext) => Promise<RpChatMessage | void> | RpChatMessage | void;
  /** today's questions, already rule-derived (ai.deriveReminders) */
  reminders?: Reminder[];
  /** honest source label on the Today cards; rules until the model lands */
  remindersSource?: 'rules' | 'model';
  onReminder?: (screen: Reminder['screen']) => void;
  disclosureEntries?: DisclosureEntry[];
  chainOk?: boolean | null;
  onOpenDisclosure?: () => void;
  /** copy egress is disclosure-recorded by the host (patrol 1012);
   *  absent a host handler the copy does not happen (fail-closed) */
  onCopyText?: (text: string, label: string) => Promise<boolean>;
  /** seeds the first Notes tab (e.g. Tribunal Notes text from the vault) */
  notesText?: string;
  onSaveNote?: (text: string, tab: RpTab) => void;
  compareDocs?: RpCompareDoc[];
  onOpenDoc?: (pageId: string) => void;
  /** Select & Ask: set to a passage to open the rail on an AI tab with it */
  pendingQuote?: RpQuote | null;
  onQuoteConsumed?: () => void;
  onClose?: () => void;
  /** Lane A's browser policy; defaults to unavailable (no isolation proof) */
  browserPolicy?: RpBrowserPolicy;
  storageKey?: string;
  className?: string;
}


// ---------------------------------------------------------------- component

const KIND_ICON: Record<RpTabKind, typeof Sparkles> = {
  ai: Sparkles,
  notes: StickyNote,
  compare: Columns2,
  disclosure: ScrollText,
  browser: Globe,
};

const MENU: { kind: RpTabKind; label: string; hint: string }[] = [
  { kind: 'ai', label: 'AI chat', hint: 'Separate thread' },
  { kind: 'notes', label: 'Notes', hint: 'Private note' },
  { kind: 'compare', label: 'Compare', hint: 'Two texts side by side' },
  { kind: 'disclosure', label: 'Disclosure', hint: 'AI use log' },
  { kind: 'browser', label: 'Browser', hint: 'Unavailable — isolation unproven' },
];

const SKILL_ICON: Record<string, typeof Sparkles> = {
  'chronology-audit': ListChecks,
  'issue-spotting': Scale,
  'tribunal-questions': Lightbulb,
  'source-check': FileSearch,
  'disclosure-audit': ShieldCheck,
  'vault-stats': Calculator,
  'text-analyse': ScanText,
  'today-triage': ListChecks,
  'web-research': Globe,
  'exhibit-ocr': ScanText,
  'email-draft': Unplug,
};

export function RightPanelTabs(props: RightPanelTabsProps) {
  const {
    chat,
    busy = false,
    aiMode,
    onAsk,
    reminders = [],
    remindersSource = 'rules',
    onReminder,
    disclosureEntries = [],
    chainOk = null,
    onOpenDisclosure,
    notesText = '',
    onSaveNote,
    compareDocs = [],
    onOpenDoc,
    pendingQuote,
    onQuoteConsumed,
    onClose,
    browserPolicy = RP_BROWSER_UNAVAILABLE,
    storageKey = RP_STORAGE_KEY,
    className,
  } = props;

  const [state, setState] = useState<RpTabsState>(() => {
    let restored: RpTabsState | null;
    try {
      // Lane A: drop the legacy plaintext store outright; never read it
      if (storageKey !== 'whoop-rightpanel-v1') localStorage.removeItem('whoop-rightpanel-v1');
      restored = parseTabsState(localStorage.getItem(storageKey));
    } catch {
      restored = null;
    }
    const initial = restored ?? defaultTabsState(notesText);
    if (restored && notesText) {
      // note body comes from the vault prop, never from browser storage
      let seeded = false;
      initial.tabs = initial.tabs.map((tab) => {
        if (!seeded && tab.kind === 'notes') {
          seeded = true;
          return { ...tab, noteText: notesText, noteSavedText: notesText };
        }
        return tab;
      });
    }
    return initial;
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, serializeTabsState(state));
    } catch {
      // storage unavailable (private mode / quota): tabs last the session
    }
  }, [state, storageKey]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renameCancelled = useRef(false);
  const [busyTabs, setBusyTabs] = useState<ReadonlySet<string>>(new Set());
  const skillRunSeq = useRef(0);
  const [quote, setQuote] = useState<RpQuote | null>(null);
  const seenQuote = useRef<RpQuote | null>(null);

  // Select & Ask: a fresh pendingQuote opens an AI tab with the chip showing
  useEffect(() => {
    if (pendingQuote && pendingQuote !== seenQuote.current) {
      seenQuote.current = pendingQuote;
      setQuote(pendingQuote);
      setState((s) => {
        const active = s.tabs.find((t) => t.id === s.activeId);
        if (active?.kind === 'ai') return s;
        const main = s.tabs.find((t) => t.id === RP_MAIN_AI_TAB_ID);
        return main ? activateTab(s, main.id) : addTab(s, 'ai');
      });
    }
  }, [pendingQuote]);

  const consumeQuote = () => {
    setQuote(null);
    seenQuote.current = null;
    onQuoteConsumed?.();
  };

  const active = state.tabs.find((t) => t.id === state.activeId) ?? state.tabs[0]!;

  const openTab = (kind: RpTabKind) => {
    setMenuOpen(false);
    setState((s) => {
      // first Notes tab re-seeds from the vault text; Compare seeds A/B
      if (kind === 'notes' && !s.tabs.some((t) => t.kind === 'notes')) {
        return addTab(s, kind, { noteText: notesText, noteSavedText: notesText });
      }
      if (kind === 'compare') {
        const [a, b] = compareDocs;
        return addTab(s, kind, {
          compareAId: a?.id,
          compareBId: b?.id,
          compareAText: a?.text ?? '',
          compareBText: b?.text ?? '',
        });
      }
      return addTab(s, kind);
    });
  };

  const submitAsk = async (tab: RpTab, question: string): Promise<boolean> => {
    const q = question.trim();
    const ctxQuote = quote ?? undefined;
    if (!q && !ctxQuote) return false; // quote-only ask is valid (composeAskQuestion)
    const isMain = tab.id === RP_MAIN_AI_TAB_ID;
    if (ctxQuote) consumeQuote();
    setState((s) => {
      const cleared = updateTab(s, tab.id, { draft: '' });
      return isMain
        ? cleared
        : withThreadMessage(cleared, tab.id, { role: 'user', text: q || `“${ctxQuote!.text.trim()}”` });
    });
    setBusyTabs((prev) => new Set(prev).add(tab.id));
    try {
      const reply = await onAsk(q, { tabId: tab.id, isMainThread: isMain, quote: ctxQuote });
      if (reply && !isMain) setState((s) => withThreadMessage(s, tab.id, reply));
      return true;
    } catch (error) {
      if (!isMain) {
        setState((s) =>
          withThreadMessage(s, tab.id, {
            role: 'ai',
            text: `Could not ask: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      }
      return false;
    } finally {
      setBusyTabs((prev) => {
        const next = new Set(prev);
        next.delete(tab.id);
        return next;
      });
    }
  };

  /**
   * Run a skill from the selector. Only local-rule skills execute — computed
   * here from props, no model and no network. Local-model skills need Lane
   * A's local gateway (not wired into this panel) and unavailable skills have
   * no executor; both are disabled in the menu and refused here too, never
   * simulated and never routed around the gateway through the chat path.
   */
  const runSkill = (tab: RpTab, skill: RpSkill) => {
    if (skill.execution !== 'local-rule') return;
    const input = (tab.draft ?? '').trim();
    const threadLength = tab.id === RP_MAIN_AI_TAB_ID ? chat.length : (tab.thread ?? []).length;
    const result = runLocalSkill(skill.id, {
      disclosureEntries,
      chainOk,
      compareDocs,
      reminders: topReminders(reminders, state.dismissedReminders, 3, state.reminderOrder),
      text: input || quote?.text || '',
    });
    setState((s) =>
      withSkillRun(s, tab.id, {
        id: `${skill.id}-${Date.now()}-${++skillRunSeq.current}`,
        skillId: skill.id,
        label: skill.label,
        execution: 'local-rule',
        status: result ? 'done' : 'error',
        detail: 'Local rule · computed in this panel from data already here · no model, no network, nothing sent',
        lines: result?.lines ?? ['This skill could not run.'],
        after: threadLength,
        ts: new Date().toISOString(),
      }),
    );
  };

  return (
    <aside className={`rp-root${className ? ` ${className}` : ''}`} aria-label="Assistant panel">
      <div className="rp-tabbar">
        <div className="rp-tabs" role="tablist" aria-label="Panel tabs">
          {state.tabs.map((tab) => {
            const Icon = KIND_ICON[tab.kind];
            const on = tab.id === active.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={on}
                tabIndex={0}
                className={`rp-tab${on ? ' on' : ''}`}
                title={`${tab.title} — double-click to rename`}
                onClick={() => setState((s) => activateTab(s, tab.id))}
                onDoubleClick={() => setRenamingId(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setState((s) => activateTab(s, tab.id));
                  }
                }}
              >
                <Icon size={14} aria-hidden />
                {renamingId === tab.id ? (
                  <input
                    className="rp-tab-rename"
                    aria-label="Rename tab"
                    autoFocus
                    defaultValue={tab.title}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      if (!renameCancelled.current) setState((s) => renameTab(s, tab.id, e.target.value));
                      renameCancelled.current = false;
                      setRenamingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') {
                        renameCancelled.current = true;
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                ) : (
                  <span className="rp-tab-title">{tab.title}</span>
                )}
                <button
                  className="rp-tab-x"
                  aria-label={`Close ${tab.title} tab`}
                  title="Close tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    setState((s) => closeTab(s, tab.id));
                  }}
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
        <button
          className="rp-icon-btn"
          aria-label="New tab"
          title="New tab"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={state.tabs.length >= MAX_TABS}
          onClick={() => setMenuOpen((o) => !o)}
        >
          <Plus size={16} aria-hidden />
        </button>
        {onClose && (
          <button className="rp-icon-btn" aria-label="Close panel" title="Close panel" onClick={onClose}>
            <X size={15} aria-hidden />
          </button>
        )}
        {menuOpen && (
          <>
            <div className="rp-menu-backdrop" onClick={() => setMenuOpen(false)} />
            <div className="rp-menu" role="menu" aria-label="New tab">
              {MENU.map(({ kind, label, hint }) => {
                const Icon = KIND_ICON[kind];
                return (
                  <button key={kind} role="menuitem" onClick={() => openTab(kind)}>
                    <Icon size={15} aria-hidden />
                    <span>
                      {label}
                      <small>{hint}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="rp-body" role="tabpanel">
        {active.kind === 'ai' && (
          <AiTabView
            key={active.id}
            tab={active}
            messages={active.id === RP_MAIN_AI_TAB_ID ? chat : (active.thread ?? [])}
            busy={active.id === RP_MAIN_AI_TAB_ID ? busy || busyTabs.has(active.id) : busyTabs.has(active.id)}
            aiMode={aiMode}
            aiConfig={props.aiConfig ?? readAiConfig()}
            reminders={topReminders(reminders, state.dismissedReminders, 3, state.reminderOrder)}
            remindersSource={remindersSource}
            showReminders={active.id === RP_MAIN_AI_TAB_ID || (active.thread ?? []).length === 0}
            onReminder={onReminder}
            onDismissReminder={(label) => setState((s) => dismissReminder(s, label))}
            onReorderReminders={(labels) => setState((s) => setReminderOrder(s, labels))}
            suggestions={applyOrder(RP_SUGGESTIONS, state.suggestionOrder, (sug) => sug.id)}
            onReorderSuggestions={(ids) => setState((s) => setSuggestionOrder(s, ids))}
            skillRuns={active.skillRuns ?? []}
            onRunSkill={(skill) => runSkill(active, skill)}
            onDismissSkillRun={(runId) => setState((s) => withoutSkillRun(s, active.id, runId))}
            quote={quote}
            onRemoveQuote={consumeQuote}
            onOpenDoc={onOpenDoc}
            onDraft={(draft) => setState((s) => updateTab(s, active.id, { draft }))}
            onSubmit={(q) => void submitAsk(active, q)}
            onCopyText={props.onCopyText}
          />
        )}
        {active.kind === 'browser' && (
          <BrowserTabView key={active.id} tab={active} policy={browserPolicy} />
        )}
        {active.kind === 'notes' && (
          <NotesTabView
            key={active.id}
            tab={active}
            canSave={!!onSaveNote}
            onChange={(noteText) => setState((s) => updateTab(s, active.id, { noteText }))}
            onSave={() => {
              const text = active.noteText ?? '';
              onSaveNote?.(text, active);
              setState((s) => updateTab(s, active.id, { noteSavedText: text }));
            }}
          />
        )}
        {active.kind === 'compare' && (
          <CompareTabView
            key={active.id}
            tab={active}
            docs={compareDocs}
            onOpenDoc={onOpenDoc}
            onPatch={(patch) => setState((s) => updateTab(s, active.id, patch))}
          />
        )}
        {active.kind === 'disclosure' && (
          <DisclosureTabView entries={disclosureEntries} chainOk={chainOk} onOpenDisclosure={onOpenDisclosure} />
        )}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ AI tab

/** drag + keyboard reorder handle shared by Today and suggestion cards */
function ReorderGrip({
  label,
  onDragStart,
  onDragEnd,
  onMove,
}: {
  label: string;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (delta: number) => void;
}) {
  return (
    <button
      type="button"
      className="rp-grip"
      draggable
      aria-label={`Reorder: ${label}. Drag, or press Alt plus arrow keys.`}
      title="Drag to reorder · Alt+↑/↓"
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', label);
        } catch {
          // some environments refuse setData; the drag still works
        }
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onKeyDown={(e) => {
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          onMove(e.key === 'ArrowUp' ? -1 : 1);
        }
      }}
    >
      <GripVertical size={14} aria-hidden />
    </button>
  );
}

function SkillRunCard({ run, onDismiss }: { run: RpSkillRun; onDismiss: () => void }) {
  const Icon = SKILL_ICON[run.skillId] ?? Blocks;
  return (
    <div className="rp-skill-run" aria-label={`Skill run: ${run.label}`}>
      <div className="rp-skill-run-head">
        <span className="rp-skill-icon">
          <Icon size={14} aria-hidden />
        </span>
        <strong>{run.label}</strong>
        <span className="rp-skill-badge local">Local rule</span>
        <span className={`rp-ai-status${run.status === 'error' ? ' bad' : ''}`} role="status">
          {run.status === 'running' ? (
            <>
              <RotateCw size={11} aria-hidden className="rp-spin" /> Running
            </>
          ) : run.status === 'done' ? (
            'Done'
          ) : (
            'Failed'
          )}
        </span>
        <button
          className="rp-icon-btn"
          aria-label={`Dismiss skill card: ${run.label}`}
          title="Dismiss"
          onClick={onDismiss}
        >
          <X size={13} aria-hidden />
        </button>
      </div>
      <p className="rp-skill-run-detail">{run.detail}</p>
      {run.lines && run.lines.length > 0 && <div className="rp-skill-run-lines">{run.lines.join('\n')}</div>}
    </div>
  );
}

const SKILL_GROUPS: { execution: RpSkillExecution; heading: string }[] = [
  { execution: 'local-rule', heading: 'Local rules · computed in this panel' },
  { execution: 'local-model', heading: 'Local model · gateway not connected' },
  { execution: 'unavailable', heading: 'Not connected' },
];

/**
 * Answer body (2026-12-22 kimi26): minimal markdown as React text nodes
 * (never HTML), [n] citations as buttons jumping to their source.
 * Citations naming a source that was not sent stay inert text.
 */
function AnswerText({
  text,
  sources,
  onOpenDoc,
}: {
  text: string;
  sources: Passage[];
  onOpenDoc?: (pageId: string) => void;
}) {
  const renderInline = (nodes: AnswerInline[], keyPrefix: string): ReactNode[] =>
    nodes.map((node, i) => {
      const key = `${keyPrefix}-${i}`;
      switch (node.kind) {
        case 'text':
          return node.text;
        case 'bold':
          return <strong key={key}>{renderInline(node.children, key)}</strong>;
        case 'italic':
          return <em key={key}>{renderInline(node.children, key)}</em>;
        case 'code':
          return <code key={key}>{node.text}</code>;
        case 'cite': {
          const source = sources[node.n - 1]!;
          return (
            <button
              key={key}
              type="button"
              className="rp-cite"
              title={`${source.title} · ${source.anchor} — open source at passage`}
              aria-label={`Open source ${node.n}: ${source.title}`}
              onClick={() => { onOpenDoc?.(source.pageId); jumpToPassage(source); }}
            >
              [{node.n}]
            </button>
          );
        }
      }
    });
  return (
    <div className="rp-answer">
      {parseAnswer(text, sources.length).map((block, i) =>
        block.kind === 'list' ? (
          block.ordered ? (
            <ol key={i}>{block.items.map((item, j) => <li key={j}>{renderInline(item, `${i}-${j}`)}</li>)}</ol>
          ) : (
            <ul key={i}>{block.items.map((item, j) => <li key={j}>{renderInline(item, `${i}-${j}`)}</li>)}</ul>
          )
        ) : (
          <p key={i}>{renderInline(block.children, `${i}`)}</p>
        ),
      )}
    </div>
  );
}

function AiTabView({
  tab,
  messages,
  busy,
  aiMode,
  aiConfig,
  reminders,
  remindersSource,
  showReminders,
  onReminder,
  onDismissReminder,
  onReorderReminders,
  suggestions,
  onReorderSuggestions,
  skillRuns,
  onRunSkill,
  onDismissSkillRun,
  quote,
  onRemoveQuote,
  onOpenDoc,
  onDraft,
  onSubmit,
  onCopyText,
}: {
  tab: RpTab;
  messages: RpChatMessage[];
  busy: boolean;
  aiMode: AiMode;
  aiConfig: AiConfig;
  reminders: Reminder[];
  remindersSource: 'rules' | 'model';
  showReminders: boolean;
  onReminder?: (screen: Reminder['screen']) => void;
  onDismissReminder: (label: string) => void;
  onReorderReminders: (labels: string[]) => void;
  suggestions: RpSuggestion[];
  onReorderSuggestions: (ids: string[]) => void;
  skillRuns: RpSkillRun[];
  onRunSkill: (skill: RpSkill) => void;
  onDismissSkillRun: (runId: string) => void;
  quote: RpQuote | null;
  onRemoveQuote: () => void;
  onOpenDoc?: (pageId: string) => void;
  onDraft: (draft: string) => void;
  onSubmit: (question: string) => void;
  onCopyText?: (text: string, label: string) => Promise<boolean>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draft = tab.draft ?? '';
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const [skillFilter, setSkillFilter] = useState('');
  const [drag, setDrag] = useState<{ list: 'today' | 'suggest'; id: string; overId: string | null } | null>(null);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [todayOpen, setTodayOpen] = useState(true);
  const [expandedCard, setExpandedCard] = useState<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // an empty thread opens on Today at the top; a live thread follows along
    el.scrollTop = messages.length || busy || skillRuns.length ? el.scrollHeight : 0;
  }, [messages.length, busy, skillRuns.length]);

  useEffect(() => {
    if (quote) inputRef.current?.focus();
  }, [quote]);

  // composer grows with the draft, capped — a modern chat box, not a slit
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(34, Math.min(el.scrollHeight, 140))}px`;
  }, [draft]);

  const submit = () => {
    if ((!draft.trim() && !quote) || busy) return;
    onSubmit(draft);
  };

  const dropOn = (list: 'today' | 'suggest', targetId: string) => {
    if (!drag || drag.list !== list || drag.id === targetId) return;
    if (list === 'today') {
      const labels = reminders.map((r) => r.label);
      onReorderReminders(moveItem(labels, labels.indexOf(drag.id), labels.indexOf(targetId)));
    } else {
      const ids = suggestions.map((s) => s.id);
      onReorderSuggestions(moveItem(ids, ids.indexOf(drag.id), ids.indexOf(targetId)));
    }
    setDrag(null);
  };

  const cardDragProps = (list: 'today' | 'suggest', id: string) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (drag?.list === list && drag.id !== id) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (drag.overId !== id) setDrag({ ...drag, overId: id });
      }
    },
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      dropOn(list, id);
    },
  });

  const cardClass = (base: string, list: 'today' | 'suggest', id: string) =>
    `${base}${drag?.list === list && drag.id === id ? ' dragging' : ''}${
      drag?.list === list && drag.overId === id && drag.id !== id ? ' drop-before' : ''
    }`;

  const moveReminder = (index: number, delta: number) =>
    onReorderReminders(moveItem(reminders.map((r) => r.label), index, index + delta));
  const moveSuggestion = (index: number, delta: number) =>
    onReorderSuggestions(moveItem(suggestions.map((s) => s.id), index, index + delta));

  const runsAt = (position: number) => skillRuns.filter((r) => r.after === position);
  const trailingRuns = skillRuns.filter((r) => r.after >= messages.length);
  const showSuggestions = messages.length === 0 && skillRuns.length === 0;
  const filter = skillFilter.trim().toLowerCase();
  const visibleSkills = RP_SKILLS.filter(
    (s) => !filter || `${s.label} ${s.hint}`.toLowerCase().includes(filter),
  );

  const copyAnswer = (text: string, index: number) => {
    // patrol 1012: the answer leaves via the clipboard, so the host
    // records it two-phase; only a recorded copy shows as copied
    if (!onCopyText) return;
    void onCopyText(text, 'ai answer to clipboard')
      .then((copied) => {
        if (copied) setCopiedAt(index);
      })
      .catch(() => {
        // clipboard unavailable: the answer is still selectable on screen
      });
  };

  const modeNote = modeNoteLabel(aiMode, aiConfig);

  return (
    <>
      <div className="rp-scroll" ref={scrollRef}>
        {showReminders && reminders.length > 0 && (
          <section aria-label="Today">
            <div className="rp-today-head">
              <button
                className="rp-today-toggle"
                aria-expanded={todayOpen}
                aria-label={`Today · ${reminders.length} to review`}
                onClick={() => setTodayOpen((o) => !o)}
              >
                <h3>Today · {reminders.length} to review</h3>
                <ChevronDown size={18} aria-hidden className={todayOpen ? 'open' : ''} />
              </button>
              <span
                className={`rp-source-tag${remindersSource === 'model' ? ' model' : ''}`}
                title={
                  remindersSource === 'rules'
                    ? 'Computed by rules from vault data (dates, statuses, links) — not model-generated'
                    : 'Generated by the AI model from the vault'
                }
              >
                {remindersSource === 'rules' ? 'Rules · vault data' : 'Model-generated'}
              </span>
            </div>
            <div className={`rp-today-body${todayOpen ? ' open' : ''}`}>
              <div className="rp-today-inner">
            {reminders.map((r, i) => (
              <div key={r.label} className={cardClass('rp-card', 'today', r.label)} {...cardDragProps('today', r.label)}>
                <ReorderGrip
                  label={r.label}
                  onDragStart={() => setDrag({ list: 'today', id: r.label, overId: null })}
                  onDragEnd={() => setDrag(null)}
                  onMove={(delta) => moveReminder(i, delta)}
                />
                <div className="rp-card-main">
                  <button
                    className="rp-card-label"
                    title="Open the related screen"
                    onClick={() => onReminder?.(r.screen)}
                  >
                    {r.label}
                  </button>
                  {r.sources && r.sources.some((s) => s.docId) && onOpenDoc && (
                    <div className="rp-card-sources" aria-label="Direct sources">
                      {r.sources
                        .filter((s): s is { docId: string; title: string } => Boolean(s.docId))
                        .slice(0, 2)
                        .map((s) => (
                          <button
                            key={s.docId}
                            type="button"
                            className="rp-card-source"
                            title={`Open ${s.title}`}
                            onClick={() => onOpenDoc(s.docId)}
                          >
                            <FileText size={11} aria-hidden />
                            <span>{s.title}</span>
                          </button>
                        ))}
                    </div>
                  )}
                  <div className={`rp-card-detail${expandedCard === r.label ? ' open' : ''}`}>
                    <div className="rp-card-detail-inner">
                      <button className="rp-card-action" onClick={() => onReminder?.(r.screen)}>
                        Open {r.screen === 'chronology' ? 'Chronology' : r.screen === 'timetable' ? 'Timetable' : 'Disclosure'}
                      </button>
                      <button
                        className="rp-card-action"
                        disabled={busy}
                        onClick={() => onSubmit(`Explain this and what I should check: ${r.label}`)}
                      >
                        Ask AI to explain
                      </button>
                    </div>
                  </div>
                </div>
                <button
                  className="rp-icon-btn"
                  aria-label={`${expandedCard === r.label ? 'Collapse' : 'Expand'}: ${r.label}`}
                  aria-expanded={expandedCard === r.label}
                  title="Details"
                  onClick={() => setExpandedCard((c) => (c === r.label ? null : r.label))}
                >
                  <ChevronDown size={14} aria-hidden className={expandedCard === r.label ? 'open' : ''} />
                </button>
                <button
                  className="rp-icon-btn"
                  aria-label={`Ask AI about: ${r.label}`}
                  title="Ask AI"
                  disabled={busy}
                  onClick={() => onSubmit(`Explain this and what I should check: ${r.label}`)}
                >
                  <Sparkles size={14} aria-hidden />
                </button>
                <button
                  className="rp-icon-btn"
                  aria-label={`Dismiss: ${r.label}`}
                  title="Dismiss"
                  onClick={() => onDismissReminder(r.label)}
                >
                  <X size={13} aria-hidden />
                </button>
              </div>
            ))}
              </div>
            </div>
          </section>
        )}
        {showSuggestions && (
          <section aria-label="Suggestions">
            <div className="rp-suggest-head">
              <Lightbulb size={13} aria-hidden />
              <h3>Ask the vault</h3>
            </div>
            {suggestions.map((sug, i) => (
              <div key={sug.id} className={cardClass('rp-suggest', 'suggest', sug.id)} {...cardDragProps('suggest', sug.id)}>
                <ReorderGrip
                  label={sug.label}
                  onDragStart={() => setDrag({ list: 'suggest', id: sug.id, overId: null })}
                  onDragEnd={() => setDrag(null)}
                  onMove={(delta) => moveSuggestion(i, delta)}
                />
                <button
                  className="rp-suggest-main"
                  title="Ask this"
                  disabled={busy}
                  onClick={() => onSubmit(sug.question)}
                >
                  <strong>{sug.label}</strong>
                  <small>{sug.hint}</small>
                </button>
              </div>
            ))}
          </section>
        )}
        {messages.length === 0 && !showReminders && !showSuggestions && (
          <p className="rp-muted">Ask about this case.</p>
        )}
        {messages.map((m, i) => (
          <div key={i}>
            {runsAt(i).map((run) => (
              <SkillRunCard key={run.id} run={run} onDismiss={() => onDismissSkillRun(run.id)} />
            ))}
            {m.role === 'user' ? (
              <div className="rp-msg rp-msg-user">
                <div className="rp-bubble">{m.text}</div>
              </div>
            ) : (
              <div className="rp-msg rp-msg-ai">
                <div className="rp-ai-head">
                  <span className="rp-ai-avatar">
                    <Sparkles size={12} aria-hidden />
                  </span>
                  <span className="rp-ai-name">Assistant</span>
                  {m.result && (
                    <span
                      className={`rp-ai-status${
                        m.result.status === 'blocked' || m.result.status === 'unavailable' ? ' bad' : ''
                      }`}
                    >
                      {m.result.status === 'answered'
                        ? 'Answered'
                        : m.result.status === 'fallback'
                          ? 'Retrieval extract'
                          : m.result.status === 'no-source'
                            ? 'No source'
                            : m.result.status}
                    </span>
                  )}
                </div>
                {m.result?.warning && (
                  <p className="rp-draft-warning" role="alert">
                    <ShieldAlert size={12} aria-hidden />
                    <span>{m.result.warning}</span>
                  </p>
                )}
                <AnswerText text={m.text} sources={m.result?.sources ?? []} onOpenDoc={onOpenDoc} />
                {m.result && m.result.sources.length > 0 && (
                  <div className="rp-sources" aria-label="Sources">
                    {m.result.sources.map((s, n) => {
                      // a retrieved source the answer never cites must not
                      // borrow the cited ones' credibility (kimi26)
                      const cited = citedSourceNumbers(m.text, m.result!.sources.length).has(n + 1);
                      return (
                        <button
                          key={`${s.pageId}-${n}`}
                          className={`rp-source${cited ? '' : ' uncited'}`}
                          title={`${s.title} · ${s.anchor}${s.paragraph ? ` · ¶${s.paragraph}` : ''}${s.synthetic ? ' · synthetic demo data' : ''}${s.truncated ? ' · passage excerpted/truncated' : ''}${cited ? '' : ' · retrieved but not cited in the answer'} — open source at passage`}
                          onClick={() => { onOpenDoc?.(s.pageId); jumpToPassage(s); }}
                        >
                          <FileText size={11} aria-hidden />
                          [{n + 1}] {s.title}
                          {s.anchor !== 'properties' && ` · ${s.anchor}`}
                          {s.paragraph ? ` · ¶${s.paragraph}` : ''}
                          {s.docStatus === 'draft-unsigned' && ' · unsigned'}
                          {s.docStatus === 'status-conflict' && ' · status to verify'}
                          {s.pairedSigned && ' · signed counterpart'}
                          {s.synthetic && ' · synthetic'}
                          {s.truncated && ' · truncated…'}
                          {!cited && ' · not cited'}
                        </button>
                      );
                    })}
                  </div>
                )}
                {m.result && (
                  <p
                    className={`rp-provenance${
                      m.result.status === 'blocked' || m.result.status === 'unavailable' ? ' bad' : ''
                    }`}
                  >
                    {m.result.status === 'blocked' || m.result.status === 'unavailable' ? (
                      <ShieldAlert size={12} aria-hidden />
                    ) : (
                      <ShieldCheck size={12} aria-hidden />
                    )}
                    <span>{m.result.provenance}</span>
                  </p>
                )}
                <div className="rp-msg-actions">
                  <button
                    className="rp-icon-btn"
                    aria-label="Copy answer"
                    title={copiedAt === i ? 'Copied' : 'Copy answer'}
                    onClick={() => copyAnswer(m.text, i)}
                  >
                    {copiedAt === i ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        {trailingRuns.map((run) => (
          <SkillRunCard key={run.id} run={run} onDismiss={() => onDismissSkillRun(run.id)} />
        ))}
        {busy && (
          <div className="rp-typing" role="status" aria-label="Assistant is answering">
            <span className="rp-typing-dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            Checking sources…
          </div>
        )}
      </div>
      <div className="rp-composer">
        {skillMenuOpen && (
          <>
            <div className="rp-menu-backdrop" onClick={() => setSkillMenuOpen(false)} />
            <div className="rp-skill-menu" role="menu" aria-label="Skills">
              <div className="rp-skill-search">
                <Search size={13} aria-hidden />
                <input
                  aria-label="Filter skills"
                  placeholder="Filter skills…"
                  value={skillFilter}
                  autoFocus
                  onChange={(e) => setSkillFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSkillMenuOpen(false);
                  }}
                />
              </div>
              {SKILL_GROUPS.map(({ execution, heading }) => {
                const group = visibleSkills.filter((s) => s.execution === execution);
                if (!group.length) return null;
                return (
                  <div key={execution}>
                    <div className="rp-skill-group">{heading}</div>
                    {group.map((skill) => {
                      const Icon = SKILL_ICON[skill.id] ?? Blocks;
                      const unavailable = skill.execution !== 'local-rule';
                      return (
                        <button
                          key={skill.id}
                          role="menuitem"
                          className="rp-skill-item"
                          disabled={unavailable || busy}
                          title={
                            skill.execution === 'local-model'
                              ? 'Needs the local gateway — not connected in this build'
                              : unavailable
                                ? 'Not connected in this build'
                                : skill.hint
                          }
                          onClick={() => {
                            setSkillMenuOpen(false);
                            setSkillFilter('');
                            onRunSkill(skill);
                          }}
                        >
                          <span className="rp-skill-icon">
                            <Icon size={14} aria-hidden />
                          </span>
                          <span className="rp-skill-main">
                            <strong>{skill.label}</strong>
                            <small>{skill.hint}</small>
                          </span>
                          <span
                            className={`rp-skill-badge ${skill.execution === 'local-rule' ? 'local' : 'unavailable'}`}
                          >
                            {skill.execution === 'local-rule'
                              ? 'Local rule'
                              : skill.execution === 'local-model'
                                ? 'Not connected'
                                : 'Not connected'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
              {visibleSkills.length === 0 && <p className="rp-muted" style={{ padding: '6px 8px' }}>No skills match.</p>}
            </div>
          </>
        )}
        {quote && (
          <div className="rp-quote">
            <Quote size={13} aria-hidden />
            <span className="rp-quote-text">
              {quote.sourceTitle && (
                <span className="rp-quote-src">
                  {quote.sourceTitle}
                  {quote.anchor ? ` · ${quote.anchor}` : ''}
                </span>
              )}
              “{quote.text.trim()}”
            </span>
            <button className="rp-icon-btn" aria-label="Remove quoted passage" title="Remove" onClick={onRemoveQuote}>
              <X size={13} aria-hidden />
            </button>
          </div>
        )}
        <div className="rp-ask-box">
          <textarea
            ref={inputRef}
            className="rp-ask-input"
            aria-label="Ask the vault"
            placeholder={quote ? 'Ask about this passage…' : 'Ask about this case…'}
            rows={1}
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isSubmitEnter(e) && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="rp-composer-foot">
          <button
            className={`rp-skills-btn${skillMenuOpen ? ' on' : ''}`}
            aria-label="Skills"
            aria-haspopup="menu"
            aria-expanded={skillMenuOpen}
            title="Run a local-rule skill, computed in this panel"
            disabled={busy}
            onClick={() => setSkillMenuOpen((o) => !o)}
          >
            <Blocks size={13} strokeWidth={1.5} aria-hidden /> Skills
          </button>
          {/* read-only processing note: the operable switch lives in the
              top bar (and Settings), never duplicated here. Locality is
              the endpoint's, not the mode name's (kimi26): Demo with no
              endpoint is a local extract, Local on a remote host is remote. */}
          <span
            className="rp-mode-note"
            title={`${providerLocalityLabel(aiMode, aiConfig)} · every use is logged to Disclosure · change it in the top bar`}
          >
            {modeNote.remote ? <Cloud size={12.5} strokeWidth={1.5} aria-hidden /> : <Monitor size={12.5} strokeWidth={1.5} aria-hidden />}
            {modeNote.text}
          </span>
          <button className="rp-send" aria-label="Ask" title="Ask (Enter)" disabled={(!draft.trim() && !quote) || busy} onClick={submit}>
            <ArrowUp size={15} strokeWidth={1.7} aria-hidden />
          </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------- Browser tab
//
// Disabled in this batch (briefs/59 §1.7): cookie/storage isolation is
// unproven — an iframe or sandbox attribute is not evidence — so the
// capability is `unavailable`, real networking is cut, and this tab never
// loads a remote page, in any host. Lane A owns the allow/deny policy and
// passes it as `policy`; Lane D only renders the decision. Even an
// `allowed` decision renders unavailable here until a host adapter with
// proven isolation exists. The address box stays as UI: it validates the
// address (http/https only, no credentials, no private hosts) and explains
// why nothing loads. Addresses are memory-only, never persisted, and never
// built from document content, selections or prompts.

const BROWSER_REASON: Record<NonNullable<RpBrowserDecision['reason']>, string> = {
  NO_ISOLATION: 'Cookie and storage isolation from this app is not proven yet.',
  L3: 'This context contains L3 material, so browsing stays off.',
  UNKNOWN_LEVEL: 'The classification of this context is unknown, so browsing stays off.',
  DISABLED: 'Browsing is disabled by policy.',
};

function BrowserTabView({ tab, policy }: { tab: RpTab; policy: RpBrowserPolicy }) {
  const [address, setAddress] = useState(tab.draft ?? '');
  const [checked, setChecked] = useState<{ host: string; secure: boolean } | null>(null);
  const [error, setError] = useState('');
  const reason = BROWSER_REASON[policy.decision.reason ?? 'NO_ISOLATION'];

  const check = () => {
    const parsed = parseBrowserUrl(address);
    if (!parsed.ok) {
      setError(parsed.error);
      setChecked(null);
      return;
    }
    setError('');
    setChecked({ host: parsed.host, secure: parsed.secure });
  };

  return (
    <>
      <div className="rp-browser-bar">
        <div className="rp-address">
          <Globe size={12} aria-hidden />
          <input
            aria-label="Browser address"
            placeholder="Type a public web address…"
            value={address}
            spellCheck={false}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (isSubmitEnter(e)) check();
            }}
          />
          <button className="rp-go" aria-label="Check address" onClick={check}>
            Check
          </button>
        </div>
      </div>
      {error && (
        <p className="rp-browser-error" role="alert">
          {error}
        </p>
      )}
      <div className="rp-confirm-wrap">
        <div className="rp-confirm" role="note" aria-label="Browser unavailable">
          <span className="rp-confirm-icon">
            <Unplug size={19} aria-hidden />
          </span>
          <h3>Browser unavailable</h3>
          <p className="rp-confirm-host">{checked ? checked.host : 'No page loaded'}</p>
          <p className="rp-confirm-url">
            {checked
              ? 'Address accepted — but nothing has been loaded, and no network request was made.'
              : 'Nothing is loaded and no network request has been made.'}
          </p>
          <ul>
            <li className="warn">
              <ShieldAlert size={14} aria-hidden />
              <span>
                <strong>Why:</strong> {reason} An embedded frame or sandbox attribute does not prove
                isolation, so real browsing stays off until it is demonstrated on a controlled test site.
              </span>
            </li>
            <li>
              <Lock size={14} aria-hidden />
              <span>
                <strong>Cookie isolation:</strong> unproven. A page here must not see this app&rsquo;s
                cookies, storage or sign-in, and the app must not see the page&rsquo;s — that has not been
                verified in the web or desktop host.
              </span>
            </li>
            <li>
              <EyeOff size={14} aria-hidden />
              <span>
                <strong>No case material:</strong> nothing from the vault — L3 or otherwise — is sent
                anywhere from this tab, and no address is built from documents, selections or prompts.
              </span>
            </li>
            <li>
              <FileSearch size={14} aria-hidden />
              <span>
                <strong>Not scraped:</strong> page content is never read into the vault, the AI or the
                case files. Addresses typed here stay in memory only and are not saved.
              </span>
            </li>
            {checked && !checked.secure && (
              <li className="warn">
                <ShieldAlert size={14} aria-hidden />
                <span>
                  <strong>Not encrypted:</strong> that address is plain http. Prefer the https version
                  when browsing is enabled.
                </span>
              </li>
            )}
          </ul>
          <div className="rp-confirm-actions">
            <button className="rp-btn" disabled title="Browsing is unavailable until isolation is proven">
              Load — unavailable
            </button>
          </div>
        </div>
      </div>
      <div className="rp-browser-hint">
        <Unplug size={13} aria-hidden />
        <span>
          Capability: unavailable · policy decision: {policy.decision.allowed ? 'allowed, host adapter pending' : 'denied'}
          {policy.decision.reason ? ` (${policy.decision.reason})` : ''} · desktop and web hosts alike until
          isolation is proven.
        </span>
      </div>
    </>
  );
}

// --------------------------------------------------------------- Notes tab

function NotesTabView({
  tab,
  canSave,
  onChange,
  onSave,
}: {
  tab: RpTab;
  canSave: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const text = tab.noteText ?? '';
  const dirty = text !== (tab.noteSavedText ?? '');
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <>
      <textarea
        className="rp-notes"
        aria-label={`${tab.title} note text`}
        placeholder={canSave ? 'Notes for the tribunal…' : 'Read-only demo — tribunal notes are edited in the desktop app.'}
        readOnly={!canSave}
        value={text}
        onChange={(e) => { if (canSave) onChange(e.target.value); }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (dirty && canSave) onSave();
          }
        }}
      />
      <div className="rp-footbar">
        {canSave && dirty && <span className="rp-dirty" title="Unsaved changes" />}
        <span className="rp-muted">
          {!canSave ? 'Read-only demo' : dirty ? 'Unsaved' : 'Saved in vault'} · {words} words
        </span>
        <span style={{ flex: 1 }} />
        {canSave && (
          <button className="rp-save" disabled={!dirty} title="Save to vault (⌘S)" onClick={onSave}>
            <HardDrive size={13} aria-hidden /> Save
          </button>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------- Compare tab

function CompareTabView({
  tab,
  docs,
  onOpenDoc,
  onPatch,
}: {
  tab: RpTab;
  docs: RpCompareDoc[];
  onOpenDoc?: (pageId: string) => void;
  onPatch: (patch: Partial<RpTab>) => void;
}) {
  const [editing, setEditing] = useState(docs.length === 0);
  // compare texts are not persisted; after a reload they are re-read
  // from the vault documents by id. In-memory edits win while present.
  const aText = tab.compareAText ?? docs.find((d) => d.id === tab.compareAId)?.text ?? '';
  const bText = tab.compareBText ?? docs.find((d) => d.id === tab.compareBId)?.text ?? '';
  const rows = useMemo(() => diffLines(aText, bText), [aText, bText]);
  const onlyA = rows.filter((r) => r.type === 'del' || r.type === 'change').length;
  const onlyB = rows.filter((r) => r.type === 'add' || r.type === 'change').length;

  const side = (which: 'A' | 'B') => {
    const id = which === 'A' ? tab.compareAId : tab.compareBId;
    return (
      <div className="rp-compare-side">
        <select
          className="rp-select"
          aria-label={`Compare ${which} document`}
          value={id ?? ''}
          onChange={(e) => {
            const doc = docs.find((d) => d.id === e.target.value);
            onPatch(
              which === 'A'
                ? { compareAId: doc?.id, compareAText: doc?.text ?? '' }
                : { compareBId: doc?.id, compareBText: doc?.text ?? '' },
            );
          }}
        >
          <option value="">{which} · paste text</option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
        {id && onOpenDoc && (
          <button className="rp-icon-btn" aria-label={`Open ${which} document`} title="Open in workspace" onClick={() => onOpenDoc(id)}>
            <FileText size={14} aria-hidden />
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="rp-compare-head">
        {side('A')}
        {side('B')}
        <button
          className={`rp-icon-btn${editing ? ' on' : ''}`}
          aria-label={editing ? 'Show comparison' : 'Edit texts'}
          title={editing ? 'Show comparison' : 'Edit texts'}
          onClick={() => setEditing((e) => !e)}
        >
          <Pencil size={14} aria-hidden />
        </button>
      </div>
      {editing ? (
        <div className="rp-compare-edit">
          <textarea aria-label="Compare A text" placeholder="Paste or type text A…" value={aText} onChange={(e) => onPatch({ compareAText: e.target.value })} />
          <textarea aria-label="Compare B text" placeholder="Paste or type text B…" value={bText} onChange={(e) => onPatch({ compareBText: e.target.value })} />
        </div>
      ) : (
        <div className="rp-diff" aria-label="Text comparison">
          {rows.length === 0 && <p className="rp-muted" style={{ padding: '12px 14px' }}>Pick two documents, or edit to paste texts.</p>}
          {rows.map((row, i) => (
            <div key={i} className={`rp-diff-row ${row.type}`}>
              <div className="rp-diff-cell">{row.a ?? ''}</div>
              <div className="rp-diff-cell">{row.b ?? ''}</div>
            </div>
          ))}
        </div>
      )}
      <div className="rp-footbar">
        <span className="rp-muted">
          {onlyA === 0 && onlyB === 0 ? 'Texts identical' : `${onlyA} line${onlyA === 1 ? '' : 's'} differ in A · ${onlyB} in B`}
        </span>
      </div>
    </>
  );
}

// ---------------------------------------------------------- Disclosure tab

function DisclosureTabView({
  entries,
  chainOk,
  onOpenDisclosure,
}: {
  entries: DisclosureEntry[];
  chainOk: boolean | null;
  onOpenDisclosure?: () => void;
}) {
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const shown = [...entries]
    .reverse()
    .filter((e) => !q || `${e.actor} ${e.kind} ${e.summary}`.toLowerCase().includes(q))
    .slice(0, 100);
  return (
    <>
      <div className="rp-disc-head">
        <h3>Disclosure · {entries.length}</h3>
        <span className={`rp-chain${chainOk === false ? ' bad' : ''}`} title="Append-only hash-chained log">
          <ShieldCheck size={13} aria-hidden />
          {chainOk === null ? 'checking…' : chainOk ? 'chain verified' : 'CHAIN BROKEN'}
        </span>
      </div>
      <input
        className="rp-filter"
        aria-label="Filter disclosure entries"
        placeholder="Filter…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="rp-scroll" style={{ padding: '4px 0 10px' }}>
        {shown.length === 0 && <p className="rp-muted" style={{ padding: '8px 14px' }}>No entries{filter ? ' match the filter' : ' yet'}.</p>}
        {shown.map((e) => (
          <div key={e.seq} className="rp-entry">
            <div className="rp-entry-meta">
              <span className={`rp-actor ${e.actor}`}>{e.actor}</span>
              <span className="rp-kind">{e.kind}</span>
              <span>{e.ts.slice(5, 16).replace('T', ' ')}</span>
              <span className="rp-hash">#{e.seq} · {e.hash.slice(0, 8)}</span>
            </div>
            {e.summary}
          </div>
        ))}
        {onOpenDisclosure && (
          <p style={{ padding: '10px 14px 0', margin: 0 }}>
            <button className="rp-link" onClick={onOpenDisclosure}>
              Open full log
            </button>
          </p>
        )}
      </div>
    </>
  );
}
