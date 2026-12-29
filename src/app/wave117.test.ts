// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./ui', () => ({
  toast: () => {},
  openDialog: () => {},
  closeDialog: () => {},
  dismissToast: () => {},
  useUi: () => ({}),
}));
vi.mock('./platform/desktop', () => ({ desktop: null, dialogOpened: () => () => {} }));
vi.mock('./platform/files', () => ({ pickFiles: () => Promise.resolve([]) }));
vi.mock('./customEmoji', () => ({
  CUSTOM_PREFIX: 'emoji:',
  addCustomEmoji: () => Promise.resolve(null),
  removeCustomEmoji: () => Promise.resolve(),
  emojiName: (text: string) => text.trim().toLowerCase(),
  customEmoji: () => null,
  useCustomEmoji: () => [{ name: 'logo', path: 'logo.png', url: 'blob:logo' }],
}));

import { EmojiPicker } from './components/EmojiPicker';
import { Select } from './components/Select';

// wave117: wave116 uncertain continued -- Select and EmojiPicker search
// boxes are real CJK composition surfaces (Select search appears once a
// list passes 8 options, e.g. model/language pickers; EmojiPicker has
// emoji/icon/custom search inputs) but their keydown handlers had no IME
// guard at all, unlike SearchPicker/CommandPalette/Popover which treat
// isComposing and keyCode 229 as IME-owned (shell/ime.ts). A composing
// Enter picked the first/active entry and closed; composing arrows in
// Select moved the active row away from the IME candidate list.
describe('wave117 select and emoji picker IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  const onChange = vi.fn();
  const onPick = vi.fn();

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const mountSelect = async () => {
    const options = Array.from({ length: 10 }, (_, i) => ({
      value: `opt${i}`,
      label: `Option ${i}`,
    }));
    await mount(
      createElement(Select<string>, {
        value: 'opt0',
        options,
        onChange,
        label: 'Model',
      }),
    );
    const button = document.querySelector<HTMLButtonElement>('.select-button')!;
    await act(async () => {
      button.click();
    });
    return document.querySelector<HTMLInputElement>('.select-search input')!;
  };
  const mountEmojiIcons = async () => {
    // current flat icon opens the picker on the icons tab, whose search
    // input is synchronous (no async emoji data load)
    await mount(
      createElement(EmojiPicker, { title: 'Icon', current: 'icon:briefcase', onPick }),
    );
    return document.querySelector<HTMLInputElement>('.emoji-top input')!;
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
    document.querySelector('.select-options .is-active .select-option-text span')?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = () => {};
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 select: composing Enter (isComposing) does not pick or close', async () => {
    const input = await mountSelect();
    await key(input, { key: 'ArrowDown' });
    expect(activeLabel()).toBe('Option 1');
    await key(input, { key: 'Enter', isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector('.select-options')).not.toBeNull();
  });

  it('A2 select: IME-confirming Enter (keyCode 229) does not pick or close', async () => {
    const input = await mountSelect();
    await key(input, { key: 'ArrowDown' });
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector('.select-options')).not.toBeNull();
  });

  it('A3 select: composing ArrowDown does not move the active row', async () => {
    const input = await mountSelect();
    expect(activeLabel()).toBe('Option 0');
    await key(input, { key: 'ArrowDown', isComposing: true });
    expect(activeLabel()).toBe('Option 0');
    await key(input, { key: 'ArrowDown', keyCode: 229 });
    expect(activeLabel()).toBe('Option 0');
  });

  it('A4 emoji icons: composing Enter (isComposing) does not pick', async () => {
    const input = await mountEmojiIcons();
    await key(input, { key: 'Enter', isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('A5 emoji icons: IME-confirming Enter (keyCode 229) does not pick', async () => {
    const input = await mountEmojiIcons();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('A6 emoji mine: composing Enter (both forms) does not pick', async () => {
    await mount(
      createElement(EmojiPicker, { title: 'Icon', current: 'emoji:logo', onPick }),
    );
    const input = document.querySelector<HTMLInputElement>('.emoji-top input')!;
    await key(input, { key: 'Enter', isComposing: true });
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(onPick).not.toHaveBeenCalled();
    await key(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('emoji:logo');
  });

  it('B1 select: plain ArrowDown then Enter still picks and closes', async () => {
    const input = await mountSelect();
    await key(input, { key: 'ArrowDown' });
    expect(activeLabel()).toBe('Option 1');
    await key(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('opt1');
    expect(document.querySelector('.select-options')).toBeNull();
  });

  it('B2 emoji icons: plain Enter still picks the first icon', async () => {
    const input = await mountEmojiIcons();
    await key(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(String(onPick.mock.calls[0]![0])).toMatch(/^icon:/);
  });
});
