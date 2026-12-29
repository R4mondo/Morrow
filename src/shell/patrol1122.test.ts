// Patrol 1122 P2 (kimi26, self-attack): outline jump misalignment,
// Escape without IME guard, clampLevel NaN. E1/E2/E3 were closed in
// 2d4b363; clampLevel NaN was fixed there too, so its case below is
// a regression pin, the other two were red before this slice.
// wordCount/selection corners stay registered, not fixed here.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { docToMarkdown } from '../core/markdown/serialize';
import type { DocNode } from '../core/model';
import { headingJumpIndex, outlineHeadings } from './inlineRevision';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');

const heading = (level: number, content: DocNode[]): DocNode => ({
  type: 'heading',
  attrs: { level },
  content,
});
const text = (t: string): DocNode => ({ type: 'text', text: t });

describe('patrol 1122 P2', () => {
  it('outline and DOM share one source: nested and non-text headings cannot shift the jump', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [
        heading(1, [text('Facts')]),
        {
          type: 'callout',
          content: [heading(2, [text('Nested')]), { type: 'paragraph', content: [text('body')] }],
        },
        {
          type: 'blockquote',
          content: [heading(2, [{ type: 'pageLink', attrs: { label: 'Exhibit A', target: 'Exhibit A' } }])],
        },
        heading(2, [{ type: 'inlineMath', attrs: { latex: 'x^2' } }]),
        heading(2, []),
        heading(2, [text('   ')]),
        heading(1, [text('Law')]),
      ],
    };
    const outline = outlineHeadings(doc);
    expect(outline.map((h) => h.text)).toEqual(['Facts', 'Nested', 'Exhibit A', 'x^2', 'Law']);
    expect(outline.map((h) => h.level)).toEqual([1, 2, 2, 2, 1]);
    // DOM holds every heading in document order, empties included;
    // clicking Law (outline 4) must land on Law (DOM 6), not Nested
    const dom = ['Facts', 'Nested', 'Exhibit A', 'x2', '', '   ', 'Law'];
    expect(headingJumpIndex(dom, 0)).toBe(0);
    expect(headingJumpIndex(dom, 1)).toBe(1);
    expect(headingJumpIndex(dom, 4)).toBe(6);
    expect(headingJumpIndex(dom, 5)).toBe(-1);
    // Shell builds the outline from the same helper, not top-level only
    expect(shell).toContain('outlineHeadings(state.docs[open.id])');
  });

  it('Escape closing the revision popover respects IME composition', () => {
    // same double guard as EditorMenus: Esc that cancels composition
    // (or was already handled) must not also close the popover
    expect(shell).toMatch(
      /if \(e\.key === 'Escape' && !e\.isComposing && !e\.defaultPrevented\) setOpenRev\(null\)/,
    );
  });

  it('clampLevel: NaN heading keeps its marker (pin, fixed in 2d4b363)', () => {
    const doc = (level: unknown): DocNode => ({
      type: 'doc',
      content: [{ type: 'heading', attrs: { level }, content: [text('Facts')] }],
    });
    expect(docToMarkdown(doc(NaN))).toBe('# Facts\n');
    expect(docToMarkdown(doc(Infinity))).toBe('# Facts\n');
    expect(docToMarkdown(doc(0))).toBe('# Facts\n');
    expect(docToMarkdown(doc(99))).toBe('###### Facts\n');
    expect(docToMarkdown(doc(2.5))).toBe('## Facts\n');
    expect(docToMarkdown(doc('3'))).toBe('# Facts\n');
  });
});
