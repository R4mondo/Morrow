import { displayTitle } from '../core/model';
import type { PageMeta } from '../core/model';

/**
 * First-screen session (M0/M1 首屏形态): opening the case returns to the
 * last document at its scroll position, with the AI assistant in the right
 * rail — there is no AI Insight landing screen any more.
 *
 * This module is pure logic plus a thin storage wrapper. It never touches
 * React or the DOM: Shell owns the state, calls `decideRestore` once the
 * vault has loaded, and calls `writeSession` on navigate / scroll.
 *
 * The stored value is one snapshot triple — (screen, lastDocId, scrollTop)
 * written together — so a scroll offset is only ever replayed onto the
 * screen/document it was captured on, never onto a fallback landing.
 */

export const SESSION_KEY = 'whoop-session-v1';

/**
 * Screens a reopen may land on. Deliberately excludes 'insight' (the
 * cancelled AI Insight navigation item; AI lives in the right rail now)
 * and is a subset of data.ts `Screen`, so it stays valid if 'insight'
 * is removed from that union. 'settings' is storable but never a landing
 * screen — see decideRestore.
 */
export type RestorableScreen =
  | 'chronology'
  | 'canvas'
  | 'timetable'
  | 'disclosure'
  | 'doc'
  | 'settings';

const RESTORABLE: ReadonlySet<string> = new Set([
  'chronology',
  'canvas',
  'timetable',
  'disclosure',
  'doc',
  'settings',
]);

export function isRestorableScreen(value: unknown): value is RestorableScreen {
  return typeof value === 'string' && RESTORABLE.has(value);
}

export interface SessionState {
  version: 1;
  /** last opened document (kept even while a board screen is showing) */
  lastDocId: string | null;
  /** screen showing when the snapshot was taken; null = none recorded */
  screen: RestorableScreen | null;
  /** .whoop-main scrollTop for that screen/document, >= 0 */
  scrollTop: number;
  updatedAt: number;
}

/** structural subset of Web Storage, so tests need no DOM */
export interface SessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const MAX_SCROLL = 10_000_000;

function saneScroll(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Math.round(value), MAX_SCROLL)
    : 0;
}

/**
 * Parse a stored snapshot. Anything unusable returns null (first visit
 * behaviour) rather than throwing. Two legacy cases are migrated, not
 * dropped: a stored 'insight' screen (pre-M0 builds) and 'settings'
 * normalise to screen=null while keeping lastDocId, so the reopen lands
 * on the last document instead of a cancelled/utility screen.
 * An unknown future version returns null — never guess at its shape.
 */
export function parseSession(raw: string | null | undefined): SessionState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) return null;
  const lastDocId =
    typeof record.lastDocId === 'string' && record.lastDocId.trim() ? record.lastDocId : null;
  return {
    version: 1,
    lastDocId,
    screen: isRestorableScreen(record.screen) ? record.screen : null,
    scrollTop: saneScroll(record.scrollTop),
    updatedAt:
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : 0,
  };
}

