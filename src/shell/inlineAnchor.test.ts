// Inline anchor regression (N1, 2026-12-21 kimi26 review): the mark
// must land on the occurrence that was actually edited, never the
// first occurrence of a repeated legal word (shall/must/alleged, a
// party name). Short/punctuation needles degrade to margin-only;
// multi-block revisions anchor per block; the half that is not in
// the editor is never drawn on some other occurrence.
import { describe, expect, it } from 'vitest';
import { anchorSpecs, chooseAnchors, resolveAnchor } from './inlineRevision';
import {
  acceptRevision,
  applySuggestion,
  parseRevisions,
  plainText,
  rejectRevision,
  revisionFromTextChange,
} from './trackchanges';
import { applyTypingToState } from './typingRevision';
import { DEFAULT_DOC_REVISIONS } from './revisionStore';

/** editor textContent: blocks concatenated with no separator */
const editorTextOf = (plain: string) => plain.replace(/\n/g, '');

function typingMarked(base: string, next: string) {
  const r = revisionFromTextChange(base, next, 'You', { id: 'r1' });
  if (!r.ok) throw new Error(r.error);
  return { marked: r.text, rev: parseRevisions(r.text)[0]! };
}

describe('repeated-word anchors land on the edited occurrence', () => {
  it('A1: shall->must in paragraph 2 does not mark the must in paragraph 1', () => {
    const base = 'The tribunal must decide costs.\nThe respondent shall pay the deposit.';
    const next = 'The tribunal must decide costs.\nThe respondent must pay the deposit.';
    const { marked, rev } = typingMarked(base, next);
    const anchors = chooseAnchors(marked, rev, editorTextOf(next), 'user');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.kind).toBe('ins');
    expect(anchors[0]!.occurrence).toBe(2);
    expect(anchors[0]!.index).toBe(editorTextOf(next).lastIndexOf('must'));
  });

  it('A2: inserted "alleged" is not anchored inside an earlier "allegedly"', () => {
    const base = 'It was allegedly late.\nThe dispute concerns payment.';
    const next = 'It was allegedly late.\nThe alleged dispute concerns payment.';
    const { marked, rev } = typingMarked(base, next);
    const anchors = chooseAnchors(marked, rev, editorTextOf(next), 'user');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.index).toBe(editorTextOf(next).indexOf('alleged dispute'));
  });

  it('AI suggestion: deleted "shall" anchors on the revised occurrence, not the first', () => {
    const base = 'Vostrel shall file. Aldermere shall reply. The tribunal shall decide.';
    const r = applySuggestion(base, 'shall', 'must', 'AI', {
      id: 'r1',
      source: 'ai',
      occurrence: 2,
      cleanBase: true,
    });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    // vault still holds the original wording while the AI revision waits
    const anchors = chooseAnchors(r.text, rev, base, 'ai');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.kind).toBe('del');
    expect(anchors[0]!.occurrence).toBe(2);
    expect(anchors[0]!.index).toBe(base.indexOf('shall reply'));
  });

  it('party name repeated: only the edited Vostrel is marked', () => {
    const base = 'Vostrel wrote first.\nVostrel wrote again.\nVostrel must pay.';
    const next = 'Vostrel wrote first.\nVostrel wrote again.\nVostrel shall pay.';
    const { marked, rev } = typingMarked(base, next);
    const anchors = chooseAnchors(marked, rev, editorTextOf(next), 'user');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.text).toBe('shall');
    expect(anchors[0]!.index).toBe(editorTextOf(next).indexOf('shall'));
    // and the spec itself carries the ordinal derived from marked text
    expect(anchorSpecs(marked, rev, 'user')[0]!.occurrence).toBe(1);
  });

  it('context guard: editor text that no longer matches degrades to no anchor, never a wrong one', () => {
    const base = 'The tribunal must decide costs.\nThe respondent shall pay.';
    const next = 'The tribunal must decide costs.\nThe respondent must pay.';
    const { marked, rev } = typingMarked(base, next);
    // someone typed another "must" earlier, uncommitted: ordinal 2 now
    // points at the wrong word, context must refuse it
    const drifted = 'Must we must decide costs.The respondent must pay.';
    expect(chooseAnchors(marked, rev, drifted, 'user')).toEqual([]);
    expect(resolveAnchor(anchorSpecs(marked, rev, 'user')[0]!, drifted)).toBeNull();
  });
});

