// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setUi = vi.fn();
const runAction = vi.fn();
vi.mock('./ui', () => ({
  dismissToast: () => {},
  useUi: () => ({ toasts: [] }),
  getUi: () => ({ paletteForSide: false }),
  setUi: (...args: unknown[]) => setUi(...args),
}));
vi.mock('./platform/desktop', () => ({ dialogOpened: () => () => {} }));
vi.mock('./i18n', () => ({
  getLocale: () => 'en',
  t: (key: string) => key,
  useTranslation: () => ({
    t: (key: string) => key,
    tAction: (_id: string, label: string) => label,
  }),
}));
vi.mock('../core/model', () => ({ displayTitle: (page: { title: string }) => page.title }));
vi.mock('../core/search', () => ({
  foldText: (text: string) => text.toLowerCase(),
  searchWorkspace: () => [],
}));
vi.mock('../core/tree', () => ({ ancestorsOf: () => [], livePages: () => [] }));
vi.mock('./actions', () => ({
  allActions: () => [
    { id: 'page.new', label: 'New page', group: 'Create', icon: () => null, run: runAction },
    { id: 'page.open', label: 'Open page', group: 'Create', icon: () => null, run: runAction },
  ],
  currentContext: () => ({}),
  formatShortcut: (shortcut: string) => shortcut,
}));
vi.mock('./operations', () => ({ createPage: () => {} }));
vi.mock('./router', () => ({ navigate: () => {}, openPage: () => {} }));
vi.mock('./workspace', () => ({ useWorkspace: () => ({ pages: [] }) }));
vi.mock('./components/Sidebar', () => ({ pageIcon: () => () => null }));

import { CommandPalette } from './components/CommandPalette';
import { Dialog } from './components/primitives';

// wave108: 09:22 kimi26 conditional P1 + candidate 3.
// (1) wave107 Dialog guard uses event.isComposing while wave106
// QuickCapture uses event.nativeEvent.isComposing. Source read settles it:
// Dialog's onKey is typed (event: KeyboardEvent) and registered with
// document.addEventListener('keydown', onKey, true) -- a native listener,
// so event.isComposing is the real property (same shape as EditorMenus:462
// and App.tsx global shortcuts, both native). QuickCapture/CommandPalette
// are React onKeyDown handlers, where the native event is event.nativeEvent.
// D1 pins the Dialog path with a real dispatched KeyboardEvent; D2 attacks
// the remaining 229 gap (ime.ts treats keyCode 229 as an IME-owned keydown
// for Enter; Dialog Escape had no 229 guard, unlike that precedent).
// (2) CommandPalette is a React handler with a text query and no IME guard
// at all: composing Escape closed it and dropped the query, composing
// Enter chose the active entry, composing ArrowDown stole candidate
// navigation. One early return for IME-owned keys is the whole fix.
describe('wave108 palette and dialog IME keys', () => {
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
  const openPalette = async (query = '') => {
    await mount(createElement(CommandPalette));
    if (query) {
      const input = paletteInput();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value',
        )!.set!;
        setter.call(input, query);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    }
  };
  const paletteInput = () => document.querySelector<HTMLInputElement>('.palette-input')!;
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
    setUi.mockClear();
    runAction.mockClear();
    onClose.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 palette: Escape while composing does not close or drop the query', async () => {
    await openPalette('开庭');
    const event = await key(paletteInput(), { key: 'Escape', isComposing: true });
    expect(setUi).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(paletteInput().value).toBe('开庭');
  });

  it('A2 palette: Enter while composing does not choose the active entry', async () => {
    await openPalette();
    await key(paletteInput(), { key: 'Enter', isComposing: true });
    expect(runAction).not.toHaveBeenCalled();
    expect(setUi).not.toHaveBeenCalled();
  });

  it('A3 palette: ArrowDown while composing does not steal candidate navigation', async () => {
    await openPalette();
    const event = await key(paletteInput(), { key: 'ArrowDown', isComposing: true });
    expect(event.defaultPrevented).toBe(false);
    expect(paletteInput().getAttribute('aria-activedescendant')).toBe('palette-0');
  });

  it('A4 palette: Escape with keyCode 229 does not close', async () => {
    await openPalette('开庭');
    await key(paletteInput(), { key: 'Escape', keyCode: 229 });
    expect(setUi).not.toHaveBeenCalled();
    expect(paletteInput().value).toBe('开庭');
  });

  it('C1 palette: composing Escape then plain Escape closes exactly once', async () => {
    await openPalette('开庭');
    await key(paletteInput(), { key: 'Escape', isComposing: true });
    await key(paletteInput(), { key: 'Escape' });
    expect(setUi).toHaveBeenCalledTimes(1);
    expect(setUi).toHaveBeenCalledWith({ palette: false, paletteForSide: false });
  });

  it('B1 palette: plain Enter still chooses the active entry', async () => {
    await openPalette();
    await key(paletteInput(), { key: 'Enter' });
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(setUi).toHaveBeenCalledWith({ palette: false, paletteForSide: false });
  });

  it('D1 dialog: native composing Escape does not close (wave107 guard is live)', async () => {
    await mount(
      createElement(Dialog, {
        title: 'Capture',
        onClose,
        children: createElement('textarea', { className: 'draft', defaultValue: '开庭记录' }),
      }),
    );
    const area = document.querySelector<HTMLTextAreaElement>('.draft')!;
    const event = await key(area, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('D2 dialog: Escape with keyCode 229 does not close', async () => {
    await mount(
      createElement(Dialog, {
        title: 'Capture',
        onClose,
        children: createElement('textarea', { className: 'draft', defaultValue: '开庭记录' }),
      }),
    );
    const area = document.querySelector<HTMLTextAreaElement>('.draft')!;
    await key(area, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    await key(area, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
