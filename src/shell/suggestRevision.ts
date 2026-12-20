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
  | { kind: 'tracking-off' }
  | { kind: 'pending' }
  | { kind: 'not-found' }
  | { kind: 'suggested'; state: DocRevisionState; event: RevisionEvent };

export function planAiSuggestion(args: {
  /** render-closure snapshot; only the tracking pre-check may use it
   *  (tracking-off must not flush the editor at all) */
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
  if (!args.state.tracking) return { kind: 'tracking-off' };
  args.flush();
  // definite-1: everything below judges the post-flush state. The
  // flush may have created a typing pending (refuse — never silently
  // overwrite an undecided revision, P1-1) or cleared one by typing
  // back to the original (suggest on the fresh clean text).
  const state = args.readState() ?? args.state;
  if (!state.tracking) return { kind: 'tracking-off' };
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
}
