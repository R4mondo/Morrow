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
  const markedIds = new Set(
    parseRevisions(state.marked ?? '')
      .filter((rev) => !rev.idSynthetic)
      .map((rev) => rev.id),
  );
  // patrol 1412 P1: deduct decided revisions by count, not by id
  // set — two revisions sharing an id, deciding one must keep the
  // other pending or the sidecar desyncs and reopen drops both
  // parseRevisions renames a duplicate id to `id#2`, so count by
  // base id on both sides; the emitted remaining ids are the ones
  // parseRevisions(next) yields, keeping sidecar/marked coherent
  const baseId = (id: string) => id.replace(/#\d+$/, '');
  const keepCounts = new Map<string, number>();
  for (const rev of parseRevisions(state.marked ?? '')) {
    if (!rev.idSynthetic) {
      const base = baseId(rev.id);
      keepCounts.set(base, (keepCounts.get(base) ?? 0) + 1);
    }
  }
  for (const id of event.revisionIds) {
    const base = baseId(id);
    keepCounts.set(base, Math.max(0, (keepCounts.get(base) ?? 0) - 1));
  }
  const markedBaseIds = new Set([...markedIds].map(baseId));
  const remaining = parseRevisions(next).filter((rev) => {
    if (rev.idSynthetic || !markedBaseIds.has(baseId(rev.id))) return false;
    const base = baseId(rev.id);
    const keep = keepCounts.get(base) ?? 0;
    if (keep <= 0) return false;
    keepCounts.set(base, keep - 1);
    return true;
  });
  if (remaining.length === 0) {
    return pendingIds.every((id) => event.revisionIds.includes(id))
      ? { action: 'resolve', target: next }
      : { action: 'ignore' };
  }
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
