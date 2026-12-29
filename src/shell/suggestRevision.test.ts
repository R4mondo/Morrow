// definite-1 (2026-12-20 kimi26 review): Shell suggest judged
// pending/cleanBase/baseHash on the render-closure state BEFORE the
// synchronous editor flush. Typing inside the 250ms commit window and
// clicking AI suggest flushed a brand-new user typing pending, which
// the AI pending then silently overwrote. These tests simulate the
// whole loop (flush -> typing reducer -> stateRef -> suggest plan ->
// persist) at reducer level; each definite-1 case was red against the
// stale-state ordering.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { planAiSuggestion } from './suggestRevision';
import { applyTypingToState } from './typingRevision';
import { acceptAllRevisions, plainText, rejectAllRevisions } from './trackchanges';
import { hashText, parseRevisionStore, serializeRevisionStore } from './revisionStore';
import type { DocRevisionState } from './revisionStore';

const TS = '2026-12-20T07:52:00.000Z';
const CANDIDATES = [
  { from: 'Vostrel requested', to: 'An email purporting to be from Vostrel requested' },
  { from: 'payment-diversion dispute', to: 'alleged payment-diversion dispute' },
];
const BASE = '18. Vostrel requested a change of bank details.';
const TYPED = '18. Vostrel requested urgently a change of bank details.';

/** Simulates Shell: stateRef + vault doc text + persist log, with the
 *  editor flush feeding the typing reducer exactly like onCommit. */
function harness(initial: DocRevisionState, doc: string) {
  const ref: { current: DocRevisionState | null } = { current: initial };
  let docText = doc;
  const persisted: DocRevisionState[] = [];
  return {
    ref,
    persisted,
    get docText() {
      return docText;
    },
    /** commitEditors(): editor commit lands in the vault and the
     *  typing handler runs synchronously off stateRef */
    flushTyping(prev: string, next: string) {
      docText = next;
      const current = ref.current;
      if (!current) return;
      const out = applyTypingToState(current, prev, next, {
        author: 'You',
        ts: TS,
        baseVersion: 7,
      });
      if (out.state !== current) {
        ref.current = out.state;
        persisted.push(out.state);
      }
    },
    suggest(snapshot: DocRevisionState, flush: () => void) {
      const outcome = planAiSuggestion({
        state: snapshot,
        candidates: CANDIDATES,
        flush,
        readState: () => ref.current,
        readDocText: () => docText,
        baseVersion: 7,
        ts: TS,
      });
      // Shell persist path for a successful suggestion
      if (outcome.kind === 'suggested') {
        ref.current = outcome.state;
        persisted.push(outcome.state);
      }
      return outcome;
    },
  };
}

const clean: DocRevisionState = { marked: null, pending: null, tracking: true };

