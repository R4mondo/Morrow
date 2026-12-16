// Whoop Whoop M1 ① — right rail: resident AI + tab system.
//
// M0 locks this implements (briefs/57 §2.5/§7, briefs/58 M0):
//   - No AI Insight nav screen; the assistant lives in the right rail.
//   - Default tab is the Insight thread: today's three questions first
//     (rule-derived from vault data, source labelled on the card), then chat.
//   - "+" opens more tabs: extra AI threads, Notes, Compare, Disclosure.
//     Tabs close / switch / rename (double-click). Only tab structure,
//     document ids and composer drafts persist in localStorage — note
//     text, compare texts and AI threads are vault/AI content and stay
//     in memory only, re-read from the vault by id after a reload.
//   - Selected text arrives as `pendingQuote` (Select & Ask): the rail
//     switches to an AI tab and shows the quote chip above the composer.
//   - Icon-first, little text; Obsidian tab bar + Word paper/serif body.
//
// INTEGRATION (for the orchestrator wiring this into Shell.tsx — this file
// deliberately imports nothing from Shell.tsx, so there is no cycle; the
// shapes below are structurally identical to Shell's ChatMessage):
//
//   import { RightPanelTabs, RP_MAIN_AI_TAB_ID } from './rightpanel';
//
//   <RightPanelTabs
//     chat={chat}                                  // Shell state, as today
//     busy={asking}
//     aiMode={aiMode} onToggleAiMode={toggleMode}  // Demo/Local capsule
//     reminders={deriveReminders(state, today).slice(0, 3)}
//     remindersSource="rules"                      // 'model' once M2 lands
//     onReminder={(screen) => goScreen(screen)}
//     disclosureEntries={entries} chainOk={chainOk}
//     onOpenDisclosure={() => goScreen('disclosure')}
//     notesText={docText(state.docs[notesId])}
//     onSaveNote={(text) => saveTribunalNotes(text)}   // existing handler
//     compareDocs={livePages(state).map(p => ({ id: p.id,
//       title: displayTitle(p), text: docText(state.docs[p.id]) }))}
//     onOpenDoc={(id) => { const p = state.pages[id]; if (p) openDoc(p); }}
//     pendingQuote={quote} onQuoteConsumed={() => setQuote(null)}
//     onClose={() => setRightOpen(false)}
//     onAsk={async (question, ctx) => {
//       // pass the quote separately: askAi classifies it by source page
//       // before folding it into the question (never fold unclassified)
//       if (ctx.isMainThread) { ask(question, ctx.quote); return; }
//       const result = await askAi({ state, question, quote: ctx.quote, mode: aiMode, log });
//       void refreshLog();
//       return { role: 'ai', text: result.answer, result };
//     }}
//   />
//
// Thread ownership: the main Insight tab (RP_MAIN_AI_TAB_ID) displays the
// `chat` prop — Shell keeps owning/persisting it, so SuggestionBar asks and
// the legacy whoop-chat store keep working. Extra AI tabs own their thread
// inside this component (persisted with the tab structure); for those,
// onAsk must resolve with the AI message to append. Closing the main tab is
// allowed; "+" → AI chat recreates it and the shared thread reappears.
//
// Styling is self-contained: one scoped <style> block, every class prefixed
// rp-, colours from brief 57 §8.1 exposed as --rp-* variables on .rp-root
// so the shell can retheme (e.g. dark) without touching this file.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Columns2,
  FileText,
  Pencil,
  Plus,
  Quote,
  ScrollText,
  ShieldCheck,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import type { AiMode, AskResult, Reminder } from './ai';
import type { DisclosureEntry } from './disclosure';

// ---------------------------------------------------------------- types

export type RpTabKind = 'ai' | 'notes' | 'compare' | 'disclosure';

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
  /** true for the Insight tab whose thread is the `chat` prop */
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
}

