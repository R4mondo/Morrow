// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendMessage = vi.fn();
vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./ui', () => ({ toast: () => {}, openDialog: () => {} }));
vi.mock('./workspace', () => ({ getState: () => ({ pages: {}, docs: {} }) }));
vi.mock('./actions', () => ({ formatShortcut: () => '' }));
vi.mock('./editor/EditorMenus', () => ({ openHref: () => {} }));
vi.mock('./platform/desktop', () => ({
  desktop: {
    assistant: {
      settings: () =>
        Promise.resolve({
          model: 'm',
          hasKey: true,
          provider: 'x',
          providers: [{ id: 'x', label: 'X', needsKey: true }],
        }),
    },
  },
}));
vi.mock('./platform/preferences', () => ({
  getPreferences: () => ({ assistantWidth: 380 }),
  setPreferences: () => {},
  usePreferences: () => ({
    assistantWidth: 380,
    assistantWebSearch: false,
    assistantReasoning: false,
  }),
}));
vi.mock('./assistant/AssistantSettings', () => ({ SETTINGS_CHANGED: 'settings-changed' }));
vi.mock('./assistant/chat', () => ({
  answerProposal: () => {},
  newChat: () => {},
  sendMessage: (...args: unknown[]) => sendMessage(...args),
  stopTurn: () => {},
  undoChange: () => {},
  useChat: () => ({ items: [], busy: false }),
}));
vi.mock('./assistant/selection', () => ({
  clearSelection: () => {},
  useAttachedSelection: () => null,
}));

import { AssistantPanel } from './assistant/AssistantPanel';
import { SearchPicker } from './components/SearchPicker';

// wave116: wave115 uncertain (3) continued -- SearchPicker IME Enter and
// AssistantPanel Enter missing keyCode 229. SearchPicker's search box is a
// real CJK composition surface (block/language pickers in PageEditor) but
// its keydown had no IME guard at all: a composing Enter picked the active
// option and closed, composing arrows moved the active row away from the
// IME candidate list. Its own Popover already guards Escape with
// isComposing/keyCode 229. AssistantPanel guarded isComposing only, so an
// IME-confirming Enter reported as keyCode 229 (the signal shell/ime.ts and
// CommandPalette/Menu/FindBar all treat as IME-owned) submitted the
// half-composed question and cleared the box.
describe('wave116 search picker and assistant IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  const onPick = vi.fn();
  const onClose = vi.fn();

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const mountPicker = async () => {
    const anchor = document.createElement('button');
    document.body.append(anchor);
    await mount(
      createElement(SearchPicker, {
        anchor,
        options: [
          { value: 'text', label: 'Text' },
          { value: 'heading', label: 'Heading' },
          { value: 'quote', label: 'Quote' },
        ],
        value: 'text',
        label: 'Block type',
        onPick,
        onClose,
      }),
    );
    return document.querySelector<HTMLInputElement>('.search-picker-input')!;
  };
  const mountAssistant = async () => {
    await mount(createElement(AssistantPanel));
    // settings arrive async; ready enables the box
    await act(async () => {});
    const box = document.querySelector<HTMLTextAreaElement>('.assistant-input textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )!.set!;
      setter.call(box, '开庭日期');
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    return box;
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
  const activeLabel = () =>
    document.querySelector('.search-picker-list .is-active .search-picker-label')?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 picker: composing Enter (isComposing) does not pick or close', async () => {
    const input = await mountPicker();
    await key(input, { key: 'Enter', isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A2 picker: IME-confirming Enter (keyCode 229) does not pick or close', async () => {
    const input = await mountPicker();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A3 picker: composing ArrowDown does not move the active row', async () => {
    const input = await mountPicker();
    expect(activeLabel()).toBe('Text');
    await key(input, { key: 'ArrowDown', isComposing: true });
    expect(activeLabel()).toBe('Text');
    await key(input, { key: 'ArrowDown', keyCode: 229 });
    expect(activeLabel()).toBe('Text');
  });

  it('A4 assistant: IME-confirming Enter (keyCode 229) does not submit or clear', async () => {
    const box = await mountAssistant();
    await key(box, { key: 'Enter', keyCode: 229 });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(box.value).toBe('开庭日期');
  });

  it('B1 picker: plain ArrowDown then Enter still picks', async () => {
    const input = await mountPicker();
    await key(input, { key: 'ArrowDown' });
    expect(activeLabel()).toBe('Heading');
    await key(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('heading');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('B2 assistant: composing Enter stays, plain Enter submits once', async () => {
    const box = await mountAssistant();
    await key(box, { key: 'Enter', isComposing: true });
    expect(sendMessage).not.toHaveBeenCalled();
    await key(box, { key: 'Enter' });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith('开庭日期');
    expect(box.value).toBe('');
  });
});