describe('definite-1: suggest judges state re-read after the flush', () => {
  it('flush creates a typing pending -> suggest refuses, typing decision survives', () => {
    const h = harness(clean, BASE);
    const outcome = h.suggest(clean, () => h.flushTyping(BASE, TYPED));
    expect(outcome.kind).toBe('pending');
    // only the typing persist happened; no AI pending overwrote it
    expect(h.persisted).toHaveLength(1);
    expect(h.ref.current?.pending?.origin).toBe('user');
    expect(plainText(h.ref.current!.marked!, 'final')).toBe(TYPED);
    expect(plainText(h.ref.current!.marked!, 'original')).toBe(BASE);
  });

  it('flush types back to the original, clearing marked/pending -> suggest uses the fresh clean text', () => {
    const literalBase = 'Note {--draft--} Vostrel requested a change.';
    const literalTyped = 'Note {--draft--} Vostrel requested urgently a change.';
    const seeded = applyTypingToState(clean, literalBase, literalTyped, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    expect(seeded.pending?.origin).toBe('user');
    const h = harness(seeded, literalTyped);
    const outcome = h.suggest(seeded, () => h.flushTyping(literalTyped, literalBase));
    expect(outcome.kind).toBe('suggested');
    if (outcome.kind !== 'suggested') return;
    // cleanBase judged on the post-flush state: literal markup is
    // prose, restored byte-for-byte on reject, kept on accept
    expect(rejectAllRevisions(outcome.state.marked!).text).toBe(literalBase);
    expect(acceptAllRevisions(outcome.state.marked!).text).toBe(
      'Note {--draft--} An email purporting to be from Vostrel requested a change.',
    );
    expect(outcome.state.pending?.origin).toBe('ai');
    expect(outcome.state.pending?.baseHash).toBe(hashText(literalBase));
  });

  it('flush clears the pending but the fresh text has no candidate -> not-found, no stale-marked suggestion', () => {
    const noCandidate = '18. Vostrel asked for a change of bank details.';
    const seeded = applyTypingToState(clean, noCandidate, BASE, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    expect(seeded.pending?.origin).toBe('user');
    const h = harness(seeded, BASE);
    const outcome = h.suggest(seeded, () => h.flushTyping(BASE, noCandidate));
    expect(outcome.kind).toBe('not-found');
    expect(h.ref.current).toEqual(clean);
  });

  it('no flush change: clean suggest still lands with verbatim baseHash (guard)', () => {
    const literalBase = 'Note {--draft--} Vostrel requested a change.';
    const h = harness(clean, literalBase);
    const outcome = h.suggest(clean, () => {});
    expect(outcome.kind).toBe('suggested');
    if (outcome.kind !== 'suggested') return;
    expect(rejectAllRevisions(outcome.state.marked!).text).toBe(literalBase);
    expect(outcome.state.pending?.baseHash).toBe(hashText(literalBase));
    expect(outcome.state.pending?.origin).toBe('ai');
  });

  it('pre-existing pending, flush changes nothing -> still pending (guard)', () => {
    const seeded = applyTypingToState(clean, BASE, TYPED, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    const h = harness(seeded, TYPED);
    const outcome = h.suggest(seeded, () => h.flushTyping(TYPED, TYPED));
    expect(outcome.kind).toBe('pending');
    expect(h.ref.current?.pending?.origin).toBe('user');
  });

  it('tracking off: refuses without flushing the editor (guard)', () => {
    const off: DocRevisionState = { marked: null, pending: null, tracking: false };
    const h = harness(off, BASE);
    const flush = vi.fn();
    const outcome = h.suggest(off, flush);
    expect(outcome.kind).toBe('tracking-off');
    expect(flush).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
  });

  it('Shell wiring: suggest flushes via commitEditors and re-reads stateRef', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const shell = readFileSync(path.join(root, 'src/shell/Shell.tsx'), 'utf8');
    const suggest = shell.slice(shell.indexOf('const suggest = () => {'));
    const body = suggest.slice(0, suggest.indexOf('const resolve ='));
    expect(body).toContain('planAiSuggestion({');
    expect(body).toContain('flush: commitEditors');
    expect(body).toContain('readState: () => stateRef.current');
    // no stale closure-state judgement left in the suggest path
    expect(body).not.toContain('state.marked');
    expect(body).not.toContain('state.pending');
    expect(body).not.toContain('state.tracking');
  });
});

describe('definite-1 second wave: re-attack from other angles', () => {
  it('flush creates a pending and types the candidate away -> pending, not not-found', () => {
    const typedAway = '18. Vostrel asked urgently for a change of bank details.';
    const h = harness(clean, BASE);
    const outcome = h.suggest(clean, () => h.flushTyping(BASE, typedAway));
    expect(outcome.kind).toBe('pending');
    expect(h.ref.current?.pending?.origin).toBe('user');
    expect(h.persisted).toHaveLength(1);
  });

  it('flush coalesces an existing typing pending -> suggest refuses, coalesced decision intact', () => {
    const seeded = applyTypingToState(clean, BASE, TYPED, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    const further = '18. Vostrel requested very urgently a change of bank details.';
    const h = harness(seeded, TYPED);
    const outcome = h.suggest(seeded, () => h.flushTyping(TYPED, further));
    expect(outcome.kind).toBe('pending');
    expect(h.ref.current?.pending?.origin).toBe('user');
    expect(plainText(h.ref.current!.marked!, 'final')).toBe(further);
    expect(plainText(h.ref.current!.marked!, 'original')).toBe(BASE);
  });

  it('double suggest: second call refuses on the AI pending the first created', () => {
    const h = harness(clean, BASE);
    const first = h.suggest(clean, () => {});
    expect(first.kind).toBe('suggested');
    const second = h.suggest(clean, () => {});
    expect(second.kind).toBe('pending');
    expect(h.persisted).toHaveLength(1);
    expect(h.ref.current?.pending?.origin).toBe('ai');
  });

  it('flush throws -> flush-failed outcome, nothing persisted (Shell resets its guard)', () => {
    const h = harness(clean, BASE);
    const outcome = h.suggest(clean, () => {
      throw new Error('broken editor');
    });
    expect(outcome).toEqual({ kind: 'flush-failed', message: 'broken editor' });
    expect(h.persisted).toHaveLength(0);
    expect(h.ref.current).toEqual(clean);
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const shell = readFileSync(path.join(root, 'src/shell/Shell.tsx'), 'utf8');
    const suggest = shell.slice(shell.indexOf('const suggest = () => {'));
    const body = suggest.slice(0, suggest.indexOf('const resolve ='));
    expect(body).toContain("outcome.kind === 'flush-failed'");
    expect(body).toContain('suggesting.current = false');
  });

  it('readState null -> state-unavailable before any flush, never the stale snapshot', () => {
    const h = harness(clean, BASE);
    h.ref.current = null;
    const flush = vi.fn();
    const outcome = h.suggest(clean, flush);
    expect(outcome).toEqual({ kind: 'state-unavailable', flushed: false });
    expect(flush).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
  });

  it('tracking flipped off by flush time -> tracking-off, no suggestion', () => {
    const h = harness(clean, BASE);
    const outcome = h.suggest(clean, () => {
      h.ref.current = { marked: null, pending: null, tracking: false };
    });
    expect(outcome.kind).toBe('tracking-off');
    expect(h.persisted).toHaveLength(0);
  });

  it('marked without pending post-flush -> marked mode, baseHash over original plain text', () => {
    const marked = 'Vostrel requested {--old--}{++new++} details.';
    const legacy: DocRevisionState = { marked, pending: null, tracking: true };
    const h = harness(legacy, 'Vostrel requested new details.');
    const outcome = h.suggest(legacy, () => {});
    expect(outcome.kind).toBe('suggested');
    if (outcome.kind !== 'suggested') return;
    expect(plainText(outcome.state.marked!, 'original')).toBe(
      'Vostrel requested old details.',
    );
    expect(plainText(outcome.state.marked!, 'final')).toBe(
      'An email purporting to be from Vostrel requested new details.',
    );
    expect(outcome.state.pending?.baseHash).toBe(
      hashText('Vostrel requested old details.'),
    );
  });

  it('flush clears pending onto the second candidate -> fresh candidate wins', () => {
    const secondBase = 'This is a payment-diversion dispute.';
    const typed = 'Vostrel requested payment in a payment-diversion dispute.';
    const seeded = applyTypingToState(clean, secondBase, typed, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    const h = harness(seeded, typed);
    const outcome = h.suggest(seeded, () => h.flushTyping(typed, secondBase));
    expect(outcome.kind).toBe('suggested');
    if (outcome.kind !== 'suggested') return;
    expect(outcome.state.pending?.from).toBe('payment-diversion dispute');
    expect(acceptAllRevisions(outcome.state.marked!).text).toBe(
      'This is a alleged payment-diversion dispute.',
    );
  });

  it('suggested state after a flush-clear survives the sidecar coherence round-trip', () => {
    const literalBase = 'Note {--draft--} Vostrel requested a change.';
    const literalTyped = 'Note {--draft--} Vostrel requested urgently a change.';
    const seeded = applyTypingToState(clean, literalBase, literalTyped, {
      author: 'You',
      ts: TS,
      baseVersion: 7,
    }).state;
    const h = harness(seeded, literalTyped);
    const outcome = h.suggest(seeded, () => h.flushTyping(literalTyped, literalBase));
    expect(outcome.kind).toBe('suggested');
    if (outcome.kind !== 'suggested') return;
    const roundTripped = parseRevisionStore(
      serializeRevisionStore({ doc1: outcome.state }),
    );
    expect(roundTripped.doc1?.pending?.origin).toBe('ai');
    expect(roundTripped.doc1?.marked).toBe(outcome.state.marked);
  });
});

describe('P2 wave (2026-12-20 kimi26 review of 192cff3): attribution, flushed flag, stale pre-check', () => {
  const plan = (over: Partial<Parameters<typeof planAiSuggestion>[0]>) =>
    planAiSuggestion({
      state: clean,
      candidates: CANDIDATES,
      flush: () => {},
      readState: () => clean,
      readDocText: () => BASE,
      baseVersion: 7,
      ts: TS,
      ...over,
    });

  it('P2-3 attack: closure tracking on, ref already off -> tracking-off WITHOUT flushing', () => {
    const off: DocRevisionState = { marked: null, pending: null, tracking: false };
    const flush = vi.fn();
    const outcome = plan({ state: clean, readState: () => off, flush });
    expect(outcome).toEqual({ kind: 'tracking-off', flushed: false });
    expect(flush).not.toHaveBeenCalled();
  });

  it('P2-3 reverse: closure off, ref on -> proceeds instead of a stale refusal', () => {
    const off: DocRevisionState = { marked: null, pending: null, tracking: false };
    const flush = vi.fn();
    const outcome = plan({ state: off, readState: () => clean, flush });
    expect(outcome.kind).toBe('suggested');
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('P2-2 attack: tracking flips off during flush -> tracking-off flagged flushed', () => {
    let current: DocRevisionState = clean;
    const outcome = plan({
      readState: () => current,
      flush: () => {
        current = { marked: null, pending: null, tracking: false };
      },
    });
    expect(outcome).toEqual({ kind: 'tracking-off', flushed: true });
  });

  it('P2-1 attack: flush throws -> flush-failed outcome, not a generic throw', () => {
    const outcome = plan({
      flush: () => {
        throw new Error('broken editor');
      },
    });
    expect(outcome).toEqual({ kind: 'flush-failed', message: 'broken editor' });
  });

  it('P2-1 attack: readDocText throws after a good flush -> suggest-failed, not flush blame', () => {
    const flush = vi.fn();
    const outcome = plan({
      flush,
      readDocText: () => {
        throw new Error('doc gone');
      },
    });
    expect(flush).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ kind: 'suggest-failed', flushed: true, message: 'doc gone' });
  });

  it('U3 attack: readState null -> refuse before flushing, never judge on the stale snapshot', () => {
    const flush = vi.fn();
    const outcome = plan({ flush, readState: () => null });
    // D1: the null ref is caught at the pre-check so the flush never
    // commits typing tracelessly; snapshot fallback is tracking-off only
    expect(outcome).toEqual({ kind: 'state-unavailable', flushed: false });
    expect(flush).not.toHaveBeenCalled();
  });

  it('Shell wiring: notices distinguish flushed tracking-off and failure stage', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const shell = readFileSync(path.join(root, 'src/shell/Shell.tsx'), 'utf8');
    const suggest = shell.slice(shell.indexOf('const suggest = () => {'));
    const body = suggest.slice(0, suggest.indexOf('const resolve ='));
    expect(body).toContain("outcome.kind === 'flush-failed'");
    expect(body).toContain("outcome.kind === 'suggest-failed'");
    expect(body).toContain('outcome.flushed');
    // the unflushed wording survives only behind the flushed check
    expect(body).not.toMatch(/tracking-off'\) \{\s*suggesting\.current = false;\s*setNotice\('[^']*Nothing was edited/);
  });
});

describe('D1/D2 wave (2026-12-20 kimi26 review of 07afb75): null-ref flush, hostile throwables', () => {
  const plan = (over: Partial<Parameters<typeof planAiSuggestion>[0]>) =>
    planAiSuggestion({
      state: clean,
      candidates: CANDIDATES,
      flush: () => {},
      readState: () => clean,
      readDocText: () => BASE,
      baseVersion: 7,
      ts: TS,
      ...over,
    });
  const evil = {
    toString() {
      throw new Error('toString boom');
    },
  };

  it('D1 attack: ref null at pre-check -> state-unavailable WITHOUT flushing (no traceless typing commit)', () => {
    const flush = vi.fn();
    const outcome = plan({ flush, readState: () => null });
    expect(outcome).toEqual({ kind: 'state-unavailable', flushed: false });
    expect(flush).not.toHaveBeenCalled();
  });

  it('D1 guard: ref null but snapshot tracking-off -> tracking-off, still no flush', () => {
    const off: DocRevisionState = { marked: null, pending: null, tracking: false };
    const flush = vi.fn();
    const outcome = plan({ state: off, flush, readState: () => null });
    expect(outcome).toEqual({ kind: 'tracking-off', flushed: false });
    expect(flush).not.toHaveBeenCalled();
  });

  it('D1 attack: ref turns null during flush -> state-unavailable flagged flushed for disclosure', () => {
    let current: DocRevisionState | null = clean;
    const outcome = plan({
      readState: () => current,
      flush: () => {
        current = null;
      },
    });
    expect(outcome).toEqual({ kind: 'state-unavailable', flushed: true });
  });

  it('D1 Shell wiring: state-unavailable notice discloses saved edits when flushed', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const shell = readFileSync(path.join(root, 'src/shell/Shell.tsx'), 'utf8');
    const branch = shell.slice(shell.indexOf("outcome.kind === 'state-unavailable'"));
    const body = branch.slice(0, branch.indexOf("outcome.kind === 'tracking-off'"));
    expect(body).toContain('outcome.flushed');
    expect(body).toContain('Your latest edits were saved first');
    expect(body).toContain('suggesting.current = false');
  });

  it('D2 attack: flush throws non-Error with throwing toString -> flush-failed, plan does not throw', () => {
    const outcome = plan({
      flush: () => {
        throw evil;
      },
    });
    expect(outcome).toEqual({ kind: 'flush-failed', message: 'unknown error' });
  });

  it('D2 attack: pre-check readState throws hostile object -> suggest-failed unflushed', () => {
    const flush = vi.fn();
    const outcome = plan({
      flush,
      readState: () => {
        throw evil;
      },
    });
    expect(outcome).toEqual({
      kind: 'suggest-failed',
      flushed: false,
      message: 'unknown error',
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it('D2 attack: readDocText throws hostile object after flush -> suggest-failed flushed', () => {
    const outcome = plan({
      readDocText: () => {
        throw evil;
      },
    });
    expect(outcome).toEqual({
      kind: 'suggest-failed',
      flushed: true,
      message: 'unknown error',
    });
  });

  it('D2 attack: Error with throwing message getter and hostile proxy -> fixed fallback', () => {
    const badError = new Error('x');
    Object.defineProperty(badError, 'message', {
      get() {
        throw new Error('message boom');
      },
    });
    expect(
      plan({
        flush: () => {
          throw badError;
        },
      }),
    ).toEqual({ kind: 'flush-failed', message: 'unknown error' });
    const proxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto boom');
        },
      },
    );
    expect(
      plan({
        flush: () => {
          throw proxy;
        },
      }),
    ).toEqual({ kind: 'flush-failed', message: 'unknown error' });
  });
  it('D2 second angle: throwing tracking getter at pre-check -> suggest-failed, plan does not throw', () => {
    const hostile = {};
    Object.defineProperty(hostile, 'tracking', {
      get() {
        throw evil;
      },
    });
    const flush = vi.fn();
    const outcome = plan({
      flush,
      readState: () => hostile as DocRevisionState,
    });
    expect(outcome).toEqual({
      kind: 'suggest-failed',
      flushed: false,
      message: 'unknown error',
    });
    expect(flush).not.toHaveBeenCalled();
  });

});
