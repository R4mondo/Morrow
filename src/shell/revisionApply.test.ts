import { describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { applyRevision } from './revisionApply';
import type { RevisionRequest } from './revisionApply';

const doc = (): DocNode => ({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Findings of Fact' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '18. Vostrel requested a change of bank details.' },
        { type: 'text', text: ' See C-3.', marks: [{ type: 'bold' }] },
      ],
    },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep me' }] }] },
      ],
    },
  ],
});

const req = (patch: Partial<RevisionRequest> = {}): RevisionRequest => ({
  requestId: 'r1',
  documentId: 'doc1',
  baseVersion: 100,
  actor: 'ai',
  from: 'Vostrel requested',
  to: 'An email purporting to be from Vostrel requested',
  ...patch,
});

describe('applyRevision (stale-snapshot guard)', () => {
  it('applies into the current doc and preserves structure and marks', () => {
    const before = doc();
    const r = applyRevision(before, 100, req(), 'doc1');
    expect(r.status).toBe('applied');
    if (r.status !== 'applied') return;
    expect(r.versionMoved).toBe(false);
    expect(r.doc.content?.[0]?.type).toBe('heading');
    expect(r.doc.content?.[2]?.type).toBe('bulletList');
    expect(r.doc.content?.[1]?.content?.[0]?.text).toContain('An email purporting to be from Vostrel requested');
    expect(r.doc.content?.[1]?.content?.[1]?.marks).toEqual([{ type: 'bold' }]);
    // input tree untouched
    expect(before.content?.[1]?.content?.[0]?.text).toContain('18. Vostrel requested');
  });

  it('concurrent edit elsewhere: applies to the latest doc, flags versionMoved', () => {
    const latest = doc();
    latest.content![2]!.content![0]!.content![0]!.content![0]!.text = 'Edited while pending';
    const r = applyRevision(latest, 200, req(), 'doc1');
    expect(r.status).toBe('applied');
    if (r.status !== 'applied') return;
    expect(r.versionMoved).toBe(true);
    expect(JSON.stringify(r.doc)).toContain('Edited while pending');
    expect(JSON.stringify(r.doc)).toContain('An email purporting');
  });

  it('target text edited away: conflict, nothing written', () => {
    const latest = doc();
    latest.content![1]!.content![0]!.text = '18. The sender requested a change.';
    const r = applyRevision(latest, 200, req(), 'doc1');
    expect(r.status).toBe('conflict');
  });

  it('target text now duplicated: conflict instead of guessing', () => {
    const latest = doc();
    latest.content!.push({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Again: Vostrel requested.' }],
    });
    expect(applyRevision(latest, 200, req(), 'doc1').status).toBe('conflict');
  });

  it('cross-document and versionless requests are rejected', () => {
    expect(applyRevision(doc(), 100, req({ documentId: 'other' }), 'doc1').status).toBe('rejected');
    expect(applyRevision(doc(), 100, req({ baseVersion: Number.NaN }), 'doc1').status).toBe('rejected');
    expect(applyRevision(undefined, 100, req(), 'doc1').status).toBe('conflict');
  });
});
