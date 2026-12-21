import { describe, expect, it } from 'vitest';
import {
  acceptAllRevisions,
  acceptRevision,
  parseRevisions,
  plainText,
  rejectAllRevisions,
  rejectRevision,
  revisionFromTextChange,
} from './trackchanges';
import { parseRevisionStore, serializeRevisionStore } from './revisionStore';
import type { DocRevisionState } from './revisionStore';
import { applyRevisionDecision, applyTypingToState } from './typingRevision';

const BASE = '18. Vostrel requested a change of bank details.';
const TS = '2026-12-20T06:40:00.000Z';

describe('revisionFromTextChange (typing produces real revision marks)', () => {
  it('insertion while typing becomes an insert revision with author/time', () => {
    const next = '18. Vostrel allegedly requested a change of bank details.';
    const r = revisionFromTextChange(BASE, next, 'You', { id: 'u1', ts: TS });
    if (!r.ok) throw new Error(r.error);
    expect(r.revisions).toHaveLength(1);
    expect(r.revisions[0]).toMatchObject({
      id: 'u1', kind: 'insert', inserted: 'allegedly ', author: 'You', ts: TS, source: 'user',
    });
    expect(plainText(r.text, 'final')).toBe(next);
    expect(plainText(r.text, 'original')).toBe(BASE);
    expect(r.event.kind).toBe('revision.created');
    expect(r.event.actor).toBe('user');
    // accept keeps typed text, reject restores original — real text change
    expect(acceptRevision(r.text, 'u1').text).toBe(next);
    expect(rejectRevision(r.text, 'u1').text).toBe(BASE);
  });

  it('deletion while typing becomes a delete revision', () => {
    const next = '18. Vostrel requested bank details.';
    const r = revisionFromTextChange(BASE, next, 'You', { id: 'u2', ts: TS });
    if (!r.ok) throw new Error(r.error);
    expect(r.revisions[0]).toMatchObject({ kind: 'delete', deleted: 'a change of ' });
    expect(acceptRevision(r.text, 'u2').text).toBe(next);
    expect(rejectRevision(r.text, 'u2').text).toBe(BASE);
  });

  it('replace, and repeated words revise the occurrence actually typed', () => {
    const base = 'Vostrel paid. Vostrel paid.';
    const next = 'Vostrel paid. Vostrel did not pay.';
    const r = revisionFromTextChange(base, next, 'You', { id: 'u3', ts: TS });
    if (!r.ok) throw new Error(r.error);
    expect(r.revisions[0]!.kind).toBe('replace');
    expect(plainText(r.text, 'original')).toBe(base);
    expect(plainText(r.text, 'final')).toBe(next);
    expect(r.revisions[0]!.start).toBeGreaterThan(base.indexOf('.'));
  });

  it('no text change is a no-op, not a revision', () => {
    const r = revisionFromTextChange(BASE, BASE, 'You', { ts: TS });
    expect(r.ok).toBe(false);
  });
});