export interface RpTabsState {
  tabs: RpTab[];
  activeId: string;
  /** reminder labels dismissed from the Today cards */
  dismissedReminders: string[];
}

export const RP_MAIN_AI_TAB_ID = 'ai-main';
export const RP_STORAGE_KEY = 'whoop-rightpanel-v1';

const MAX_TABS = 12;
const MAX_THREAD = 50;
const MAX_TEXT = 30_000;
const TAB_KINDS: RpTabKind[] = ['ai', 'notes', 'compare', 'disclosure'];
const KIND_LABEL: Record<RpTabKind, string> = {
  ai: 'AI',
  notes: 'Notes',
  compare: 'Compare',
  disclosure: 'Disclosure',
};

// ------------------------------------------------------- pure tab logic

export function defaultTabsState(notesSeed = ''): RpTabsState {
  return {
    tabs: [
      { id: RP_MAIN_AI_TAB_ID, kind: 'ai', title: 'Insight' },
      { id: 'notes-1', kind: 'notes', title: 'Notes', noteText: notesSeed, noteSavedText: notesSeed },
    ],
    activeId: RP_MAIN_AI_TAB_ID,
    dismissedReminders: [],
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
 * main Insight tab was closed recreates that tab (shared `chat` thread)
 * instead of a fresh extra thread. At MAX_TABS the state is returned
 * unchanged — the "+" menu disables itself there too.
 */
export function addTab(state: RpTabsState, kind: RpTabKind, seed: Partial<RpTab> = {}): RpTabsState {
  if (state.tabs.length >= MAX_TABS) return state;
  if (kind === 'ai' && !state.tabs.some((t) => t.id === RP_MAIN_AI_TAB_ID)) {
    const tab: RpTab = { id: RP_MAIN_AI_TAB_ID, kind: 'ai', title: 'Insight', ...seed };
    return { ...state, tabs: [...state.tabs, tab], activeId: tab.id };
  }
  const tab: RpTab = {
    id: nextTabId(state, kind),
    kind,
    title: titleForKind(state, kind),
    ...(kind === 'ai' ? { thread: [] } : {}),
    ...(kind === 'notes' ? { noteText: '', noteSavedText: '' } : {}),
    ...(kind === 'compare' ? { compareAText: '', compareBText: '' } : {}),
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

/** today's questions: at most three, dismissed ones gone, order kept */
export function topReminders(reminders: Reminder[], dismissed: string[], limit = 3): Reminder[] {
  const gone = new Set(dismissed);
  return reminders.filter((r) => !gone.has(r.label)).slice(0, limit);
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

// ------------------------------------------------------------ persistence

const clipText = (v: unknown): string | undefined =>
  typeof v === 'string' ? v.slice(0, MAX_TEXT) : undefined;

function sanitizeTab(raw: unknown): RpTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (!TAB_KINDS.includes(r.kind as RpTabKind)) return null;
  const tab: RpTab = {
    id: r.id,
    kind: r.kind as RpTabKind,
    title: typeof r.title === 'string' && r.title.trim() ? r.title.slice(0, 40) : KIND_LABEL[r.kind as RpTabKind],
  };
  // content fields (thread, noteText, compare texts) are deliberately
  // not read back from storage: vault/AI plaintext does not belong in
  // localStorage. Legacy values are dropped here and overwritten on the
  // next persist. AI tabs start with an empty in-memory thread.
  if (tab.kind === 'ai' && tab.id !== RP_MAIN_AI_TAB_ID) tab.thread = [];
  tab.draft = clipText(r.draft);
  tab.compareAId = typeof r.compareAId === 'string' ? r.compareAId : undefined;
  tab.compareBId = typeof r.compareBId === 'string' ? r.compareBId : undefined;
  return tab;
}

export function serializeTabsState(state: RpTabsState): string {
  // Persist tab metadata, document ids and composer drafts only. Note
  // text, compare texts and AI threads are vault/AI plaintext: they live
  // in memory and are re-read from the vault (by id) after a reload, so
  // they never land in localStorage outside the vault's own storage.
  return JSON.stringify({
    tabs: state.tabs.slice(0, MAX_TABS).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      draft: t.draft?.slice(0, MAX_TEXT),
      compareAId: t.compareAId,
      compareBId: t.compareBId,
    })),
    activeId: state.activeId,
    dismissedReminders: state.dismissedReminders.slice(-30),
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
    const activeId =
      typeof parsed.activeId === 'string' && tabs.some((t) => t.id === parsed.activeId)
        ? parsed.activeId
        : tabs[0]!.id;
    const dismissedReminders = Array.isArray(parsed.dismissedReminders)
      ? parsed.dismissedReminders.filter((x): x is string => typeof x === 'string').slice(-30)
      : [];
    return { tabs, activeId, dismissedReminders };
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
  /** main Insight thread, owned by the shell */
  chat: RpChatMessage[];
  busy?: boolean;
  aiMode: AiMode;
  onToggleAiMode?: () => void;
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
  /** seeds the first Notes tab (e.g. Tribunal Notes text from the vault) */
  notesText?: string;
  onSaveNote?: (text: string, tab: RpTab) => void;
  compareDocs?: RpCompareDoc[];
  onOpenDoc?: (pageId: string) => void;
  /** Select & Ask: set to a passage to open the rail on an AI tab with it */
  pendingQuote?: RpQuote | null;
  onQuoteConsumed?: () => void;
  onClose?: () => void;
  storageKey?: string;
  className?: string;
}

// -------------------------------------------------------------------- css

const RP_CSS = `
.rp-root{--rp-bg:#f5f5f3;--rp-paper:#fff;--rp-ink:#202124;--rp-muted:#65686d;--rp-line:#e5e5e2;
  --rp-navy:#25466a;--rp-tint:#eaf0f6;--rp-amber:#946112;--rp-amber-bg:#fdf3d7;--rp-red:#8c1d12;
  --rp-red-bg:#fbe3e0;--rp-green-bg:#e2f2e4;--rp-serif:Georgia,'Source Serif 4','Times New Roman',serif;
  display:flex;flex-direction:column;height:100%;min-height:0;background:var(--rp-bg);color:var(--rp-ink);
  font:13px/1.5 Inter,system-ui,-apple-system,sans-serif;box-sizing:border-box}
.rp-root *{box-sizing:border-box}
.rp-root button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0}
.rp-root button:disabled{cursor:default;opacity:.45}
.rp-tabbar{display:flex;align-items:center;gap:2px;padding:6px 6px 0;border-bottom:1px solid var(--rp-line);position:relative}
.rp-tabs{display:flex;gap:2px;overflow-x:auto;flex:1;min-width:0;scrollbar-width:none}
.rp-tabs::-webkit-scrollbar{display:none}
.rp-tab{display:flex;align-items:center;gap:5px;padding:5px 7px 6px;border:1px solid transparent;border-bottom:0;
  border-radius:7px 7px 0 0;color:var(--rp-muted);white-space:nowrap;flex:none;max-width:150px}
.rp-tab:hover{color:var(--rp-ink)}
.rp-tab.on{background:var(--rp-paper);border-color:var(--rp-line);color:var(--rp-ink);font-weight:600;
  box-shadow:0 1px 0 var(--rp-paper)}
.rp-tab-title{overflow:hidden;text-overflow:ellipsis}
.rp-tab-x{display:flex;border-radius:4px;padding:1px;color:var(--rp-muted);opacity:0}
.rp-tab:hover .rp-tab-x,.rp-tab.on .rp-tab-x{opacity:1}
.rp-tab-x:hover{background:var(--rp-tint);color:var(--rp-ink)}
.rp-tab-rename{font:inherit;width:90px;border:1px solid var(--rp-navy);border-radius:4px;padding:1px 4px;outline:none}
.rp-icon-btn{display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:7px;
  color:var(--rp-muted);flex:none}
.rp-icon-btn:hover{background:var(--rp-tint);color:var(--rp-ink)}
.rp-icon-btn.on{background:var(--rp-tint);color:var(--rp-navy)}
.rp-menu-backdrop{position:fixed;inset:0;z-index:40}
.rp-menu{position:absolute;top:38px;right:34px;z-index:41;background:var(--rp-paper);border:1px solid var(--rp-line);
  border-radius:10px;box-shadow:0 8px 28px rgba(32,33,36,.14);padding:5px;min-width:196px}
.rp-menu button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;padding:7px 9px;border-radius:7px}
.rp-menu button:hover:not(:disabled){background:var(--rp-tint)}
.rp-menu small{display:block;color:var(--rp-muted);font-size:11px}
.rp-body{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--rp-paper)}
.rp-scroll{flex:1;overflow-y:auto;padding:14px 14px 8px;min-height:0}
.rp-muted{color:var(--rp-muted);font-size:12.5px}
.rp-today-head{display:flex;align-items:baseline;gap:7px;margin:2px 0 8px}
.rp-today-head h3{font-size:13px;margin:0;font-weight:650}
.rp-source-tag{font-size:10.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--rp-amber);
  background:var(--rp-amber-bg);border-radius:999px;padding:1px 7px}
.rp-source-tag.model{color:var(--rp-navy);background:var(--rp-tint)}
.rp-card{border:1px solid var(--rp-line);border-left:3px solid var(--rp-amber);border-radius:8px;
  padding:9px 11px;margin:0 0 8px;display:flex;gap:6px;align-items:flex-start;background:var(--rp-paper)}
.rp-card-label{flex:1;text-align:left;font-size:13.5px;line-height:1.45}
.rp-card-label:hover{color:var(--rp-navy)}
.rp-msg{margin:0 0 14px}
.rp-msg-user{margin-left:36px;background:var(--rp-tint);border-radius:12px 12px 3px 12px;padding:8px 12px;
  font-size:13.5px;white-space:pre-wrap;word-break:break-word}
.rp-msg-ai .rp-answer{font-family:var(--rp-serif);font-size:14.5px;line-height:1.65;margin:0;white-space:pre-wrap;word-break:break-word}
.rp-sources{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
.rp-source{font-size:11.5px;color:var(--rp-navy);background:var(--rp-tint);border-radius:999px;padding:2px 8px;
  max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-source:hover{text-decoration:underline}
.rp-provenance{color:var(--rp-muted);font-size:11.5px;margin:6px 0 0}
.rp-provenance.bad{color:var(--rp-red)}
.rp-composer{border-top:1px solid var(--rp-line);padding:10px 12px;background:var(--rp-paper)}
.rp-quote{display:flex;gap:7px;align-items:flex-start;background:var(--rp-amber-bg);border-radius:8px;
  padding:7px 9px;margin-bottom:8px;font-size:12.5px}
.rp-quote-text{flex:1;font-family:var(--rp-serif);font-style:italic;display:-webkit-box;-webkit-line-clamp:3;
  -webkit-box-orient:vertical;overflow:hidden}
.rp-quote-src{color:var(--rp-amber);font-style:normal;font-family:inherit;font-size:11px;display:block}
.rp-ask-row{display:flex;gap:7px;align-items:flex-end}
.rp-ask-input{flex:1;font:inherit;font-size:13.5px;border:1px solid var(--rp-line);border-radius:10px;
  padding:8px 11px;resize:none;outline:none;max-height:120px;background:var(--rp-paper);color:var(--rp-ink)}
.rp-ask-input:focus{border-color:var(--rp-navy)}
.rp-send{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:50%;
  background:var(--rp-navy);color:#fff;flex:none}
.rp-send:disabled{background:var(--rp-line);color:var(--rp-muted);opacity:1}
.rp-composer-foot{display:flex;align-items:center;gap:8px;margin-top:7px}
.rp-mode{font-size:11.5px;border:1px solid var(--rp-line);border-radius:999px;padding:2px 9px;color:var(--rp-muted)}
.rp-mode:hover{color:var(--rp-navy);border-color:var(--rp-navy)}
.rp-notes{flex:1;width:100%;border:0;outline:none;resize:none;padding:16px;font-family:var(--rp-serif);
  font-size:15px;line-height:1.65;background:var(--rp-paper);color:var(--rp-ink);min-height:0}
.rp-footbar{display:flex;align-items:center;gap:9px;border-top:1px solid var(--rp-line);padding:8px 12px}
.rp-save{display:flex;align-items:center;gap:5px;background:var(--rp-navy);color:#fff;border-radius:8px;
  padding:5px 12px;font-size:12.5px;font-weight:600}
.rp-save:disabled{background:var(--rp-line);color:var(--rp-muted);opacity:1}
.rp-dirty{width:7px;height:7px;border-radius:50%;background:var(--rp-amber);flex:none}
.rp-compare-head{display:grid;grid-template-columns:1fr 1fr auto;gap:7px;padding:10px 12px;border-bottom:1px solid var(--rp-line);align-items:center}
.rp-compare-side{display:flex;gap:4px;align-items:center;min-width:0}
.rp-select{flex:1;min-width:0;font:inherit;font-size:12.5px;border:1px solid var(--rp-line);border-radius:7px;
  padding:5px 7px;background:var(--rp-paper);color:var(--rp-ink);outline:none}
.rp-diff{flex:1;overflow:auto;min-height:0;font-family:var(--rp-serif);font-size:13px;line-height:1.55}
.rp-diff-row{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #f2f2ef}
.rp-diff-cell{padding:3px 10px;white-space:pre-wrap;word-break:break-word;min-height:22px}
.rp-diff-cell:first-child{border-right:1px solid var(--rp-line)}
.rp-diff-row.del .rp-diff-cell:first-child,.rp-diff-row.change .rp-diff-cell:first-child{background:var(--rp-red-bg)}
.rp-diff-row.add .rp-diff-cell:last-child,.rp-diff-row.change .rp-diff-cell:last-child{background:var(--rp-green-bg)}
.rp-compare-edit{display:grid;grid-template-columns:1fr 1fr;flex:1;min-height:0}
.rp-compare-edit textarea{border:0;outline:none;resize:none;padding:12px;font-family:var(--rp-serif);
  font-size:13.5px;line-height:1.6;background:var(--rp-paper);color:var(--rp-ink);min-height:0}
.rp-compare-edit textarea:first-child{border-right:1px solid var(--rp-line)}
.rp-disc-head{display:flex;align-items:center;gap:7px;padding:11px 14px 4px}
.rp-disc-head h3{font-size:13px;margin:0;font-weight:650;flex:1}
.rp-chain{display:flex;align-items:center;gap:4px;font-size:11.5px;color:var(--rp-muted)}
.rp-chain.bad{color:var(--rp-red);font-weight:650}
.rp-filter{margin:8px 14px 4px;font:inherit;font-size:12.5px;border:1px solid var(--rp-line);border-radius:8px;
  padding:6px 10px;outline:none;background:var(--rp-paper);color:var(--rp-ink)}
.rp-filter:focus{border-color:var(--rp-navy)}
.rp-entry{padding:8px 14px;border-bottom:1px solid #f2f2ef;font-size:12.5px;line-height:1.5}
.rp-entry-meta{display:flex;gap:7px;align-items:center;color:var(--rp-muted);font-size:11px;margin-bottom:2px}
.rp-actor{border-radius:999px;padding:0 7px;background:var(--rp-tint);color:var(--rp-navy);font-weight:600}
.rp-actor.user{background:#eceae4;color:var(--rp-ink)}
.rp-kind{font-family:ui-monospace,Menlo,monospace}
.rp-hash{margin-left:auto;font-family:ui-monospace,Menlo,monospace}
.rp-link{color:var(--rp-navy);font-size:12.5px}
.rp-link:hover{text-decoration:underline}
`;

// ---------------------------------------------------------------- component

const KIND_ICON: Record<RpTabKind, typeof Sparkles> = {
  ai: Sparkles,
  notes: StickyNote,
  compare: Columns2,
  disclosure: ScrollText,
};

const MENU: { kind: RpTabKind; label: string; hint: string }[] = [
  { kind: 'ai', label: 'AI chat', hint: 'Separate thread' },
  { kind: 'notes', label: 'Notes', hint: 'Private note' },
  { kind: 'compare', label: 'Compare', hint: 'Two texts side by side' },
  { kind: 'disclosure', label: 'Disclosure', hint: 'AI use log' },
];

export function RightPanelTabs(props: RightPanelTabsProps) {
  const {
    chat,
    busy = false,
    aiMode,
    onToggleAiMode,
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
    storageKey = RP_STORAGE_KEY,
    className,
  } = props;

  const [state, setState] = useState<RpTabsState>(() => {
    try {
      const restored = parseTabsState(localStorage.getItem(storageKey));
      if (!restored) return defaultTabsState(notesText);
      // note text is not persisted; the first Notes tab re-seeds from
      // the vault text the shell hands in
      let seeded = false;
      return {
        ...restored,
        tabs: restored.tabs.map((t) => {
          if (t.kind === 'notes' && !seeded) {
            seeded = true;
            return { ...t, noteText: notesText, noteSavedText: notesText };
          }
          return t.kind === 'notes' ? { ...t, noteText: '', noteSavedText: '' } : t;
        }),
      };
    } catch {
      return defaultTabsState(notesText);
    }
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

  const submitAsk = async (tab: RpTab, question: string) => {
    const q = question.trim();
    const ctxQuote = quote ?? undefined;
    if (!q && !ctxQuote) return; // quote-only ask is valid (composeAskQuestion)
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
    } catch (error) {
      if (!isMain) {
        setState((s) =>
          withThreadMessage(s, tab.id, {
            role: 'ai',
            text: `Could not ask: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      }
    } finally {
      setBusyTabs((prev) => {
        const next = new Set(prev);
        next.delete(tab.id);
        return next;
      });
    }
  };

  return (
    <aside className={`rp-root${className ? ` ${className}` : ''}`} aria-label="Assistant panel">
      <style>{RP_CSS}</style>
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
            onToggleAiMode={onToggleAiMode}
            reminders={topReminders(reminders, state.dismissedReminders)}
            remindersSource={remindersSource}
            showReminders={active.id === RP_MAIN_AI_TAB_ID || (active.thread ?? []).length === 0}
            onReminder={onReminder}
            onDismissReminder={(label) => setState((s) => dismissReminder(s, label))}
            quote={quote}
            onRemoveQuote={consumeQuote}
            onOpenDoc={onOpenDoc}
            onDraft={(draft) => setState((s) => updateTab(s, active.id, { draft }))}
            onSubmit={(q) => void submitAsk(active, q)}
          />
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

function AiTabView({
  tab,
  messages,
  busy,
  aiMode,
  onToggleAiMode,
  reminders,
  remindersSource,
  showReminders,
  onReminder,
  onDismissReminder,
  quote,
  onRemoveQuote,
  onOpenDoc,
  onDraft,
  onSubmit,
}: {
  tab: RpTab;
  messages: RpChatMessage[];
  busy: boolean;
  aiMode: AiMode;
  onToggleAiMode?: () => void;
  reminders: Reminder[];
  remindersSource: 'rules' | 'model';
  showReminders: boolean;
  onReminder?: (screen: Reminder['screen']) => void;
  onDismissReminder: (label: string) => void;
  quote: RpQuote | null;
  onRemoveQuote: () => void;
  onOpenDoc?: (pageId: string) => void;
  onDraft: (draft: string) => void;
  onSubmit: (question: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draft = tab.draft ?? '';

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy]);

  useEffect(() => {
    if (quote) inputRef.current?.focus();
  }, [quote]);

  const submit = () => {
    if ((!draft.trim() && !quote) || busy) return;
    onSubmit(draft);
  };

  return (
    <>
      <div className="rp-scroll" ref={scrollRef}>
        {showReminders && reminders.length > 0 && (
          <section aria-label="Today">
            <div className="rp-today-head">
              <h3>Today · {reminders.length} to review</h3>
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
            {reminders.map((r) => (
              <div key={r.label} className="rp-card">
                <button
                  className="rp-card-label"
                  title="Open the related screen"
                  onClick={() => onReminder?.(r.screen)}
                >
                  {r.label}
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
          </section>
        )}
        {messages.length === 0 && !showReminders && <p className="rp-muted">Ask about this case.</p>}
        {messages.length === 0 && showReminders && reminders.length === 0 && (
          <p className="rp-muted">Nothing needs attention. Ask about this case.</p>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="rp-msg rp-msg-user">
              {m.text}
            </div>
          ) : (
            <div key={i} className="rp-msg rp-msg-ai">
              <p className="rp-answer">{m.text}</p>
              {m.result && m.result.sources.length > 0 && (
                <div className="rp-sources">
                  {m.result.sources.map((s, n) => (
                    <button
                      key={`${s.pageId}-${n}`}
                      className="rp-source"
                      title={`${s.title} · ${s.anchor} — open source`}
                      onClick={() => onOpenDoc?.(s.pageId)}
                    >
                      [{n + 1}] {s.title}
                      {s.anchor !== 'properties' && ` · ${s.anchor}`}
                    </button>
                  ))}
                </div>
              )}
              {m.result && (
                <p
                  className={`rp-provenance${
                    m.result.status === 'blocked' || m.result.status === 'unavailable' ? ' bad' : ''
                  }`}
                >
                  {m.result.provenance}
                </p>
              )}
            </div>
          ),
        )}
        {busy && <p className="rp-muted">Asking…</p>}
      </div>
      <div className="rp-composer">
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
        <div className="rp-ask-row">
          <textarea
            ref={inputRef}
            className="rp-ask-input"
            aria-label="Ask the vault"
            placeholder={quote ? 'Ask about this passage…' : 'Ask about this case…'}
            rows={1}
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button className="rp-send" aria-label="Ask" title="Ask (Enter)" disabled={(!draft.trim() && !quote) || busy} onClick={submit}>
            <ArrowUp size={16} aria-hidden />
          </button>
        </div>
        <div className="rp-composer-foot">
          <button
            className="rp-mode"
            title={
              aiMode === 'demo'
                ? 'Demo: cloud endpoint, synthetic data only. Click for Local.'
                : 'Local: Ollama on this machine, nothing leaves it. Click for Demo.'
            }
            onClick={onToggleAiMode}
            disabled={!onToggleAiMode}
          >
            {aiMode === 'demo' ? 'Demo · synthetic' : 'Local · Ollama'}
          </button>
          <span className="rp-muted">Answers cite sources · logged to Disclosure</span>
        </div>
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
        placeholder="Notes for the tribunal…"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (dirty && canSave) onSave();
          }
        }}
      />
      <div className="rp-footbar">
        {dirty && <span className="rp-dirty" title="Unsaved changes" />}
        <span className="rp-muted">{dirty ? 'Unsaved' : 'Saved in vault'} · {words} words</span>
        <span style={{ flex: 1 }} />
        <button className="rp-save" disabled={!dirty || !canSave} title={canSave ? 'Save to vault (⌘S)' : 'No save handler wired'} onClick={onSave}>
          <Check size={13} aria-hidden /> Save
        </button>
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