function defaultStorage(): SessionStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** stored snapshot, or null on first visit / unavailable storage */
export function readSession(storage: SessionStorage | null = defaultStorage()): SessionState | null {
  if (!storage) return null;
  try {
    return parseSession(storage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

export type SessionPatch = Partial<Pick<SessionState, 'lastDocId' | 'screen' | 'scrollTop'>>;

/**
 * Merge a patch into the stored snapshot and persist it. Merge semantics
 * let the scroll handler write `{ scrollTop }` alone without clobbering
 * the document/screen, and navigate write all three at once. Returns the
 * merged snapshot, or null when storage is unavailable (the session then
 * lasts only until the tab closes — the same degradation Shell already
 * uses for chat/rail keys). Callers should throttle scroll writes.
 */
export function writeSession(
  patch: SessionPatch,
  storage: SessionStorage | null = defaultStorage(),
  now: number = Date.now(),
): SessionState | null {
  const prev = readSession(storage);
  const next: SessionState = {
    version: 1,
    lastDocId:
      patch.lastDocId !== undefined
        ? patch.lastDocId && patch.lastDocId.trim()
          ? patch.lastDocId
          : null
        : (prev?.lastDocId ?? null),
    screen: patch.screen !== undefined ? patch.screen : (prev?.screen ?? null),
    scrollTop: patch.scrollTop !== undefined ? saneScroll(patch.scrollTop) : (prev?.scrollTop ?? 0),
    updatedAt: now,
  };
  if (!storage) return null;
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

/** forget the snapshot (e.g. web-demo reset reseeds the vault) */
export function clearSession(storage: SessionStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable: nothing persisted to forget
  }
}

export type RestoreReason =
  | 'last-doc'
  | 'last-screen'
  | 'default-award-doc'
  | 'default-chronology'
  | 'empty-vault';

export interface RestoreDecision {
  screen: RestorableScreen;
  openId: string | null;
  /** replay only when `restored`; fallbacks always start at the top */
  scrollTop: number;
  restored: boolean;
  reason: RestoreReason;
}

/** a page the doc screen can actually show: live, not a database or its row */
function isOpenableDoc(page: PageMeta, byId: ReadonlyMap<string, PageMeta>): boolean {
  if (page.trashedAt !== null || page.archivedAt !== null) return false;
  if (page.kind !== 'page' && page.kind !== 'canvas') return false;
  const parent = page.parentId ? byId.get(page.parentId) : undefined;
  return parent?.kind !== 'database';
}

const AWARD_RANK: { rank: number; pattern: RegExp }[] = [
  { rank: 0, pattern: /\bdraft\s+award\b/i },
  { rank: 1, pattern: /\bfindings\s+of\s+fact\b/i },
  { rank: 2, pattern: /\baward\b/i },
];

/**
 * Where a first visit (or a dead snapshot) lands, and why:
 * 1. an award document if the vault has one — the arbitrator's own work
 *    product is the desk's centre (brief 57 §1.3/§9.1);
 * 2. otherwise Chronology — the prepared case timeline is the honest
 *    first screen for a fresh case (brief 57 §9.1). The Aldermere seed
 *    has no award document, so judges land here until one is added,
 *    at which point rule 1 takes over with no code change.
 */
function defaultLanding(pages: readonly PageMeta[], byId: ReadonlyMap<string, PageMeta>): RestoreDecision {
  const candidates = pages
    .filter((p) => isOpenableDoc(p, byId))
    .map((page) => {
      const title = displayTitle(page);
      const hit = AWARD_RANK.find((a) => a.pattern.test(title));
      return hit ? { page, title, rank: hit.rank } : null;
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title, undefined, { numeric: true }));
  const award = candidates[0];
  if (award) {
    return { screen: 'doc', openId: award.page.id, scrollTop: 0, restored: false, reason: 'default-award-doc' };
  }
  return { screen: 'chronology', openId: null, scrollTop: 0, restored: false, reason: 'default-chronology' };
}

/**
 * Pure restore decision. `pages` is every page Shell knows (live or not;
 * trashed/archived are filtered here). Call it once the vault has loaded:
 * with no pages at all it reports 'empty-vault' and the caller must not
 * persist that placeholder over a real snapshot.
 *
 * Rules, in order:
 * - stored board screen (chronology/canvas/timetable/disclosure) is
 *   restored as-is, keeping a still-valid lastDocId as the open document
 *   context and replaying its scroll offset;
 * - stored doc screen, no screen, or legacy insight/settings with a
 *   still-valid lastDocId reopens that document at its scroll offset;
 * - anything else (first visit, document deleted/trashed, doc screen
 *   with no document) falls back to defaultLanding at scroll 0 — a
 *   stale scroll offset is never replayed onto a different document.
 */
export function decideRestore(
  session: SessionState | null,
  pages: readonly PageMeta[],
): RestoreDecision {
  if (pages.length === 0) {
    return { screen: 'chronology', openId: null, scrollTop: 0, restored: false, reason: 'empty-vault' };
  }
  const byId = new Map(pages.map((p) => [p.id, p]));
  const lastDoc = session?.lastDocId ? byId.get(session.lastDocId) : undefined;
  const lastDocId = lastDoc && isOpenableDoc(lastDoc, byId) ? lastDoc.id : null;
  const screen = session?.screen ?? null;

  if (screen && screen !== 'doc' && screen !== 'settings') {
    return {
      screen,
      openId: lastDocId,
      scrollTop: session?.scrollTop ?? 0,
      restored: true,
      reason: 'last-screen',
    };
  }
  if (lastDocId) {
    return {
      screen: 'doc',
      openId: lastDocId,
      scrollTop: session?.scrollTop ?? 0,
      restored: true,
      reason: 'last-doc',
    };
  }
  return defaultLanding(pages, byId);
}