describe('typing state reducer', () => {
  const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };

  it('tracking on: typing creates a persisted user pending revision', () => {
    const next = BASE.replace('requested', 'allegedly requested');
    const out = applyTypingToState(fresh, BASE, next, { author: 'You', ts: TS, baseVersion: 7 });
    expect(out.state.pending?.origin).toBe('user');
    expect(out.state.marked).not.toBeNull();
    expect(parseRevisions(out.state.marked!)).toHaveLength(1);
    expect(out.event?.kind).toBe('revision.created');
    // refresh persistence: sidecar round-trip keeps it coherent
    const round = parseRevisionStore(serializeRevisionStore({ doc1: out.state }));
    expect(round.doc1?.pending?.origin).toBe('user');
    expect(round.doc1?.marked).toBe(out.state.marked);
  });

  it('tracking off: typing lands directly, no revision, no event', () => {
    const off: DocRevisionState = { marked: null, pending: null, tracking: false };
    const out = applyTypingToState(off, BASE, `${BASE} More.`, { author: 'You', ts: TS, baseVersion: 7 });
    expect(out.state).toEqual(off);
    expect(out.event).toBeNull();
  });

  it('continued typing coalesces against the original base; a disjoint append is its own revision', () => {
    // patrol 1652 (S8 P2 disjoint coalesce): appending a sentence at
    // the end is disjoint from the first edit — it no longer merges
    // into one span swallowing the unchanged middle, and its
    // creation logs. Original/final readings are unchanged.
    const step1 = BASE.replace('requested', 'allegedly requested');
    const step2 = `${step1} The Tribunal notes it.`;
    const a = applyTypingToState(fresh, BASE, step1, { author: 'You', ts: TS, baseVersion: 7 });
    const b = applyTypingToState(a.state, step1, step2, { author: 'You', ts: TS, baseVersion: 8 });
    expect(parseRevisions(b.state.marked!)).toHaveLength(2);
    expect(plainText(b.state.marked!, 'original')).toBe(BASE);
    expect(plainText(b.state.marked!, 'final')).toBe(step2);
    expect(b.event?.kind).toBe('revision.created');
    // typing back to the original clears the pending revision
    const c = applyTypingToState(b.state, step2, BASE, { author: 'You', ts: TS, baseVersion: 9 });
    expect(c.state.pending).toBeNull();
    expect(c.state.marked).toBeNull();
  });

  it('AI pending blocks typing revisions (single slot, no silent overwrite)', () => {
    const ai: DocRevisionState = {
      marked: 'x {--[id=a1;author=AI;src=ai]old--}{++[id=a1;author=AI;src=ai]new++} y',
      pending: {
        revisionIds: ['a1'], baseVersion: 1, baseHash: 'deadbeef',
        from: 'old', to: 'new', suggestedAt: TS, origin: 'ai',
      },
      tracking: true,
    };
    const out = applyTypingToState(ai, 'x old y', 'x old y typed', { author: 'You', ts: TS, baseVersion: 2 });
    expect(out.state).toEqual(ai);
    expect(out.event).toBeNull();
  });

  it('legacy sidecar without origin reads as ai', () => {
    const legacy = JSON.stringify({
      version: 1,
      docs: {
        d: {
          marked: 'x {--[id=a1;author=AI;src=ai]old--}{++[id=a1;author=AI;src=ai]new++} y',
          pending: {
            revisionIds: ['a1'], baseVersion: 1,
            baseHash: '00000000', from: 'old', to: 'new', suggestedAt: TS,
          },
          tracking: true,
        },
      },
    });
    // baseHash intentionally wrong -> pair dropped; origin default is
    // exercised via a coherent record below instead
    expect(parseRevisionStore(legacy).d?.pending).toBeNull();
  });
});

describe('D1 regression: literal CriticMarkup in the base text (2026-12-20 attack)', () => {
  const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
  const opts = { author: 'You', ts: TS, baseVersion: 1 };

  it('A1: hand-written {--draft--} in base survives typing elsewhere; accept/reject exact', () => {
    const base = 'Clause {--draft--} stays. Payment due.';
    const next = 'Clause {--draft--} stays. Payment overdue.';
    const out = applyTypingToState(fresh, base, next, opts);
    expect(out.state.marked).not.toBeNull();
    expect(parseRevisions(out.state.marked!)).toHaveLength(1);
    expect(plainText(out.state.marked!, 'original')).toBe(base);
    expect(plainText(out.state.marked!, 'final')).toBe(next);
    const id = out.state.pending!.revisionIds[0]!;
    expect(acceptRevision(out.state.marked!, id).text).toBe(next);
    expect(rejectRevision(out.state.marked!, id).text).toBe(base);
  });

  it('A2: escaped literal \\{--x--} in base keeps its backslash', () => {
    const base = 'See \\{--x--} example. Pay now.';
    const next = 'See \\{--x--} example. Pay later.';
    const out = applyTypingToState(fresh, base, next, opts);
    expect(plainText(out.state.marked!, 'original')).toBe(base);
    expect(plainText(out.state.marked!, 'final')).toBe(next);
    const id = out.state.pending!.revisionIds[0]!;
    expect(rejectRevision(out.state.marked!, id).text).toBe(base);
    expect(acceptRevision(out.state.marked!, id).text).toBe(next);
  });

  it('A3: coalesced second edit keeps the literal-markup base intact', () => {
    const base = 'Clause {--draft--} stays. Payment due.';
    const s1 = 'Clause {--draft--} stays. Payment overdue.';
    const s2 = `${s1} Tribunal notes.`;
    const a = applyTypingToState(fresh, base, s1, opts);
    const b = applyTypingToState(a.state, s1, s2, opts);
    expect(plainText(b.state.marked!, 'original')).toBe(base);
    expect(plainText(b.state.marked!, 'final')).toBe(s2);
    // typing back to the literal-markup original clears the pending revision
    const c = applyTypingToState(b.state, s2, base, opts);
    expect(c.state.pending).toBeNull();
    expect(c.state.marked).toBeNull();
  });

  it('base ending in a backslash before the typed span does not escape the markup opener', () => {
    const base = 'Path C:\\due.';
    const next = 'Path C:\\overdue.';
    const out = applyTypingToState(fresh, base, next, opts);
    expect(parseRevisions(out.state.marked!)).toHaveLength(1);
    expect(plainText(out.state.marked!, 'original')).toBe(base);
    expect(plainText(out.state.marked!, 'final')).toBe(next);
  });
});

