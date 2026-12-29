// the conversation with the assistant: one at a time, kept in this computer's app data between restarts,
// one for each vault, never in the vault itself.
//
// 2026-12-21 (kimi26) P0-1: this channel is an egress door at the shell
// right rail's口径 (see egress.ts). Every model turn is level-gated
// before assembly (L3 never remote, real L2 withheld remotely,
// synthetic only whole-vault, loopback local), bound to the endpoint
// the history was built against, and recorded in the disclosure log
// intent-first: if the intent line cannot be written, no turn is sent.
import { useSyncExternalStore } from 'react';
import { displayTitle } from '../../core/model';
import type { Snapshot } from '../../core/model';
import { questionLevel, vaultIsSynthetic } from '../../shell/ai';
import { disclosureLogForSession } from '../../shell/disclosure';
import { claimLegacyEntry, legacyVaultScope, vaultScope } from '../../shell/vaultSettings';
import { commitEditors } from '../editor/commits';
import { desktop } from '../platform/desktop';
import { getPreferences } from '../platform/preferences';
import { activeRoute } from '../router';
import { getSession, getState } from '../workspace';
import {
  assistantLocality,
  contentLevel,
  endpointHost,
  endpointKey,
  highestLevel,
  historyUsable,
  pageModelLevel,
  pageVisibleToModel,
  remoteAllowed,
  withheldText,
} from './egress';
import type { DataLevel } from './egress';
import { assistantRules } from './rules';
import { getAttachedSelection, SELECTION_TOOL, selectionContext, selectionLevel } from './selection';
import { pageReadBy, runTool, TOOL_SPECS } from './tools';
import { picturesOn } from './vision';
import type { AssistantImage } from '../platform/desktop';
import type { AppliedChange, Proposal, ToolCall } from './tools';
import { t } from '../i18n';
import type { TranslationKey } from '../i18n';

// how many rounds of tools one message may take before the assistant has to stop and answer
const MAX_STEPS = 16;

export type ChatItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'note'; id: string; text: string; tone: 'info' | 'error' }
  | {
      kind: 'tool';
      id: string;
      name: string;
      label: string;
      status: 'running' | 'done' | 'failed' | 'waiting' | 'declined' | 'undone';
      proposal?: Proposal;
      applied?: AppliedChange;
    };

interface ChatState {
  items: ChatItem[];
  busy: boolean;
}

type ToolResult = {
  id: string;
  content: string;
  isError: boolean;
  /** classification inside content; absent in pre-fix saves = unbound, treated as L3 */
  level?: DataLevel;
  withheldLevel?: DataLevel;
};
type TurnInput =
  | { kind: 'user'; text: string; images?: AssistantImage[] }
  | { kind: 'tools'; results: ToolResult[]; text?: string; images?: AssistantImage[] };

const SAVE_KEY = 'morrow.assistantChat';
// past this the provider's side of the conversation is let go, the messages still show
const MAX_SAVED = 2_000_000;
// what a tool call that never finished answers, when morrow closed while it ran or waited
const CLOSED_RESULT = 'Morrow was closed before this finished, so it did not happen.';

interface Saved {
  items: ChatItem[];
  history: unknown[];
  owed: ToolResult[];
  /** pre-fix binding (provider only): read for migration, never trusted */
  provider?: string | null;
  /** endpointKey the history was built against; null/absent = unbound */
  endpoint?: string | null;
  /** highest level known inside history+owed; null/absent = unbound */
  historyLevel?: DataLevel | null;
  // the pictures already sent in this conversation, each goes once
  pictures?: string[];
}

// one saved conversation for each vault, pages and their ids belong to it
function saveKey(): string | null {
  try {
    const location = getSession().location;
    // S10: no legacy global fallback — the old unscoped conversation
    // (which could belong to any vault) is removed, never restored
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      // storage unavailable: nothing to remove
    }
    // patrol 1322 P1: unlocated vaults share one scope and the key
    // carried the raw path; hash the scope like vaultSettings, and
    // an unlocated chat does not persist across vaults at all
    if (!location) return null;
    return `${SAVE_KEY}:${vaultScope(location)}`;
  } catch {
    return null;
  }
}

// patrol 1712: the pre-widening 32-bit scope's key, read-only
// migration fallback; writes and clears cover both keys so a
// cleared conversation cannot resurrect from the legacy copy
function legacySaveKey(): string | null {
  try {
    const location = getSession().location;
    if (!location) return null;
    return `${SAVE_KEY}:${legacyVaultScope(location)}`;
  } catch {
    return null;
  }
}

