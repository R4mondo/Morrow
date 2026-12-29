// wave60 (kimi26): revisionApply exact-once guard. The module header
// promises the phrase must occur exactly once in the latest doc,
// otherwise the write is refused, never guessed. Attack: occurrences
// the within-node, non-overlapping count cannot see — (1) overlapping
// occurrences in one text node ("the the" inside "the the the" is two
// occurrences, counted as one, first silently replaced); (2) a second
// occurrence split across a mark boundary (bold) or a hardBreak, which
// docText() joins into the plain text the suggestion was made on, so
// the arbitrator saw the revision there — while a plain duplicate
// elsewhere is the one silently rewritten on accept.
import { describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { applyRevision } from './revisionApply';
import type { RevisionRequest } from './revisionApply';

const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const text = (t: string, marks?: DocNode['marks']): DocNode => ({
  type: 'text',
  text: t,
  ...(marks ? { marks } : {}),
});
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });
const req = (patch: Partial<RevisionRequest> = {}): RevisionRequest => ({
  requestId: 'r1',
  documentId: 'doc1',
  baseVersion: 100,
  actor: 'ai',
  from: 'Vostrel requested',
  to: 'An email purporting to be from Vostrel requested',
  ...patch,
});

describe('wave60 revisionApply exact-once', () => {
  it('overlapping occurrences in one node are ambiguous: conflict, nothing written', () => {
    const d = doc(para(text('the the the bank details changed.')));
    const r = applyRevision(d, 100, req({ from: 'the the', to: 'the' }), 'doc1');
    expect(r.status).toBe('conflict');
  });

  it('a mark-split occurrence plus a plain duplicate: conflict, not rewrite the plain one', () => {
    const d = doc(
      para(text('18. Vostrel '), text('requested', [{ type: 'bold' }]), text(' a change.')),
      para(text('Later, Vostrel requested again.')),
    );
    const r = applyRevision(d, 200, req(), 'doc1');
    expect(r.status).toBe('conflict');
  });

  it('a hardBreak-split occurrence plus a plain duplicate: conflict', () => {
    const d = doc(
      para(text('18. Vostrel '), { type: 'hardBreak' }, text('requested a change.')),
      para(text('Later, Vostrel requested again.')),
    );
    expect(applyRevision(d, 200, req(), 'doc1').status).toBe('conflict');
  });

  it('pins: split-only occurrence stays conflict; exact-once still applies', () => {
    const split = doc(para(text('Vostrel '), text('requested', [{ type: 'bold' }])));
    expect(applyRevision(split, 100, req(), 'doc1').status).toBe('conflict');
    const once = doc(para(text('18. Vostrel requested a change.')));
    const r = applyRevision(once, 100, req(), 'doc1');
    expect(r.status).toBe('applied');
    if (r.status === 'applied')
      expect(JSON.stringify(r.doc)).toContain('An email purporting to be from Vostrel requested');
  });

  it('pin: phrase across a paragraph boundary is not an occurrence', () => {
    const d = doc(para(text('Vostrel ')), para(text('requested a change.')));
    expect(applyRevision(d, 100, req(), 'doc1').status).toBe('conflict');
  });

  it('re-attack from another angle: split occurrence in a list item plus plain duplicate', () => {
    const d = doc(
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [para(text('Vostrel '), text('requested', [{ type: 'italic' }]))],
          },
        ],
      },
      para(text('Vostrel requested.')),
    );
    expect(applyRevision(d, 200, req(), 'doc1').status).toBe('conflict');
  });
});