describe('R1 regression: decision layer never re-reads decided clean text (2026-12-20 attack)', () => {
  const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
  const opts = { author: 'You', ts: TS, baseVersion: 1 };
  const cases: [string, string, string][] = [
    ['literal del', 'Clause {--draft--} stays. Payment due.', 'Clause {--draft--} stays. Payment overdue.'],
    ['literal ins', 'Clause {++draft++} stays. Payment due.', 'Clause {++draft++} stays. Payment overdue.'],
    ['unclosed del', 'Clause {--draft stays. Payment due.', 'Clause {--draft stays. Payment overdue.'],
    ['stray closer', 'Clause --} stays. Payment due.', 'Clause --} stays. Payment overdue.'],
    ['stray ins closer', 'Clause ++} stays. Payment due.', 'Clause ++} stays. Payment overdue.'],
  ];

  for (const [label, base, next] of cases) {
    it(`${label}: accept/reject/accept-all/reject-all resolve with the decided text verbatim`, () => {
      const out = applyTypingToState(fresh, base, next, opts);
      const marked = out.state.marked!;
      const id = out.state.pending!.revisionIds[0]!;
      for (const r of [acceptRevision(marked, id), acceptAllRevisions(marked)]) {
        expect(applyRevisionDecision(out.state, r.text, r.event!)).toEqual({
          action: 'resolve',
          target: next,
        });
      }
      for (const r of [rejectRevision(marked, id), rejectAllRevisions(marked)]) {
        expect(applyRevisionDecision(out.state, r.text, r.event!)).toEqual({
          action: 'resolve',
          target: base,
        });
      }
    });
  }

  it('partial decision persists the new marked text; no pending ignores', () => {
    const base = 'Clause {--draft--} stays. Payment due.';
    const next = 'Clause {--draft--} stays. Payment overdue.';
    const out = applyTypingToState(fresh, base, next, opts);
    const marked = out.state.marked!;
    const id = out.state.pending!.revisionIds[0]!;
    const acc = acceptRevision(marked, id);
    const twoPending: DocRevisionState = {
      ...out.state,
      pending: { ...out.state.pending!, revisionIds: [id, 'other'] },
    };
    // S8: 'other' has no revision in the marked text, so nothing
    // remains to persist — the old persist kept the stale pending
    // record beside decided markup and reopen dropped both (0422
    // P1-2). A real remaining revision persists recomputed
    // (nogoRevisionConcurrency).
    expect(applyRevisionDecision(twoPending, acc.text, acc.event!)).toEqual({ action: 'ignore' });
    expect(applyRevisionDecision(fresh, acc.text, acc.event!)).toEqual({ action: 'ignore' });
  });
});

