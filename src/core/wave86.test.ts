import { describe, expect, it } from 'vitest';
import { anchorSlice, replaceAnchorSlice } from './anchors';
import { markdownToDoc } from './markdown/parse';
import { docToMarkdown } from './markdown/serialize';
import type { DocNode } from './model';

const para = (text: string): DocNode =>
  text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph', content: [] };
const page = () => markdownToDoc('Intro\n\nShared words ^abc123\n\nTail\n');
// what survives a save to disk and a reload
const reloaded = (doc: DocNode) => markdownToDoc(docToMarkdown(doc));

describe('wave86: a synced block keeps its ^id through the edit', () => {
  it('A1 id lands on the first paragraph with words, not a leading empty line', () => {
    const next = replaceAnchorSlice(page(), '^abc123', [para(''), para('Hello again')])!;
    expect(anchorSlice(reloaded(next), '^abc123')?.content?.[0]?.content?.[0]?.text).toBe('Hello again');
  });

  it('A2 a whitespace-only first line does not take the id either', () => {
    const next = replaceAnchorSlice(page(), '^abc123', [para('   '), para('Hello again')])!;
    expect(anchorSlice(reloaded(next), '^abc123')?.content?.[0]?.content?.[0]?.text).toBe('Hello again');
  });

  it('A3 an empty line nested in a quote does not steal the id from later words', () => {
    const quote: DocNode = { type: 'blockquote', content: [para('')] };
    const next = replaceAnchorSlice(page(), '^abc123', [quote, para('Hello again')])!;
    expect(anchorSlice(reloaded(next), '^abc123')?.content?.[0]?.content?.[0]?.text).toBe('Hello again');
  });

  it('A4 turning the block into a heading does not lose the anchor in-session', () => {
    const heading: DocNode = {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Now a heading' }],
    };
    const next = replaceAnchorSlice(page(), '^abc123', [heading])!;
    expect(anchorSlice(next, '^abc123')?.content?.[0]?.type).toBe('heading');
    // and the next edit still finds its way home instead of being dropped
    expect(replaceAnchorSlice(next, '^abc123', [para('Back to words')])).not.toBeNull();
  });

  it('B1 an ordinary edit keeps the id on its paragraph, on disk too', () => {
    const next = replaceAnchorSlice(page(), '^abc123', [para('Shared and changed')])!;
    expect(docToMarkdown(next)).toContain('Shared and changed ^abc123');
    expect(anchorSlice(reloaded(next), '^abc123')).not.toBeNull();
  });

  it('B2 a block edited into a list keeps the id on the first item words', () => {
    const list: DocNode = {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [para('First item')] }],
    };
    const next = replaceAnchorSlice(page(), '^abc123', [list])!;
    expect(anchorSlice(reloaded(next), '^abc123')?.content?.[0]?.content?.[0]?.text).toBe('First item');
  });

  it('B3 heading sections and missing anchors behave as before', () => {
    const doc = markdownToDoc('# Plan\n\n## Goals\n\nShip it\n\n### Detail\n\nMore\n\n## Later\n\nAfter\n');
    expect(anchorSlice(doc, 'goals')?.content?.map((node) => node.type)).toEqual([
      'heading',
      'paragraph',
      'heading',
      'paragraph',
    ]);
    expect(replaceAnchorSlice(doc, '^gone', [para('x')])).toBeNull();
    expect(anchorSlice(doc, 'missing')).toBeNull();
  });

  it('C1 a code-block-only edit keeps the anchor in-session too', () => {
    const code: DocNode = { type: 'codeBlock', content: [{ type: 'text', text: 'run()' }] };
    const next = replaceAnchorSlice(page(), '^abc123', [code])!;
    expect(anchorSlice(next, '^abc123')?.content?.[0]?.type).toBe('codeBlock');
  });

  it('C2 a hard-break-only first line does not take the id', () => {
    const blank: DocNode = { type: 'paragraph', content: [{ type: 'hardBreak' }] };
    const next = replaceAnchorSlice(page(), '^abc123', [blank, para('Hello again')])!;
    expect(anchorSlice(reloaded(next), '^abc123')?.content?.[0]?.content?.[0]?.text).toBe('Hello again');
  });

  it('C3 words before an empty line keep the id where they are', () => {
    const next = replaceAnchorSlice(page(), '^abc123', [para('Hello again'), para('')])!;
    expect(docToMarkdown(next)).toContain('Hello again ^abc123');
  });

  it('C4 an all-empty edit still carries the id in-session', () => {
    const next = replaceAnchorSlice(page(), '^abc123', [para('')])!;
    expect(anchorSlice(next, '^abc123')).not.toBeNull();
  });

  it('C5 duplicate headings resolve to the first, for slice and replace alike', () => {
    const doc = markdownToDoc('## Goals\n\nFirst\n\n## Goals\n\nSecond\n');
    expect(anchorSlice(doc, 'Goals')?.content?.[1]?.content?.[0]?.text).toBe('First');
    const next = replaceAnchorSlice(doc, 'Goals', [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Goals' }] },
      para('Edited'),
    ])!;
    expect(docToMarkdown(next)).toContain('Edited');
    expect(docToMarkdown(next)).toContain('Second');
    expect(docToMarkdown(next)).not.toContain('First');
  });
});
