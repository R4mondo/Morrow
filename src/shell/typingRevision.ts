// Typing -> tracked revision (demo-closure 2026-12-20, M0 Word
// revision mode made real for the typist, not only AI suggestions).
//
// Pure reducer over DocRevisionState: Shell feeds it the editor's
// committed prev/next plain text; it decides the new pending state.
// - Track changes off: typing lands directly, no revision, no event.
// - Track on, nothing pending: the diff becomes one user revision.
// - Track on, user revision pending: continued typing at the same
//   spot coalesces into that revision; a disjoint edit elsewhere
//   becomes its own revision (patrol 1652 S8 P2 — one re-diff span
//   swallowed the unchanged middle into a single del/ins, so Reject
//   rolled back both edits and the margin note showed untouched
//   wording as deleted). Typing back to the original clears it.
//   Coalesced updates do not re-log creation; a new disjoint
//   revision logs its own.
// - AI revision pending: typing does not create/overwrite (single
//   slot); the generic edit disclosure line still records the edit.

import {
  authorLabel,
  escapeRevisionText,
  parseRevisions,
  parseSegments,
  plainText,
  revisionFromTextChange,
  serializeRevision,
} from './trackchanges';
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
  if (coalescing) {
    const disjoint = applyDisjointTyping(state, prevText, nextText, base, opts);
    if (disjoint) return disjoint;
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

type TypingUnit =
  | { kind: 'plain'; text: string }
  | {
      kind: 'rev';
      id: string;
      deleted?: string;
      inserted?: string;
      author?: string;
      ts?: string;
      note?: string;
    };

/**
 * Patrol 1652 (S8 P2 disjoint coalesce): apply one typing commit to
 * the pending marked text unit by unit. An edit inside one revision's
 * inserted half updates that revision; an edit inside unchanged text
 * becomes a new revision beside the old ones. Anything spanning
 * units (or foreign revisions the pending record does not own)
 * returns null and the caller falls back to the single-span re-diff.
 */
function applyDisjointTyping(
  state: DocRevisionState,
  prevText: string,
  nextText: string,
  base: string,
  opts: { author: string; ts: string; baseVersion: number },
): TypingOutcome | null {
  const pending = state.pending!;
  const marked = state.marked!;
  const owned = new Set(pending.revisionIds);
  const existing = parseRevisions(marked);
  if (existing.length !== owned.size || existing.some((rev) => !owned.has(rev.id))) return null;

  const units: TypingUnit[] = [];
  const segments = parseSegments(marked);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.type === 'plain') {
      units.push({ kind: 'plain', text: seg.text });
      continue;
    }
    const next = segments[i + 1];
    const paired =
      next !== undefined &&
      next.type !== 'plain' &&
      next.type !== seg.type &&
      seg.revisionId !== '' &&
      next.revisionId === seg.revisionId &&
      next.start === seg.end;
    const del = seg.type === 'del' ? seg : paired && next.type === 'del' ? next : undefined;
    const ins = seg.type === 'ins' ? seg : paired && next.type === 'ins' ? next : undefined;
    units.push({
      kind: 'rev',
      id: seg.revisionId,
      deleted: del?.text,
      inserted: ins?.text,
      author: seg.author,
      ts: seg.ts,
      note: seg.note,
    });
    if (paired) i++;
  }

  // the commit's own diff in final-text coordinates
  let p = 0;
  const maxP = Math.min(prevText.length, nextText.length);
  while (p < maxP && prevText[p] === nextText[p]) p++;
  let suffix = 0;
  while (
    suffix < prevText.length - p &&
    suffix < nextText.length - p &&
    prevText[prevText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]
  )
    suffix++;
  let q = prevText.length - suffix;
  let deletedEdit = prevText.slice(p, q);
  let insertedEdit = nextText.slice(p, nextText.length - suffix);
  if (!deletedEdit && !insertedEdit) return null;
  // a pure insertion/deletion diff is position-ambiguous where the
  // typed text repeats the preceding characters ("must pay" ->
  // "must promptly pay" diffs inside "pay"); take the leftmost
  // position so continuation typing attributes to the revision it
  // continues instead of spawning a disjoint one two characters on
  while (
    p > 0 &&
    ((insertedEdit && !deletedEdit && prevText[p - 1] === insertedEdit[insertedEdit.length - 1]) ||
      (deletedEdit && !insertedEdit && prevText[p - 1] === deletedEdit[deletedEdit.length - 1]))
  ) {
    if (insertedEdit)
      insertedEdit = prevText[p - 1]! + insertedEdit.slice(0, -1);
    else deletedEdit = prevText[p - 1]! + deletedEdit.slice(0, -1);
    p--;
    q--;
  }

  // final-text range of each unit
  const ranges: { start: number; end: number }[] = [];
  let at = 0;
  for (const unit of units) {
    const length = unit.kind === 'plain' ? unit.text.length : (unit.inserted ?? '').length;
    ranges.push({ start: at, end: at + length });
    at += length;
  }
  if (at !== prevText.length) return null;

  let event: RevisionEvent | null = null;
  const applyToRev = (index: number): boolean => {
    const unit = units[index]!;
    if (unit.kind !== 'rev') return false;
    const range = ranges[index]!;
    const ins = unit.inserted ?? '';
    const nextIns = ins.slice(0, p - range.start) + insertedEdit + ins.slice(q - range.start);
    if (nextIns === (unit.deleted ?? '')) {
      units[index] = { kind: 'plain', text: unit.deleted ?? '' };
    } else {
      unit.inserted = nextIns || undefined;
    }
    return true;
  };
  const applyToPlain = (index: number): boolean => {
    const unit = units[index]!;
    if (unit.kind !== 'plain') return false;
    const range = ranges[index]!;
    let id = `u${Date.parse(opts.ts).toString(36)}${units.length.toString(36)}`;
    while (owned.has(id)) id += 'x';
    const before = unit.text.slice(0, p - range.start);
    const after = unit.text.slice(q - range.start);
    units.splice(
      index,
      1,
      ...(before ? [{ kind: 'plain', text: before } as TypingUnit] : []),
      {
        kind: 'rev',
        id,
        deleted: deletedEdit || undefined,
        inserted: insertedEdit || undefined,
        author: opts.author,
        ts: opts.ts,
      } as TypingUnit,
      ...(after ? [{ kind: 'plain', text: after } as TypingUnit] : []),
    );
    const snip = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text);
    event = {
      kind: 'revision.created',
      actor: 'user',
      summary: `Revision by ${authorLabel(opts.author)}: "${snip(deletedEdit)}" -> "${snip(insertedEdit)}"`,
      revisionIds: [id],
      author: opts.author,
      ts: opts.ts,
    };
    return true;
  };

  let applied = false;
  if (!deletedEdit) {
    // pure insertion: continuation of the revision whose inserted
    // half it lands in/at the end of, else a new revision in plain
    // text, else typing into a deletion point revives it as replace
    const insAt = units.findIndex(
      (unit, i) =>
        unit.kind === 'rev' &&
        unit.inserted &&
        ranges[i]!.start < p &&
        p <= ranges[i]!.end,
    );
    const insStart = units.findIndex(
      (unit, i) => unit.kind === 'rev' && unit.inserted && ranges[i]!.start === p,
    );
    const plainAt = units.findIndex(
      (unit, i) => unit.kind === 'plain' && ranges[i]!.start <= p && p <= ranges[i]!.end,
    );
    const delAt = units.findIndex(
      (unit, i) =>
        unit.kind === 'rev' && !unit.inserted && ranges[i]!.start === p,
    );
    if (insAt !== -1) applied = applyToRev(insAt);
    else if (plainAt !== -1 && (insStart === -1 || ranges[plainAt]!.start < p))
      applied = applyToPlain(plainAt);
    else if (insStart !== -1) applied = applyToRev(insStart);
    else if (plainAt !== -1) applied = applyToPlain(plainAt);
    else if (delAt !== -1) applied = applyToRev(delAt);
  } else {
    const touched = units
      .map((unit, i) => ({ unit, range: ranges[i]! }))
      .filter(({ range }) =>
        range.start === range.end
          ? p < range.start && range.start < q
          : range.start < q && p < range.end,
      );
    if (touched.length === 1) {
      const index = units.indexOf(touched[0]!.unit);
      const range = touched[0]!.range;
      if (range.start <= p && q <= range.end)
        applied =
          touched[0]!.unit.kind === 'rev' ? applyToRev(index) : applyToPlain(index);
    }
  }
  if (!applied) return null;

  let nextMarked = '';
  units.forEach((unit, i) => {
    if (unit.kind === 'plain') {
      nextMarked += escapeRevisionText(unit.text);
      if (unit.text.endsWith('\\') && units[i + 1]?.kind === 'rev') nextMarked += '\\';
    } else {
      nextMarked += serializeRevision(unit.deleted, unit.inserted, {
        id: unit.id,
        author: unit.author,
        ts: unit.ts,
        source: 'user',
        note: unit.note,
      });
    }
  });
  if (
    plainText(nextMarked, 'final') !== nextText ||
    plainText(nextMarked, 'original') !== base
  )
    return null;
  const revs = parseRevisions(nextMarked);
  if (revs.length === 0)
    return { state: { marked: null, pending: null, tracking: state.tracking }, event: null };
  return {
    state: {
      marked: nextMarked,
      pending: {
        ...pending,
        revisionIds: revs.map((rev) => rev.id),
        baseHash: hashText(base),
        from: revs.map((rev) => rev.deleted ?? '').join(''),
        to: revs.map((rev) => rev.inserted ?? '').join(''),
        vaultHash: hashText(nextText),
      },
      tracking: state.tracking,
    },
    event,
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