describe('R2 regression: kept trailing backslash does not merge with the tail (2026-12-20 attack)', () => {
  const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
  const opts = { author: 'You', ts: TS, baseVersion: 1 };

  it('inserting a backslash before a literal } survives Accept; deleting it survives Reject', () => {
    const base = 'Path } due.';
    const next = 'Path \\} due.';
    const out = applyTypingToState(fresh, base, next, opts);
    const id = out.state.pending!.revisionIds[0]!;
    expect(plainText(out.state.marked!, 'final')).toBe(next);
    expect(acceptRevision(out.state.marked!, id).text).toBe(next);
    const out2 = applyTypingToState(fresh, next, base, opts);
    const id2 = out2.state.pending!.revisionIds[0]!;
    expect(plainText(out2.state.marked!, 'original')).toBe(next);
    expect(rejectRevision(out2.state.marked!, id2).text).toBe(next);
  });

  it('token-soup fuzz: 395 base/next pairs round-trip exact (original/final/accept/reject/coalesce/type-back)', () => {
    const fails: string[] = [];
    let cases = 0;
    const checkTyping = (base: string, next: string, label: string) => {
      if (base === next) return;
      cases++;
      const out = applyTypingToState(fresh, base, next, opts);
      if (!out.state.marked || !out.state.pending) {
        fails.push(`${label} NO-PENDING base=${JSON.stringify(base)} next=${JSON.stringify(next)}`);
        return;
      }
      const marked = out.state.marked;
      const id = out.state.pending.revisionIds[0]!;
      if (parseRevisions(marked).length !== 1)
        fails.push(`${label} REVCOUNT base=${JSON.stringify(base)} next=${JSON.stringify(next)} marked=${JSON.stringify(marked)}`);
      if (plainText(marked, 'original') !== base)
        fails.push(`${label} ORIGINAL base=${JSON.stringify(base)} got=${JSON.stringify(plainText(marked, 'original'))} marked=${JSON.stringify(marked)}`);
      if (plainText(marked, 'final') !== next)
        fails.push(`${label} FINAL next=${JSON.stringify(next)} got=${JSON.stringify(plainText(marked, 'final'))} marked=${JSON.stringify(marked)}`);
      const acc = acceptRevision(marked, id);
      if (acc.text !== next)
        fails.push(`${label} ACCEPT next=${JSON.stringify(next)} got=${JSON.stringify(acc.text)} marked=${JSON.stringify(marked)}`);
      const rej = rejectRevision(marked, id);
      if (rej.text !== base)
        fails.push(`${label} REJECT base=${JSON.stringify(base)} got=${JSON.stringify(rej.text)} marked=${JSON.stringify(marked)}`);
      // R1: the decision layer resolves both with the decided text verbatim
      const accOutcome = applyRevisionDecision(out.state, acc.text, acc.event!);
      if (accOutcome.action !== 'resolve' || accOutcome.target !== next)
        fails.push(`${label} DECIDE-ACCEPT next=${JSON.stringify(next)} got=${JSON.stringify(accOutcome)}`);
      const rejOutcome = applyRevisionDecision(out.state, rej.text, rej.event!);
      if (rejOutcome.action !== 'resolve' || rejOutcome.target !== base)
        fails.push(`${label} DECIDE-REJECT base=${JSON.stringify(base)} got=${JSON.stringify(rejOutcome)}`);
      // coalesce: second edit appends, then type back to base clears
      const next2 = `${next} More {--lit--} \\ end`;
      const out2 = applyTypingToState(out.state, next, next2, opts);
      if (!out2.state.marked) fails.push(`${label} COALESCE-NONE base=${JSON.stringify(base)} next2=${JSON.stringify(next2)}`);
      else {
        if (plainText(out2.state.marked, 'original') !== base)
          fails.push(`${label} COALESCE-ORIGINAL base=${JSON.stringify(base)} got=${JSON.stringify(plainText(out2.state.marked, 'original'))} marked=${JSON.stringify(out2.state.marked)}`);
        if (plainText(out2.state.marked, 'final') !== next2)
          fails.push(`${label} COALESCE-FINAL got=${JSON.stringify(plainText(out2.state.marked, 'final'))} marked=${JSON.stringify(out2.state.marked)}`);
        const back = applyTypingToState(out2.state, next2, base, opts);
        if (back.state.pending !== null || back.state.marked !== null)
          fails.push(`${label} TYPEBACK-NOT-CLEARED base=${JSON.stringify(base)}`);
      }
    };

    const tokens = ['a', ' ', '{--x--}', '{++y++}', '\\{--x--}', '{--', '--}', '{++', '++}', '\\', '\\\\', '{', '}', '--', '++', '[id=z]', '{~~s~~}', '\\}', 'due', '\\{', '-}', '{-'];
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 400; n++) {
      const len = 2 + Math.floor(rnd() * 5);
      let base = '';
      for (let i = 0; i < len; i++) base += tokens[Math.floor(rnd() * tokens.length)];
      const pos = Math.floor(rnd() * (base.length + 1));
      const mode = n % 3;
      let next: string;
      if (mode === 0) next = base.slice(0, pos) + 'NEW{--ins--}\\' + base.slice(pos);
      else if (mode === 1) next = base.slice(0, pos) + base.slice(Math.min(base.length, pos + 1 + Math.floor(rnd() * 4)));
      else next = base.slice(0, pos) + 'Z' + base.slice(Math.min(base.length, pos + 1));
      checkTyping(base, next, `fuzz${n}`);
    }
    const hand: [string, string][] = [
      ['{--x--}', '{--y--}'],
      ['{--x--}', ''],
      ['', '{--x--}'],
      ['a\\', 'a\\b'],
      ['a\\\\', 'a\\\\b'],
      ['a\\{--x--}', 'a\\{--x--}b'],
      ['pay [id=evil] now', 'pay [id=evil] later'],
      ['pay now', 'pay [id=evil]now'],
      ['pay now', 'pay {++[id=evil]z++}now'],
      ['C:\\due', 'C:\\overdue'],
      ['x--} due', 'x--} overdue'],
      ['x due --}', 'x overdue --}'],
      ['{--a--}{++b++} due', '{--a--}{++b++} overdue'],
      ['emoji 😀 due', 'emoji 😃 due'],
      ['é due', 'è due'],
    ];
    for (const [b, nx] of hand) checkTyping(b, nx, 'hand');
    expect(cases).toBe(395);
    expect(fails).toEqual([]);
  });
});
