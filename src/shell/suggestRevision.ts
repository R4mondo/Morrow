// AI suggestion planning for the open document (extracted from Shell
// so the flush-then-judge ordering is testable without rendering).
//
// Ordering contract: the editor flush (commitEditors) is synchronous
// and can change the revision state mid-suggest — typing inside the
// 250ms commit window becomes a user pending revision during the
// flush, and typing back to the original clears one. Every judgement
// that depends on the revision state (pending gate, cleanBase,
// baseHash, tracking) must therefore be made on the state re-read
// AFTER the flush, never on the render-closure snapshot taken before
// it. Judging on the stale snapshot silently overwrote a just-flushed
// typing pending with the AI pending (definite-1, 2026-12-20).

import { applySuggestion, plainText } from './trackchanges';
import type { RevisionEvent } from './trackchanges';
import { hashText } from './revisionStore';
import type { DocRevisionState } from './revisionStore';

export type AiSuggestOutcome =
  // flushed: whether the editor flush already ran, so Shell's notice
  // never claims "nothing was edited" after keystrokes were saved
  | { kind: 'tracking-off'; flushed: boolean }
  | { kind: 'pending' }
  | { kind: 'not-found' }
  // post-flush state unreadable: refuse rather than judge on the
  // stale snapshot (that judgement is definite-1's failure shape)
  | { kind: 'state-unavailable' }
  // failure stage is part of the outcome so Shell cannot misattribute
  // a planning/read error to the flush (or vice versa)
  | { kind: 'flush-failed'; message: string }
  | { kind: 'suggest-failed'; flushed: boolean; message: string }
  | { kind: 'suggested'; state: DocRevisionState; event: RevisionEvent };

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function planAiSuggestion(args: {
  /** render-closure snapshot; fallback for the tracking pre-check
   *  only when readState() is not ready yet — the pre-check itself
   *  reads the latest state so a same-tick tracking-off is honoured
   *  without flushing (tracking-off must not flush the editor) */
  state: DocRevisionState;
  candidates: readonly { from: string; to: string }[];
  /** synchronous editor flush; may mutate the revision state via the
   *  typing handler before returning */
  flush: () => void;
  /** latest revision state (Shell: stateRef.current) */
  readState: () => DocRevisionState | null;
  /** latest vault document plain text, read after the flush */
  readDocText: () => string;
  baseVersion: number;
  ts: string;
}): AiSuggestOutcome {
  let pre: DocRevisionState;
  try {
    pre = args.readState() ?? args.state;
  } catch (error) {
    return { kind: 'suggest-failed', flushed: false, message: messageOf(error) };
  }
  if (!pre.tracking) return { kind: 'tracking-off', flushed: false };
  try {
    args.flush();
  } catch (error) {
    return { kind: 'flush-failed', message: messageOf(error) };
  }
  try {
    // definite-1: everything below judges the post-flush state. The
    // flush may have created a typing pending (refuse — never silently
    // overwrite an undecided revision, P1-1) or cleared one by typing
    // back to the original (suggest on the fresh clean text).
    const state = args.readState();
    if (!state) return { kind: 'state-unavailable' };
    if (!state.tracking) return { kind: 'tracking-off', flushed: true };
    if (state.pending) return { kind: 'pending' };
    const fresh = state.marked ?? args.readDocText();
    const candidate = args.candidates.find((c) => fresh.includes(c.from));
    const r = candidate
      ? applySuggestion(fresh, candidate.from, candidate.to, 'AI', {
          source: 'ai',
          // no marked sidecar = fresh is clean document wording: literal
          // {--…--} in it is prose, not a pending revision (cleanBase)
          cleanBase: state.marked === null,
          note: 'Attribution is disputed; do not pre-find the fact.',
        })
      : null;
    if (!r?.ok || !candidate) return { kind: 'not-found' };
    return {
      kind: 'suggested',
      event: r.event,
      state: {
        marked: r.text,
        pending: {
          revisionIds: r.revisions.map((rev) => rev.id),
          baseVersion: args.baseVersion,
          // base is the clean wording verbatim (literal markup kept);
          // plainText('final') would swallow it and the sidecar
          // coherence check would drop this pending on reload
          baseHash: hashText(state.marked === null ? fresh : plainText(fresh, 'original')),
          from: candidate.from,
          to: candidate.to,
          suggestedAt: args.ts,
          origin: 'ai',
        },
        tracking: state.tracking,
      },
    };
  } catch (error) {
    // readDocText/applySuggestion/hash stage: the flush already
    // succeeded, so this must not be reported as a flush failure
    return { kind: 'suggest-failed', flushed: true, message: messageOf(error) };
  }
}
