// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.fn();
const stepFind = vi.fn();
const replaceCurrent = vi.fn();
vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en' }));
vi.mock('./ui', () => ({ toast: () => {} }));
vi.mock('./workspace', () => ({
  useWorkspace: () => ({ pages: {}, docs: {} }),
  getSession: () => ({ unreadable: [] }),
  run: (...args: unknown[]) => run(...args),
}));
vi.mock('./tagColors', () => ({ useTagColors: () => {} }));
vi.mock('./router', () => ({ navigate: () => {}, openPage: () => {} }));
vi.mock('../core/model', () => ({ displayTitle: (page: { title: string }) => page.title }));
vi.mock('../core/tags', () => ({
  tagClass: () => '',
  collectTags: () => [{ tag: '开庭记录', pages: [{}, {}] }],
  pagesWithTag: () => [],
}));
vi.mock('../core/tree', () => ({ ancestorsOf: () => [] }));
vi.mock('../core/vault/frontmatter', () => ({
  normalizeTag: (tag: string) => (tag.trim() ? tag.trim() : null),
}));
vi.mock('./components/TopBar', () => ({
  TopBar: ({ children }: { children?: unknown }) => createElement('div', null, children as never),
}));
vi.mock('./components/Sidebar', () => ({ PageIcon: () => null }));
vi.mock('./components/primitives', () => ({
  relativeTime: () => '',
  useShowMore: (items: unknown[]) => ({ shown: items, more: null }),
}));
vi.mock('./components/TagColorMenu', () => ({ TagColorMenu: () => null }));
vi.mock('@tiptap/react', () => ({
  useEditorState: (opts: {
    editor: unknown;
    selector: (arg: { editor: unknown }) => unknown;
  }) => opts.selector({ editor: opts.editor }),
}));
vi.mock('./editor/Blocks', () => ({
  getFindState: () => ({
    matches: [{}, {}],
    current: 0,
    regex: false,
    caseSensitive: false,
    range: null,
  }),
  replaceAll: () => 0,
  replaceCurrent: (...args: unknown[]) => replaceCurrent(...args),
  setFindQuery: () => {},
  setFindRange: () => {},
  stepFind: (...args: unknown[]) => stepFind(...args),
}));

import { PageTags } from './components/TagsView';
import { FindBar } from './editor/FindBar';

