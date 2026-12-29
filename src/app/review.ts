// flashcard progress for the open vault, kept in .morrow/review.json
import { useSyncExternalStore } from 'react';
import { collectCards, pruneReviewLog, readReviewLog, schedule, writeReviewLog } from '../core/flashcards';
import type { Card, Grade, ReviewLog } from '../core/flashcards';
import { t } from './i18n';
import { toast } from './ui';
import { getSession, getState } from './workspace';

const FILE = 'review.json';
let log: ReviewLog = {};
let loaded = false;
let saving: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export async function loadReviews(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const text = await getSession().readMeta(FILE);
    log = readReviewLog(text ? (JSON.parse(text) as unknown) : null);
  } catch {
    log = {};
  }
  emit();
}

// patrol 1641: grading re-collected every card in the vault (and
// re-scanned every page for the concealed flag) on each grade,
// just to prune. A review session grades many cards against one
// unchanged workspace state, so the live set is cached on the
// state identity — any edit replaces the state object and the
// next grade re-collects. The session and unreadable size join
// the key: a vault switch or a lock/unlock (which mutates the
// unreadable set in place) must not serve the previous answer.
// Concealed semantics are exactly the pre-cache ones.
let liveCache: {
  session: unknown;
  state: unknown;
  unreadableSize: number;
  live: ReadonlySet<string>;
  concealed: boolean;
} | null = null;

export function gradeCard(card: Card, grade: Grade): void {
  // S12: each grade also prunes progress for long-deleted cards
  const session = getSession();
  const state = getState();
  const unreadable = session.unreadable;
  if (
    !liveCache ||
    liveCache.session !== session ||
    liveCache.state !== state ||
    liveCache.unreadableSize !== unreadable.size
  ) {
    liveCache = {
      session,
      state,
      unreadableSize: unreadable.size,
      live: new Set(collectCards(state, unreadable).map((entry) => entry.id)),
      // 1352r: an encrypted/unreadable page's cards are invisible to
      // collectCards, so their progress cannot be proven dead
      concealed: unreadable.size > 0 || Object.values(state.pages).some((page) => page.encrypted),
    };
  }
  const live = new Set(liveCache.live);
  live.add(card.id);
  const concealed = liveCache.concealed;
  log = pruneReviewLog(
    { ...log, [card.id]: schedule(log[card.id], grade, new Date()) },
    live,
    new Date(),
    concealed,
  );
  emit();
  if (saving) clearTimeout(saving);
  saving = setTimeout(() => {
    saving = null;
    void getSession()
      .writeMeta(FILE, writeReviewLog(log))
      .catch((error: unknown) =>
        toast(t('toasts.reviewProgressFailed', { error: String(error) }), { tone: 'error' }),
      );
  }, 800);
}

export function useReviewLog(): ReviewLog {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      void loadReviews();
      return () => listeners.delete(listener);
    },
    () => log,
  );
}