function restore(): Saved {
  const empty: Saved = { items: [], history: [], owed: [], endpoint: null, historyLevel: null };
  const key = saveKey();
  if (!key) return empty;
  try {
    // patrol 1722: claim the legacy entry into the wide key and
    // delete it — a colliding vault must not restore this chat
    const raw = JSON.parse(claimLegacyEntry(localStorage, key, legacySaveKey()) ?? 'null') as
      | Partial<Saved>
      | null;
    if (!raw || !Array.isArray(raw.items)) return empty;
    const items = raw.items
      .filter((item): item is ChatItem => typeof item?.id === 'string' && typeof item.kind === 'string')
      .map((item): ChatItem => {
        if (item.kind !== 'tool') return item;
        // a change can only be applied or undone in the session that proposed it
        const { applied: _applied, ...rest } = item;
        const status = rest.status === 'waiting' || rest.status === 'running' ? 'declined' : rest.status;
        const proposal = rest.proposal
          ? {
              ...rest.proposal,
              apply: () => Promise.reject(new Error(CLOSED_RESULT)),
            }
          : undefined;
        return { ...rest, status, ...(proposal ? { proposal } : {}) };
      });
    return {
      items,
      history: Array.isArray(raw.history) ? raw.history : [],
      owed: Array.isArray(raw.owed) ? raw.owed : [],
      provider: typeof raw.provider === 'string' ? raw.provider : null,
      endpoint: typeof raw.endpoint === 'string' ? raw.endpoint : null,
      historyLevel:
        raw.historyLevel === 'L0' ||
        raw.historyLevel === 'L1' ||
        raw.historyLevel === 'L2' ||
        raw.historyLevel === 'L3'
          ? raw.historyLevel
          : null,
      pictures: Array.isArray(raw.pictures)
        ? raw.pictures.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return empty;
  }
}

function save(): void {
  const key = saveKey();
  if (!key) return;
  try {
    if (state.items.length === 0 && history.length === 0) {
      localStorage.removeItem(key);
      const legacyKey = legacySaveKey();
      if (legacyKey) localStorage.removeItem(legacyKey);
      return;
    }
    // functions, like a proposal's apply, are left out by json
    let saved = JSON.stringify({
      items: state.items,
      history,
      owed,
      endpoint: boundEndpoint,
      historyLevel,
      pictures: [...pictures],
    } satisfies Saved);
    if (saved.length > MAX_SAVED)
      saved = JSON.stringify({
        items: state.items,
        history: [],
        owed: [],
        endpoint: null,
        historyLevel: null,
      } satisfies Saved);
    localStorage.setItem(key, saved);
    // patrol 1722: a wide write also retires any legacy copy
    const legacyKey = legacySaveKey();
    if (legacyKey) localStorage.removeItem(legacyKey);
  } catch {
    // a conversation that is not kept only means starting a new one next time
  }
}

const saved = restore();
let state: ChatState = { items: saved.items, busy: false };
// the conversation as the provider keeps it, sent back unchanged each turn
let history: unknown[] = saved.history;
// results owed for tool calls that have not reached the provider yet, because the turn was stopped,
// failed or morrow closed. they go out before the next message
let owed: ToolResult[] = saved.owed;
// the endpoint+level binding of history/owed (P0-1): history is only
// ever resent to the endpoint it was built against, at a level that
// endpoint may receive; pre-fix saves are unbound and get cleared
let boundEndpoint: string | null = saved.endpoint ?? null;
let historyLevel: DataLevel | null = saved.historyLevel ?? null;
let pictures = new Set<string>(saved.pictures ?? []);
let currentTurn: string | null = null;
let stopped = false;
const approvals = new Map<string, (approved: boolean) => void>();
const listeners = new Set<() => void>();
let counter = 0;
const nextId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`;

function set(next: Partial<ChatState>): void {
  state = { ...state, ...next };
  save();
  for (const listener of listeners) listener();
}

const push = (item: ChatItem) => set({ items: [...state.items, item] });
const update = (id: string, patch: Partial<ChatItem>) =>
  set({ items: state.items.map((item) => (item.id === id ? ({ ...item, ...patch } as ChatItem) : item)) });

export function useChat(): ChatState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

export function newChat(): void {
  stopTurn();
  history = [];
  owed = [];
  boundEndpoint = null;
  historyLevel = null;
  pictures = new Set();
  set({ items: [], busy: false });
}

export function stopTurn(): void {
  if (!state.busy) return;
  stopped = true;
  if (currentTurn) void desktop?.assistant?.cancel(currentTurn);
  for (const resolve of approvals.values()) resolve(false);
  approvals.clear();
}

// patrol 1532 V1: vault switching stops the turn and waits for it
// to settle (bounded — the IO seal in switchVault covers a turn
// that outlives the wait) so its late writes/disclosure lines do
// not race the select/reload window
export async function stopTurnAndWait(timeoutMs = 10_000): Promise<void> {
  stopTurn();
  const deadline = Date.now() + timeoutMs;
  while (state.busy && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
}

export function answerProposal(itemId: string, approved: boolean): void {
  approvals.get(itemId)?.(approved);
  approvals.delete(itemId);
}

export function undoChange(itemId: string): void {
  const item = state.items.find((entry) => entry.id === itemId);
  if (item?.kind !== 'tool' || !item.applied) return;
  commitEditors();
  item.applied.undo();
  update(itemId, { status: 'undone' });
}

const LABELS: Record<string, TranslationKey> = {
  search_pages: 'assistant.searchedPages',
  list_pages: 'assistant.lookedThroughPages',
  read_page: 'assistant.read',
  current_page: 'assistant.checkedOpenPage',
  todays_note: 'assistant.foundToday',
  open_page: 'assistant.opened',
};

function labelOf(call: ToolCall): string {
  const key = LABELS[call.name];
  const label = key ? t(key) : call.name;
  const subject = call.input.query ?? call.input.page ?? call.input.parent;
  return typeof subject === 'string' && subject ? `${label} “${titleFor(subject)}”` : label;
}

const titleFor = (reference: string) => {
  const found = getState().pages[reference];
  return found ? displayTitle(found) : reference;
};

// a line telling the assistant which page you are looking at, so "this page" means something.
// P0-1: the open page's title/id and the highlighted text are material
// at their page's level — withheld whole from a model that may not see
// the page, and reported back so the user and the log know.
function withContext(
  text: string,
  remote: boolean,
): { text: string; level: DataLevel; withheld: string[] } {
  const state = getState();
  const unreadable = getSession().unreadable;
  const route = activeRoute();
  const open = route.name === 'page' ? state.pages[route.id] : undefined;
  const withheld: string[] = [];
  const levels: DataLevel[] = [];
  let page = '';
  if (open) {
    if (pageVisibleToModel(open, state, unreadable, remote)) {
      page = `\n\n(The page open in Morrow right now is "${displayTitle(open)}", id ${open.id}.)`;
      levels.push(pageModelLevel(open, state, unreadable) ?? 'L3');
    } else {
      withheld.push(`open page (${pageModelLevel(open, state, unreadable) ?? 'locked'})`);
    }
  }
  const highlighted = selectionContext(remote);
  if (highlighted) levels.push(selectionLevel() ?? 'L3');
  else if (getAttachedSelection())
    withheld.push(`highlighted text (${selectionLevel() ?? 'locked'})`);
  return {
    text: `${text}${page}${highlighted ? `\n\n${highlighted}` : ''}`,
    level: levels.length ? highestLevel(levels) : 'L0',
    withheld,
  };
}

// the pictures on pages not sent yet in this conversation, with a line saying where they are from
async function picturesFrom(
  pageIds: string[],
  remote: boolean,
): Promise<{ ids: string[]; images: AssistantImage[]; note: string; level: DataLevel } | null> {
  const ids: string[] = [];
  const images: AssistantImage[] = [];
  const titles: string[] = [];
  const levels: DataLevel[] = [];
  for (const pageId of new Set(pageIds)) {
    const found = await picturesOn(pageId, new Set([...pictures, ...ids]), remote);
    if (found.images.length === 0) continue;
    ids.push(...found.ids);
    images.push(...found.images);
    const page = getState().pages[pageId];
    titles.push(page ? `"${displayTitle(page)}"` : pageId);
    levels.push(
      page ? (pageModelLevel(page, getState(), getSession().unreadable) ?? 'L3') : 'L3',
    );
  }
  if (images.length === 0) return null;
  return {
    ids,
    images,
    level: highestLevel(levels),
    note: `\n\n(Attached ${images.length === 1 ? 'is the picture' : `are the ${images.length} pictures`} on ${titles.join(', ')}, in the order they are on the page.)`,
  };
}

// the tool for changing highlighted text is only there while something
// is highlighted AND visible to this model (P0-1)
const toolsNow = (remote: boolean) =>
  selectionContext(remote) ? [...TOOL_SPECS, SELECTION_TOOL] : TOOL_SPECS;

async function handleCall(
  call: ToolCall,
  remote: boolean,
  pageHistory: readonly Snapshot[] | null,
): Promise<ToolResult> {
  const itemId = nextId();
  const outcome = runTool(call, { remote, history: pageHistory });
  if (outcome.kind === 'result') {
    push({
      kind: 'tool',
      id: itemId,
      name: call.name,
      label: labelOf(call),
      status: outcome.isError ? 'failed' : 'done',
    });
    return {
      id: call.id,
      content: outcome.content,
      isError: outcome.isError ?? false,
      level: outcome.level,
      ...(outcome.withheldLevel ? { withheldLevel: outcome.withheldLevel } : {}),
    };
  }
  const { proposal } = outcome;
  const ask = getPreferences().assistantAsk;
  push({
    kind: 'tool',
    id: itemId,
    name: call.name,
    label: proposal.title,
    status: ask ? 'waiting' : 'running',
    proposal,
  });
  const approved = ask ? await new Promise<boolean>((resolve) => approvals.set(itemId, resolve)) : true;
  if (!approved) {
    update(itemId, { status: 'declined' });
    return {
      id: call.id,
      content: stopped ? 'Stopped by the user.' : 'The user declined this change.',
      isError: true,
      level: 'L0',
    };
  }
  try {
    commitEditors();
    const applied = await proposal.apply();
    update(itemId, { status: 'done', applied });
    return { id: call.id, content: applied.message, isError: false, level: proposal.level };
  } catch (error) {
    update(itemId, { status: 'failed' });
    // apply errors are unprovenanced text: levelled L3 so the remote
    // gate replaces them with generic withheld text before sending
    return {
      id: call.id,
      content: error instanceof Error ? error.message : String(error),
      isError: true,
      level: 'L3',
    };
  }
}

const clip = (text: string, n = 120) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/**
 * Second gate for tool results about to be sent: anything whose level
 * a remote provider may not receive is replaced whole with generic
 * withheld text. Tools already filter at assembly; this catches
 * reclassification between turns, apply errors and pre-fix owed
 * results (no level = L3).
 */
function gateResults(
  results: ToolResult[],
  remote: boolean,
  pageHistory: readonly Snapshot[] | null,
): ToolResult[] {
  if (!remote) return results;
  const state = getState();
  return results.map((result) => {
    const level = contentLevel(
      state,
      result.level ?? 'L3',
      result.content,
      pageHistory,
      getSession().unreadable,
    );
    return remoteAllowed(level, state)
      ? { ...result, level }
      : { ...result, content: withheldText(level), level: 'L0' as DataLevel, withheldLevel: level };
  });
}

const resultsLevel = (results: ToolResult[]): DataLevel =>
  results.length ? highestLevel(results.map((r) => r.level ?? 'L3')) : 'L0';

export async function sendMessage(text: string): Promise<void> {
  const assistant = desktop?.assistant;
  const message = text.trim();
  if (!assistant || !message || state.busy) return;
  const settings = await assistant.settings();
  const endpoint = { provider: settings.provider, baseUrl: settings.baseUrl };
  const remote = assistantLocality(endpoint) === 'remote';
  const host = endpointHost(endpoint);
  const key = endpointKey(endpoint);
  const vaultState = getState();
  // patrol 1152 P1: page history carrier-scans the question, tool
  // results and owed results; a failed load fails closed (null)
  const pageHistory = await getSession()
    .allSnapshots()
    .catch(() => null);
  const log = disclosureLogForSession(getSession());
  const where = `Assistant (${settings.provider} · ${host} · ${remote ? 'remote' : 'local'})`;

  // P0-1: history is bound to its endpoint and level. A provider or
  // baseUrl change, a remote endpoint facing locally-read material, or
  // a pre-fix unbound history all start fresh — the old history is
  // never resent to a new destination.
  if (
    (history.length > 0 || owed.length > 0) &&
    !historyUsable({ level: historyLevel, endpoint: boundEndpoint }, key, remote, vaultState)
  ) {
    history = [];
    owed = [];
    pictures = new Set();
    boundEndpoint = null;
    historyLevel = null;
    push({
      kind: 'note',
      id: nextId(),
      text: 'Started a fresh conversation: the previous one was built against a different endpoint or at a level this endpoint may not receive, so it was not resent.',
      tone: 'info',
    });
    save();
  }
  stopped = false;
  commitEditors();
  push({ kind: 'user', id: nextId(), text: message });
  set({ busy: true });
  try {
    const system = assistantRules(new Date());
    const prefs = getPreferences();
    // provider-side web search sends model-written queries to a search
    // service this app cannot name or level-check: fail closed
    // remotely (it only exists on remote providers anyway)
    const webSearchOff = remote && prefs.assistantWebSearch;
    const options = {
      webSearch: remote ? false : prefs.assistantWebSearch,
      reasoning: prefs.assistantReasoning,
    };
    if (webSearchOff)
      push({
        kind: 'note',
        id: nextId(),
        text: 'Web search is off for remote models: search queries would leave this machine unrecorded.',
        tone: 'info',
      });
    const route = activeRoute();
    const seen =
      prefs.assistantVision && route.name === 'page' ? await picturesFrom([route.id], remote) : null;
    const context = withContext(message, remote);
    if (context.withheld.length)
      push({
        kind: 'note',
        id: nextId(),
        text: `Withheld from the ${remote ? 'remote' : 'local'} model: ${context.withheld.join(', ')}.`,
        tone: 'info',
      });
    const words = context.text + (seen ? seen.note : '');
    // the typed question's own level: verbatim-quoting classified
    // material carries that level however it was typed (shell口径)
    const qLevel: DataLevel =
      pageHistory === null
        ? 'L3'
        : questionLevel(vaultState, message, pageHistory, getSession().unreadable);
    owed = gateResults(owed, remote, pageHistory);
    let add: TurnInput = owed.length
      ? { kind: 'tools', results: owed, text: words, ...(seen ? { images: seen.images } : {}) }
      : { kind: 'user', text: words, ...(seen ? { images: seen.images } : {}) };
    let addLevel = highestLevel([
      qLevel,
      context.level,
      seen?.level ?? 'L0',
      resultsLevel(owed),
    ]);
    const withheldNote = context.withheld.length
      ? ` · withheld ${context.withheld.join(', ')}`
      : '';
    const syntheticNote =
      addLevel === 'L2' && vaultIsSynthetic(vaultState) ? ' · synthetic demo data' : '';

    // the question itself cannot be redacted: above the remote level
    // it is blocked whole, intent+result on the record, zero egress
    if (remote && !remoteAllowed(qLevel, vaultState)) {
      const summary =
        `${where}: BLOCKED, question carries ${qLevel} material and was not sent ` +
        `(question withheld from log, ${message.length} chars)${withheldNote}`;
      try {
        await log.append('ai', 'ai.ask', summary);
        await log.append('ai', 'ai.result', `${where}: BLOCKED (${qLevel}), nothing sent`);
      } catch {
        // blocked either way; the note below still tells the user
      }
      push({
        kind: 'note',
        id: nextId(),
        text: `Not sent to ${host}: your message carries ${qLevel} material (it quotes classified text). L3 never leaves this machine and real L2 needs a local model.`,
        tone: 'error',
      });
      return;
    }

    // the pictures going with this turn, kept as sent once the provider has them
    let sending = seen?.ids ?? [];
    for (let step = 0; ; step++) {
      const sentLevel = highestLevel([historyLevel ?? 'L0', addLevel]);
      const intent =
        step === 0
          ? `${where}: level ${sentLevel} · history ${history.length} entries · ` +
            (sentLevel === 'L0' || sentLevel === 'L1'
              ? `"${clip(message)}"`
              : `question withheld from log (${message.length} chars)`) +
            `${syntheticNote}${withheldNote}${webSearchOff ? ' · web search disabled remotely' : ''}`
          : `${where}: tool results · level ${sentLevel} · ${add.kind === 'tools' ? add.results.length : 0} result(s)` +
            `${add.kind === 'tools' && add.results.some((r) => r.withheldLevel) ? ` · withheld ${add.results.filter((r) => r.withheldLevel).map((r) => r.withheldLevel).join(', ')}` : ''}`;
      // intent first: if this append fails, no turn is sent at all
      try {
        await log.append('ai', 'ai.ask', intent);
      } catch (error) {
        push({
          kind: 'note',
          id: nextId(),
          text: `Not sent: the disclosure log could not record this call (${error instanceof Error ? error.message : String(error)}). Nothing left this machine.`,
          tone: 'error',
        });
        return;
      }
      currentTurn = nextId();
      const result = await assistant.turn({
        id: currentTurn,
        history,
        add,
        system,
        tools: toolsNow(remote),
        options,
        egress: {
          level: sentLevel,
          synthetic: sentLevel === 'L2' && vaultIsSynthetic(getState()),
        },
      });
      currentTurn = null;
      // result line whatever happened — answered, failed, stopped
      // (a stopped request may still have reached the provider)
      let recorded = true;
      try {
        await log.append(
          'ai',
          'ai.result',
          result.ok
            ? `${where}: answered · level ${sentLevel} · stop ${result.stop} · ${result.toolCalls.length} tool call(s)` +
                `${result.searches?.length ? ` · ${result.searches.length} web search(es)` : ''}`
            : `${where}: FAILED (${stopped ? 'stopped by user; request may have reached the provider' : 'provider error'}) · level ${sentLevel}`,
        );
      } catch {
        recorded = false;
      }
      if (!result.ok) {
        push({ kind: 'note', id: nextId(), text: result.error, tone: stopped ? 'info' : 'error' });
        if (!recorded)
          push({
            kind: 'note',
            id: nextId(),
            text: 'The disclosure result line could not be recorded; the intent line is in the log.',
            tone: 'error',
          });
        return;
      }
      history = result.history;
      boundEndpoint = key;
      historyLevel = sentLevel;
      owed = [];
      for (const id of sending) pictures.add(id);
      sending = [];
      save();
      for (const query of result.searches ?? [])
        push({
          kind: 'tool',
          id: nextId(),
          name: 'web_search',
          label: `${t('assistant.searchedWeb')} “${query}”`,
          status: 'done',
        });
      if (result.text.trim()) push({ kind: 'assistant', id: nextId(), text: result.text.trim() });
      if (!recorded) {
        // egress happened and the answer is shown, but the log is
        // broken: no further turn may ride on an unrecorded call
        push({
          kind: 'note',
          id: nextId(),
          text: 'The disclosure result line could not be recorded (the intent line is in the log), so this conversation stops here.',
          tone: 'error',
        });
        owed = result.toolCalls.map((call) => ({
          id: call.id,
          content: CLOSED_RESULT,
          isError: true,
          level: 'L0' as DataLevel,
        }));
        save();
        return;
      }
      if (result.stop === 'refusal') {
        push({ kind: 'note', id: nextId(), text: t('assistant.refused'), tone: 'info' });
        return;
      }
      if (result.toolCalls.length === 0) {
        if (result.stop === 'length')
          push({
            kind: 'note',
            id: nextId(),
            text: t('assistant.cutShort'),
            tone: 'info',
          });
        return;
      }
      // every tool call needs its result. until they reach the provider they are owed, so a stop, a
      // failure or closing morrow still sends them with the next message
      owed = result.toolCalls.map((call) => ({
        id: call.id,
        content: CLOSED_RESULT,
        isError: true,
        level: 'L0' as DataLevel,
      }));
      save();
      for (const call of result.toolCalls) {
        const done: ToolResult = stopped
          ? { id: call.id, content: 'Stopped by the user.', isError: true, level: 'L0' }
          : await handleCall(call, remote, pageHistory);
        owed = owed.map((entry) => (entry.id === call.id ? done : entry));
        // owed material joins the binding immediately: a crash before
        // the next turn must not leave it unbound in the save
        historyLevel = highestLevel([historyLevel ?? 'L0', resultsLevel(owed)]);
        save();
      }
      if (stopped || step + 1 >= MAX_STEPS) {
        push({
          kind: 'note',
          id: nextId(),
          text: stopped ? t('assistant.stopped') : t('assistant.tooManySteps'),
          tone: 'info',
        });
        return;
      }
      owed = gateResults(owed, remote, pageHistory);
      add = { kind: 'tools', results: owed };
      addLevel = resultsLevel(owed);
      // a page the assistant read shows it the pictures on it too
      if (getPreferences().assistantVision) {
        const read = result.toolCalls
          .map((call) => pageReadBy(call, { remote }))
          .filter((id): id is string => id !== null);
        const more = read.length ? await picturesFrom(read, remote) : null;
        if (more) {
          add = { ...add, text: more.note.trim(), images: more.images };
          sending = more.ids;
          addLevel = highestLevel([addLevel, more.level]);
        }
      }
    }
  } finally {
    currentTurn = null;
    set({ busy: false });
  }
}