// wave111: wave110 uncertain (1) continued -- FindBar and the PageTags tag
// input. Both own text inputs where CJK composition really happens, with no
// IME guard: composing Escape closed the whole find bar / discarded the tag
// draft, composing Enter stepped to the next match, replaced the current
// match in the document, or saved a tag. Same signals as shell/ime.ts and
// the Dialog/Menu/Popover/palette/Journal/Templates precedents:
// nativeEvent.isComposing or keyCode 229 means the IME owns the key.
describe('wave111 find bar and tag input IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  const onClose = vi.fn();

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const fakeEditor = () =>
    ({
      isDestroyed: false,
      isEditable: true,
      state: {},
      view: { dispatch: vi.fn(), dom: document.createElement('div') },
      commands: { focus: vi.fn(), undo: vi.fn() },
    }) as never;
  const mountFind = async () => {
    await mount(
      createElement(FindBar, { editor: fakeEditor(), seed: { text: '开庭', n: 1 }, onClose }),
    );
    return document.querySelector<HTMLInputElement>('.find-input')!;
  };
  const openReplacement = async () => {
    const toggle = document.querySelector<HTMLButtonElement>(
      'button[aria-label="editor.replace"]',
    )!;
    await act(async () => {
      toggle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    return document.querySelectorAll<HTMLInputElement>('.find-input')[1]!;
  };
  const mountTags = async () => {
    await mount(
      createElement(PageTags, {
        page: { id: 'p1', title: '案卷', tags: ['现有'] } as never,
        editable: true,
      }),
    );
    const add = document.querySelector<HTMLButtonElement>('.add-tag')!;
    await act(async () => {
      add.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    const input = document.querySelector<HTMLInputElement>('.tag-input')!;
    await type(input, '开庭');
    return input;
  };
  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )!.set!;
      setter.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const key = async (target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) => {
    const event = new window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };

  beforeEach(() => {
    run.mockClear();
    stepFind.mockClear();
    replaceCurrent.mockClear();
    onClose.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 find: composing Escape does not close the bar', async () => {
    const input = await mountFind();
    await key(input, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A2 find: Escape with keyCode 229 does not close the bar', async () => {
    const input = await mountFind();
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A3 find: composing Enter does not step to the next match', async () => {
    const input = await mountFind();
    await key(input, { key: 'Enter', isComposing: true });
    expect(stepFind).not.toHaveBeenCalled();
  });

  it('A4 find: Enter with keyCode 229 does not step', async () => {
    const input = await mountFind();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(stepFind).not.toHaveBeenCalled();
  });

  it('A5 find: composing Enter in replacement does not replace the match', async () => {
    await mountFind();
    const replacement = await openReplacement();
    await type(replacement, '听证');
    await key(replacement, { key: 'Enter', isComposing: true });
    expect(replaceCurrent).not.toHaveBeenCalled();
  });

  it('A6 find: Escape 229 in replacement does not close the bar', async () => {
    await mountFind();
    const replacement = await openReplacement();
    await key(replacement, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A7 tags: composing Escape keeps the draft input open', async () => {
    const input = await mountTags();
    await key(input, { key: 'Escape', isComposing: true });
    expect(document.querySelector<HTMLInputElement>('.tag-input')?.value).toBe('开庭');
  });

  it('A8 tags: Escape with keyCode 229 keeps the draft', async () => {
    const input = await mountTags();
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(document.querySelector<HTMLInputElement>('.tag-input')?.value).toBe('开庭');
  });

  it('A9 tags: composing Enter does not save a tag', async () => {
    const input = await mountTags();
    await key(input, { key: 'Enter', isComposing: true });
    expect(run).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('.tag-input')?.value).toBe('开庭');
  });

  it('A10 tags: Enter with keyCode 229 does not save a tag', async () => {
    const input = await mountTags();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(run).not.toHaveBeenCalled();
  });

  it('B1 find: plain Escape still closes the bar', async () => {
    const input = await mountFind();
    await key(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('B2 find: plain Enter still steps to the next match', async () => {
    const input = await mountFind();
    await key(input, { key: 'Enter' });
    expect(stepFind).toHaveBeenCalledTimes(1);
  });

  it('B3 find: plain Enter in replacement still replaces', async () => {
    await mountFind();
    const replacement = await openReplacement();
    await type(replacement, '听证');
    await key(replacement, { key: 'Enter' });
    expect(replaceCurrent).toHaveBeenCalledTimes(1);
  });

  it('B4 tags: plain Escape still discards the draft', async () => {
    const input = await mountTags();
    await key(input, { key: 'Escape' });
    expect(document.querySelector('.tag-input')).toBeNull();
  });

  it('B5 tags: plain Enter still adds the suggested tag', async () => {
    const input = await mountTags();
    await key(input, { key: 'Enter' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({
      type: 'page.setTags',
      tags: ['现有', '开庭记录'],
    });
  });

  it('C1 tags: composing Escape then plain Escape discards once', async () => {
    const input = await mountTags();
    await key(input, { key: 'Escape', isComposing: true });
    expect(document.querySelector<HTMLInputElement>('.tag-input')?.value).toBe('开庭');
    await key(document.querySelector<HTMLInputElement>('.tag-input')!, { key: 'Escape' });
    expect(document.querySelector('.tag-input')).toBeNull();
  });

  it('C2 find: composing Enter then plain Enter steps once', async () => {
    const input = await mountFind();
    await key(input, { key: 'Enter', isComposing: true });
    expect(stepFind).not.toHaveBeenCalled();
    await key(input, { key: 'Enter' });
    expect(stepFind).toHaveBeenCalledTimes(1);
  });
});
