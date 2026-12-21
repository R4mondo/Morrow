// Typing -> tracked revision (demo-closure 2026-12-20, M0 Word
// revision mode made real for the typist, not only AI suggestions).
//
// Pure reducer over DocRevisionState: Shell feeds it the editor's
// committed prev/next plain text; it decides the new pending state.
// - Track changes off: typing lands directly, no revision, no event.
// - Track on, nothing pending: the diff becomes one user revision.
// - Track on, user revision pending: continued typing coalesces —
//   re-diff from the ORIGINAL base to the latest text, so a typing
//   session is one Accept/Reject decision, and typing back to the
//   original clears it. Coalesced updates do not re-log creation.
// - AI revision pending: typing does not create/overwrite (single
//   slot); the generic edit disclosure line still records the edit.

import { parseRevisions, plainText, revisionFromTextChange } from './trackchanges';
import type { RevisionEvent } from './trackchanges';
import { hashText } from './revisionStore';
import type { DocRevisionState } from './revisionStore';

export interface TypingOutcome {
  state: DocRevisionState;
  /** disclosure event to log, or null (off / coalesced / blocked) */
  event: RevisionEvent | null;
}

export function applyTypingToState(
  state: DocRevisionState,
  prevText: string,
  nextText: string,
  opts: { author: string; ts: string; baseVersion: number },
): TypingOutcome {
  if (!state.tracking) return { state, event: null };
  if (state.pending && state.pending.origin !== 'user') return { state, event: null };

  const coalescing = Boolean(state.pending && state.marked);
  // S8 (0422 P1-1H): coalescing re-diffs from the original, so an
  // external edit that landed between commits (prev no longer the
  // pending final text) would be absorbed into "my revision" and
  // rolled back by Reject. Refuse to coalesce; the pending stays
  // as-is and resolve will conflict against the moved vault.
  if (coalescing && prevText !== plainText(state.marked!, 'final')) return { state, event: null };
  const base = coalescing ? plainText(state.marked!, 'original') : prevText;
  if (base === nextText) {
    // typed back to the original: nothing left to decide
    return coalescing
      ? { state: { marked: null, pending: null, tracking: state.tracking }, event: null }
      : { state, event: null };
  }
  const r = revisionFromTextChange(base, nextText, opts.author, {
    id: coalescing ? state.pending!.revisionIds[0] : undefined,
    ts: coalescing ? state.pending!.suggestedAt : opts.ts,
  });
  if (!r.ok) return { state, event: null };
  const rev = r.revisions[0]!;
  return {
    state: {
      marked: r.text,
      pending: {
        revisionIds: [rev.id],
        baseVersion: coalescing ? state.pending!.baseVersion : opts.baseVersion,
        baseHash: hashText(base),
        from: rev.deleted ?? '',
        to: rev.inserted ?? '',
        suggestedAt: coalescing ? state.pending!.suggestedAt : opts.ts,
        origin: 'user',
        // vault holds the typed final text; each coalesced commit
        // moves the baseline resolve will check against
        vaultHash: hashText(nextText),
      },
      tracking: state.tracking,
    },
    event: coalescing ? null : r.event,
  };
}

export type RevisionDecisionOutcome =
  | { action: 'resolve'; target: string }
  | { action: 'persist'; state: DocRevisionState }
  | { action: 'ignore' };

/**
 * R1 (2026-12-20 attack): the decision layer must not re-read the
 * decided text as marked text. Once every pending revision is
 * covered by the decision event, `next` IS the decided plain text —
 * a document whose literal wording contains `{--draft--}` (or an
 * unclosed `{--draft`) must resolve and write back byte-for-byte,
 * not loop as a fresh revision or truncate through plainText.
 * A partial decision (some pending ids undecided) persists the new
 * marked text; a decision with nothing pending (e.g. clicking a
 * hand-written marker in a clean document) changes nothing.
 */
