// @vitest-environment happy-dom
// wave113: editor/ClickBelow.ts (never attacked before; grep of all
// karpathy-wave ledgers shows only candidate-list mentions, no wave test
// imports it). Encoded promise: "clicking the empty space under the last
// block starts a new line there". A modified click is not that click:
// ctrl/cmd-click is the multi-select/link gesture (MultiSelect.ts keeps
// the picked words across it, Extras.ts requires it for tags when
// editable), shift-click extends the selection, and on macOS ctrl-click
// is the context-menu gesture. But both entry points (the editor's own
// mousedown and the document-level click-under-page) check only
// button === 0, so a modified click in the empty space inserts a new
// paragraph, moves the cursor there and preventDefaults the gesture.
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../core/model';
import { createExtensions } from './editor/extensions';

vi.mock('./editor/bases', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  onPagesChange: () => () => {},
}));

let editor: Editor | null = null;
let scroller: HTMLElement | null = null;

function make(): Editor {
  scroller = document.createElement('div');
  scroller.className = 'page-scroll';
  const host = document.createElement('div');
  scroller.append(host);
  document.body.append(scroller);
  editor = new Editor({
    element: host,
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
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'last line' }] }],
    } as never,
  });
  return editor;
}

afterEach(() => {
  editor?.destroy();
  editor = null;
  scroller?.remove();
  scroller = null;
});

const blocks = (target: Editor): string[] =>
  ((target.getJSON() as DocNode).content ?? []).map(
    (child) => child.content?.[0]?.text ?? child.type,
  );

// happy-dom rects are all zero, so clientY 100 is below the last block
function press(target: HTMLElement, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('mousedown', {
    button: 0,
    clientX: 0,
    clientY: 100,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('wave113 click below the last block', () => {
  it.each([
    ['ctrl', { ctrlKey: true }],
    ['cmd', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
  ])('A %s-click in the empty space does not insert a line', (_name, init) => {
    const target = make();
    target.commands.setTextSelection(3);
    const event = press(target.view.dom, init);
    expect(blocks(target)).toEqual(['last line']);
    expect(event.defaultPrevented).toBe(false);
  });

  it('A5 ctrl-click under the page (outside the editor) does not insert a line', () => {
    const target = make();
    const event = press(scroller!, { ctrlKey: true });
    expect(blocks(target)).toEqual(['last line']);
    expect(event.defaultPrevented).toBe(false);
  });

  it('A6 shift-click under the page does not insert a line', () => {
    const target = make();
    press(scroller!, { shiftKey: true });
    expect(blocks(target)).toEqual(['last line']);
  });

  it('B1 plain click in the empty space still starts a new line', () => {
    const target = make();
    const event = press(target.view.dom);
    expect(blocks(target)).toEqual(['last line', 'paragraph']);
    expect(event.defaultPrevented).toBe(true);
  });

  it('B2 plain click under the page still starts a new line', () => {
    const target = make();
    press(scroller!);
    expect(blocks(target)).toEqual(['last line', 'paragraph']);
  });

  it('B3 right-button and above-the-end clicks insert nothing', () => {
    const target = make();
    press(target.view.dom, { button: 2 });
    press(target.view.dom, { clientY: -10 });
    expect(blocks(target)).toEqual(['last line']);
  });
});