describe('honest degradation', () => {
  it('A4: punctuation-only insertion gets no inline anchor (margin note only)', () => {
    const base = 'Costs, fees and interest, are claimed.';
    const next = 'Costs, fees, and interest, are claimed.';
    const { marked, rev } = typingMarked(base, next);
    expect(chooseAnchors(marked, rev, next, 'user')).toEqual([]);
  });

  it('short needle (<3 chars) gets no inline anchor', () => {
    const base = 'The claim is due.';
    const next = 'The claim remains due.';
    const { marked, rev } = typingMarked(base, next);
    const b2 = 'Payment due now.';
    const n2 = 'Payment is due now.';
    const t2 = typingMarked(b2, n2);
    expect(chooseAnchors(t2.marked, t2.rev, n2, 'user')).toEqual([]);
    expect(chooseAnchors(marked, rev, next, 'user').length).toBeGreaterThan(0);
  });

  it('pure user deletion: the deleted half is not in the editor, so nothing is drawn elsewhere', () => {
    const base = 'The alleged dispute is alleged to be late.';
    const next = 'The dispute is alleged to be late.';
    const { marked, rev } = typingMarked(base, next);
    // old code fell back to the deleted half and struck the surviving
    // "alleged" — the wrong word, the wrong kind
    expect(chooseAnchors(marked, rev, next, 'user')).toEqual([]);
  });

  it('pure AI insertion: inserted half is not in the vault yet, nothing drawn', () => {
    const base = 'The dispute concerns payment.';
    const r = applySuggestion(base, '', 'alleged ', 'AI', {
      id: 'r1',
      source: 'ai',
      at: 4,
      cleanBase: true,
    });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    expect(chooseAnchors(r.text, rev, base, 'ai')).toEqual([]);
  });

  it('multi-block insertion anchors each block separately', () => {
    const base = 'Opening paragraph stands.\nClosing paragraph stands.';
    const next =
      'Opening paragraph stands.\nA must-read exhibit follows.\nThe respondent shall answer.\nClosing paragraph stands.';
    const { marked, rev } = typingMarked(base, next);
    const anchors = chooseAnchors(marked, rev, editorTextOf(next), 'user');
    expect(anchors.map((a) => a.text)).toEqual([
      'A must-read exhibit follows.',
      'The respondent shall answer.',
    ]);
    for (const a of anchors) {
      expect(editorTextOf(next).slice(a.index, a.index + a.text.length)).toBe(a.text);
    }
  });

  it('block-boundary whitespace diff still anchors the wording', () => {
    const base = 'First paragraph ends here.';
    const next = 'First paragraph ends here.\nChecked against the bundle.';
    const { marked, rev } = typingMarked(base, next);
    const anchors = chooseAnchors(marked, rev, editorTextOf(next), 'user');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.text).toBe('Checked against the bundle.');
  });
});

describe('accept/reject data is untouched by anchoring', () => {
  it('repeated-word typing revision accepts to final and rejects to original byte-for-byte', () => {
    const base = 'The tribunal must decide.\nThe respondent shall pay, shall appeal, shall comply.';
    const next = 'The tribunal must decide.\nThe respondent must pay, shall appeal, shall comply.';
    const out = applyTypingToState({ ...DEFAULT_DOC_REVISIONS }, base, next, {
      author: 'You',
      ts: '2026-12-21T00:00:00.000Z',
      baseVersion: 1,
    });
    const marked = out.state.marked!;
    const rev = parseRevisions(marked)[0]!;
    expect(chooseAnchors(marked, rev, editorTextOf(next), 'user')[0]!.occurrence).toBe(2);
    expect(acceptRevision(marked, rev.id).text).toBe(next);
    expect(rejectRevision(marked, rev.id).text).toBe(base);
    expect(plainText(marked, 'final')).toBe(next);
    expect(plainText(marked, 'original')).toBe(base);
  });
});
