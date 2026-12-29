// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captureSubmit = vi.fn((_text: string) => Promise.resolve());
const hideCapture = vi.fn(() => Promise.resolve());
vi.mock('./platform/desktop', () => ({
  desktop: {
    captureSubmit: (...args: unknown[]) => captureSubmit(...(args as [string])),
    hideCapture: () => hideCapture(),
  },
}));
vi.mock('./platform/preferences', () => ({
  getPreferences: () => ({ theme: 'light', palette: 'default', accent: 'blue', font: 'serif' }),
  resolvedTheme: () => 'light',
}));
vi.mock('./components/primitives', () => ({ Logo: () => null }));

import { QuickCaptureWindow } from './components/QuickCaptureWindow';

// wave106: QuickCaptureWindow IME (wave104 registered, never attacked;
// wave100 zero-hit list). Enter saves the note and Escape hides the box.
// shell/ime.ts isSubmitEnter (used by WelcomeDialog since wave102) treats
// keyCode 229 as an IME-confirming Enter even when isComposing is false,
// and EditorMenus guards Escape with isComposing. QuickCapture checked
// only isComposing for Enter and nothing for Escape, so confirming a CJK
// composition could save a half-typed note / cancelling a composition
// could hide the box.
describe('wave106 quick capture IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const open = async (note = '开庭记录') => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(QuickCaptureWindow));
    });
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )!.set!;
      setter.call(area(), note);
      area().dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const area = () => document.querySelector<HTMLTextAreaElement>('.quick-capture-input')!;
  const key = async (init: KeyboardEventInit & { keyCode?: number }) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    await act(async () => {
      area().dispatchEvent(event);
    });
  };

  beforeEach(() => {
    captureSubmit.mockClear();
    hideCapture.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 IME-confirming Enter (keyCode 229) does not save or clear', async () => {
    await open();
    await key({ key: 'Enter', keyCode: 229 });
    expect(captureSubmit).not.toHaveBeenCalled();
    expect(area().value).toBe('开庭记录');
  });

  it('A2 Escape while composing does not hide the box', async () => {
    await open();
    await key({ key: 'Escape', isComposing: true });
    expect(hideCapture).not.toHaveBeenCalled();
    expect(area().value).toBe('开庭记录');
  });

  it('B1 plain Enter saves the note once', async () => {
    await open();
    await key({ key: 'Enter' });
    expect(captureSubmit).toHaveBeenCalledTimes(1);
    expect(captureSubmit).toHaveBeenCalledWith('开庭记录');
  });

  it('B2 composing Enter and Shift+Enter do not save; plain Escape hides', async () => {
    await open();
    await key({ key: 'Enter', isComposing: true });
    await key({ key: 'Enter', shiftKey: true });
    expect(captureSubmit).not.toHaveBeenCalled();
    await key({ key: 'Escape' });
    expect(hideCapture).toHaveBeenCalledTimes(1);
  });

  it('C1 229-confirm then plain Enter saves exactly once with full text', async () => {
    await open();
    await key({ key: 'Enter', keyCode: 229 });
    await key({ key: 'Enter' });
    expect(captureSubmit).toHaveBeenCalledTimes(1);
    expect(captureSubmit).toHaveBeenCalledWith('开庭记录');
    expect(hideCapture).not.toHaveBeenCalled();
  });

  it('C2 composing Escape then plain Escape hides exactly once', async () => {
    await open();
    await key({ key: 'Escape', isComposing: true });
    await key({ key: 'Escape' });
    expect(hideCapture).toHaveBeenCalledTimes(1);
  });
});
