// NO-GO 回收 S8 修订并发 (0422 P1-1/P1-2, kimi26): Accept silently
// deleted typing/external edits made while a revision was pending,
// and a partial decision on multi-revision pending desynced the
// sidecar so reopening silently dropped the rest.
import { describe, expect, it } from 'vitest';
import { hashText, parseRevisionStore, serializeRevisionStore } from './revisionStore';
import type { DocRevisionState } from './revisionStore';
import { acceptRevision, plainText } from './trackchanges';
import {
  applyRevisionDecision,
  applyTypingToState,
  revisionResolveConflict,
} from './typingRevision';

const multiMarked =
  'Alpha {--[id=r1]old1--}{++[id=r1]new1++} beta {--[id=r2]old2--}{++[id=r2]new2++} gamma.';
const multiState = (): DocRevisionState => ({
  marked: multiMarked,
  pending: {
    revisionIds: ['r1', 'r2'],
    baseVersion: 1,
    baseHash: hashText(plainText(multiMarked, 'original')),
    from: 'old1old2',
    to: 'new1new2',
    suggestedAt: '2026-12-21T00:00:00.000Z',
    origin: 'ai',
    vaultHash: hashText(plainText(multiMarked, 'original')),
  },
  tracking: true,
});

describe('S8 P1-2 partial decision keeps pending coherent', () => {
  it('accept r1 persists recomputed pending; reopen keeps r2; accept r2 resolves', () => {
    const state = multiState();
    const first = acceptRevision(state.marked!, 'r1');
    const outcome = applyRevisionDecision(state, first.text, first.event!);
    expect(outcome.action).toBe('persist');
    if (outcome.action !== 'persist') return;
    expect(outcome.state.pending?.revisionIds).toEqual(['r2']);
    expect(outcome.state.pending?.from).toBe('old2');
    expect(outcome.state.pending?.to).toBe('new2');
    // vault baseline survives the partial decision (vault unchanged)
    expect(outcome.state.pending?.vaultHash).toBe(state.pending!.vaultHash);
    // reopen: sidecar coherence must keep the remaining revision
    const reopened = parseRevisionStore(serializeRevisionStore({ doc: outcome.state }));
    expect(reopened.doc?.pending?.revisionIds).toEqual(['r2']);
    expect(reopened.doc?.marked).toContain('new2');
    const second = acceptRevision(outcome.state.marked!, 'r2');
    const done = applyRevisionDecision(outcome.state, second.text, second.event!);
    expect(done).toEqual({ action: 'resolve', target: 'Alpha new1 beta new2 gamma.' });
  });
});

describe('S8 P1-1 resolve refuses when the vault moved under the pending revision', () => {
  it('typing during an AI pending conflicts instead of being deleted by Accept', () => {
    const state = multiState();
    const original = plainText(multiMarked, 'original');
    const target = plainText(multiMarked, 'final');
    expect(revisionResolveConflict(state, original, target)).toBe(false);
    expect(revisionResolveConflict(state, `${original} Checked today.`, target)).toBe(true);
    expect(revisionResolveConflict(state, target, target)).toBe(false);
  });

  it('typing pending records the vault baseline and updates it as typing coalesces', () => {
    const clean: DocRevisionState = { marked: null, pending: null, tracking: true };
    const opts = { author: 'You', ts: '2026-12-21T00:00:00.000Z', baseVersion: 1 };
    const one = applyTypingToState(clean, 'Award draft.', 'Award draft v2.', opts);
    expect(one.state.pending?.vaultHash).toBe(hashText('Award draft v2.'));
    const two = applyTypingToState(one.state, 'Award draft v2.', 'Award draft v2 final.', opts);
    expect(two.state.pending?.vaultHash).toBe(hashText('Award draft v2 final.'));
    expect(
      revisionResolveConflict(two.state, 'Award draft v2 final.', 'Award draft.'),
    ).toBe(false);
    // uncommitted keystrokes flushed at resolve time are not absorbed
    expect(
      revisionResolveConflict(two.state, 'Award draft v2 final plus.', 'Award draft.'),
    ).toBe(true);
  });

  it('an external edit between typing commits is not absorbed into the revision', () => {
    const clean: DocRevisionState = { marked: null, pending: null, tracking: true };
    const opts = { author: 'You', ts: '2026-12-21T00:00:00.000Z', baseVersion: 1 };
    const one = applyTypingToState(clean, 'Award draft.', 'Award draft v2.', opts);
    // external sync added a sentence; next typing commit's prev
    // no longer equals the pending final text
    const after = applyTypingToState(
      one.state,
      'Award draft v2. External note.',
      'Award draft v2. External note!',
      opts,
    );
    expect(after.state).toBe(one.state);
    expect(after.event).toBeNull();
  });
});
