// Demo key-path check (kimi26, 2026-12-21): imported exhibit pages
// start with a fileAttachment block. Typing a new paragraph at the
// top of such a page, then Reject, must write back — the block
// splice used to refuse forever because the non-text block produced
// a phantom empty line that docText never emits.
import { describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { applyPlainTextChangeToDoc } from './trackchanges';

const para = (text: string): DocNode => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});
const attachment: DocNode = {
  type: 'fileAttachment',
  attrs: { fileId: 'f1', name: 'C-1-delivery-note.txt', size: 79 },
};
const typesOf = (doc: DocNode): string[] => (doc.content ?? []).map((b) => b.type);
const textsOf = (doc: DocNode): string[] =>
  (doc.content ?? []).map((block) =>
    (block.content ?? []).map((child) => child.text ?? '').join(''),
  );

describe('revision write-back on imported exhibit pages (attachment block)', () => {
  it('rejecting a paragraph typed above the attachment removes only it', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [para('Allegedly,'), attachment, para('Synthetic exhibit A.')],
    };
    const out = applyPlainTextChangeToDoc(
      doc,
      'Allegedly,\nSynthetic exhibit A.',
      'Synthetic exhibit A.',
    );
    expect(out).not.toBeNull();
    expect(typesOf(out!)).toEqual(['fileAttachment', 'paragraph']);
    expect(textsOf(out!)).toEqual(['', 'Synthetic exhibit A.']);
  });

  it('restoring a deleted paragraph below the attachment keeps it', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [attachment, para('Synthetic exhibit A.')],
    };
    const out = applyPlainTextChangeToDoc(
      doc,
      'Synthetic exhibit A.',
      'Allegedly,\nSynthetic exhibit A.',
    );
    expect(out).not.toBeNull();
    expect(typesOf(out!)).toEqual(['fileAttachment', 'paragraph', 'paragraph']);
    expect(textsOf(out!)).toEqual(['', 'Allegedly,', 'Synthetic exhibit A.']);
  });

  it('deleting the paragraph below the attachment keeps the attachment', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [para('Intro.'), attachment, para('Synthetic exhibit A.')],
    };
    const out = applyPlainTextChangeToDoc(
      doc,
      'Intro.\nSynthetic exhibit A.',
      'Intro.',
    );
    expect(out).not.toBeNull();
    expect(typesOf(out!)).toEqual(['paragraph', 'fileAttachment']);
  });

  it('a span crossing the attachment still refuses rather than dropping it', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [para('Intro.'), attachment, para('Synthetic exhibit A.')],
    };
    const out = applyPlainTextChangeToDoc(
      doc,
      'Intro.\nSynthetic exhibit A.',
      'Replacement only.',
    );
    expect(out).toBeNull();
  });
});
