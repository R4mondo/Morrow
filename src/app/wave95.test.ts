// @vitest-environment happy-dom
// wave95: editor/BlockHandle.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "BlockHandle").
// Encoded promise: "every block in a column is a block of its own" and
// "every line inside an open toggle" (innerBlock), and selectionBlocks in
// EditorMenus picks "the innermost item of a list, or block directly in a
// column, a toggle or the page". But movableBlock, which Alt+Shift+Arrow
// and the block menu's Move up/down actually use, only knows list items:
// with a plain text cursor inside a column or toggle it falls back to
// depth 1 and moves the whole columns/details block instead of the line.
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../core/model';
import { moveBlock } from './editor/BlockHandle';
import { createExtensions } from './editor/extensions';

vi.mock('./editor/bases', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  onPagesChange: () => () => {},
}));

let editor: Editor | null = null;

function make(content: unknown): Editor {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: createExtensions({
      onBlockMenu: () => {},
      resolvePage: () => null,
      openTag: () => {},
      createChild: () => null,
      openDate: () => {},
      pages: () => [],
      findPages: () => [],
      createPage: () => null,
      renderEmbed: () => {},
    } as never),
    content: content as never,
  });
  return editor;
}

afterEach(() => {
  editor?.destroy();
  editor = null;
});

const p = (text: string) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const col = (...blocks: unknown[]) => ({ type: 'column', content: blocks });
const cols = (...columns: unknown[]) => ({ type: 'columns', content: columns });
const texts = (node: DocNode): string[] =>
  (node.content ?? []).map((child) => child.content?.[0]?.text ?? child.type);
const doc = (target: Editor) => target.getJSON() as DocNode;

// put the cursor inside the paragraph holding `word`
function cursorIn(target: Editor, word: string): void {
  let at: number | null = null;
  target.state.doc.descendants((node, pos) => {
    if (at !== null) return false;
    if (node.isText && node.text?.includes(word)) at = pos + 1;
    return true;
  });
  if (at === null) throw new Error(`no ${word}`);
  target.commands.setTextSelection(at);
}

describe('wave95 moveBlock moves the innermost block', () => {
  it('A1 cursor in a column line moves that line within its column, not the whole columns', () => {
    const target = make({
      type: 'doc',
      content: [cols(col(p('One'), p('Two')), col(p('Side'))), p('After')],
    });
    cursorIn(target, 'One');
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(true);
    const columns = doc(target).content![0]!;
    expect(columns.type).toBe('columns');
    expect(texts(columns.content![0]!)).toEqual(['Two', 'One']);
    expect(texts(doc(target))).toEqual(['columns', 'After']);
  });

  it('A2 cursor in the last column line cannot move down past its column into the page', () => {
    const target = make({
      type: 'doc',
      content: [cols(col(p('One'), p('Two')), col(p('Side'))), p('After')],
    });
    cursorIn(target, 'Two');
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(false);
    expect(texts(doc(target))).toEqual(['columns', 'After']);
  });

  it('A3 cursor in a toggle line moves that line within the toggle, not the whole toggle', () => {
    const target = make({
      type: 'doc',
      content: [
        {
          type: 'details',
          attrs: { open: true },
          content: [
            { type: 'detailsSummary', content: [{ type: 'text', text: 'Title' }] },
            { type: 'detailsContent', content: [p('Inside one'), p('Inside two')] },
          ],
        },
        p('After'),
      ],
    });
    cursorIn(target, 'Inside one');
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(true);
    const details = doc(target).content![0]!;
    expect(details.type).toBe('details');
    expect(texts(details.content![1]!)).toEqual(['Inside two', 'Inside one']);
    expect(texts(doc(target))).toEqual(['details', 'After']);
  });

  it('B1 a top-level line still swaps with its neighbour and keeps the cursor in it', () => {
    const target = make({ type: 'doc', content: [p('First'), p('Second')] });
    cursorIn(target, 'First');
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(true);
    expect(texts(doc(target))).toEqual(['Second', 'First']);
    expect(target.state.selection.$from.parent.textContent).toBe('First');
  });

  it('B2 a list item still moves as a whole item', () => {
    const item = (text: string) => ({ type: 'listItem', content: [p(text)] });
    const target = make({
      type: 'doc',
      content: [{ type: 'bulletList', content: [item('Alpha'), item('Beta')] }],
    });
    cursorIn(target, 'Alpha');
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(true);
    const list = doc(target).content![0]!;
    expect(list.content!.map((li) => li.content![0]!.content![0]!.text)).toEqual(['Beta', 'Alpha']);
  });

  it('C1 a column line moves up within its column and the cursor follows', () => {
    const target = make({
      type: 'doc',
      content: [p('Before'), cols(col(p('One'), p('Two')), col(p('Side')))],
    });
    cursorIn(target, 'Two');
    expect(moveBlock(target.state, target.view.dispatch, -1)).toBe(true);
    const columns = doc(target).content![1]!;
    expect(texts(columns.content![0]!)).toEqual(['Two', 'One']);
    expect(target.state.selection.$from.parent.textContent).toBe('Two');
  });

  it('C2 the toggle summary line does not swap with the toggle body', () => {
    const target = make({
      type: 'doc',
      content: [
        {
          type: 'details',
          attrs: { open: true },
          content: [
            { type: 'detailsSummary', content: [{ type: 'text', text: 'Title' }] },
            { type: 'detailsContent', content: [p('Inside')] },
          ],
        },
        p('After'),
      ],
    });
    cursorIn(target, 'Title');
    // the summary is the toggle's own line: moving means moving the toggle
    expect(moveBlock(target.state, target.view.dispatch, 1)).toBe(true);
    expect(texts(doc(target))).toEqual(['After', 'details']);
  });
});