export function applyRevisionDecision(
  state: DocRevisionState,
  next: string,
  event: RevisionEvent,
): RevisionDecisionOutcome {
  const pendingIds = state.pending?.revisionIds ?? [];
  if (pendingIds.length === 0) return { action: 'ignore' };
  // S8 (0422 P1-2): a partial decision must recompute the pending
  // record from the revisions still in the marked text — persisting
  // the old record beside new markup desynced the sidecar, reopen
  // coherence dropped both, and the remaining revisions vanished
  // silently while the disclosure log claimed they were decided.
  // patrol 1322 P2: remaining is every undecided revision in the
  // marked text, not only pendingIds — a revision outside the
  // pending record persisted beside a record that disowned it, and
  // reopen coherence dropped both
  // synthetic-id revisions are literal marker wording in decided
  // text (R1), never remaining pending material; nor is explicit
  // marker wording that only appears in the decided text itself
  // (typed literally, escaped in the marked text) — remaining must
  // have been a revision of the pre-decision marked text
  // patrol 1412 P1: deduct decided revisions one instance at a
  // time, not by id set — two revisions sharing an id, deciding
  // one must keep the other pending or the sidecar desyncs and
  // reopen drops both. patrol 1452 P1: counting by base id let a
  // NEW same-id revision inserted into `next` before the true
  // remaining eat its keep slot (persisted ids/from/to described
  // the new revision, marked parsed to different ids, reopen
  // coherence dropped the pair). Match remaining against the
  // undecided marked revisions by content instead; a revision in
  // `next` that corresponds to no undecided marked revision makes
  // the whole decision refuse (state untouched, still coherent)
  // rather than persist a record that disowns part of its markup.
  // parseRevisions renames a duplicate id to `id#2`, so compare
  // base ids; emitted remaining ids are parseRevisions(next)'s.
  const baseId = (id: string) => id.replace(/#\d+$/, '');
  const markedRevs = parseRevisions(state.marked ?? '').filter((rev) => !rev.idSynthetic);
  const decided = new Set<number>();
  for (const id of event.revisionIds) {
    let at = markedRevs.findIndex((rev, i) => !decided.has(i) && rev.id === id);
    if (at === -1)
      at = markedRevs.findIndex((rev, i) => !decided.has(i) && baseId(rev.id) === baseId(id));
    if (at !== -1) decided.add(at);
  }
  const pool = markedRevs.filter((_rev, i) => !decided.has(i));
  const remaining: typeof markedRevs = [];
  let unmatched = false;
  for (const rev of parseRevisions(next)) {
    if (rev.idSynthetic) continue;
    const at = pool.findIndex(
      (marked) =>
        baseId(marked.id) === baseId(rev.id) &&
        marked.kind === rev.kind &&
        (marked.deleted ?? '') === (rev.deleted ?? '') &&
        (marked.inserted ?? '') === (rev.inserted ?? '') &&
        marked.author === rev.author &&
        marked.ts === rev.ts &&
        marked.source === rev.source &&
        marked.note === rev.note,
    );
    if (at === -1) unmatched = true;
    else {
      pool.splice(at, 1);
      remaining.push(rev);
    }
  }
  if (remaining.length === 0) {
    return pendingIds.every((id) => event.revisionIds.includes(id))
      ? { action: 'resolve', target: next }
      : { action: 'ignore' };
  }
  if (unmatched) return { action: 'ignore' };
  return {
    action: 'persist',
    state: {
      ...state,
      marked: next,
      pending: {
        ...state.pending!,
        revisionIds: remaining.map((rev) => rev.id),
        baseHash: hashText(plainText(next, 'original')),
        from: remaining.map((rev) => rev.deleted ?? '').join(''),
        to: remaining.map((rev) => rev.inserted ?? '').join(''),
      },
    },
  };
}

/**
 * S8 (0422 P1-1): may resolve write over the live vault text?
 * The vault must still read exactly as it did while the revision
 * was pending (pending.vaultHash), or already read as the decided
 * target. Anything else — typing during an AI pending, keystrokes
 * flushed at resolve time, an external sync edit — conflicts:
 * writing the decided text over it would silently delete it.
 * Legacy sidecars without vaultHash fall back to the marked
 * text's original/final readings.
 */
export function revisionResolveConflict(
  state: DocRevisionState,
  currentPlain: string,
  target: string,
): boolean {
  if (!state.pending || currentPlain === target) return false;
  if (state.pending.vaultHash) return hashText(currentPlain) !== state.pending.vaultHash;
  if (!state.marked) return true;
  return (
    currentPlain !== plainText(state.marked, 'original') &&
    currentPlain !== plainText(state.marked, 'final')
  );
}
