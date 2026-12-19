// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setPreferences = vi.fn();
const closeDialog = vi.fn();
vi.mock('./platform/preferences', () => ({
  ACCENTS: ['blue', 'custom'],
  setPreferences: (...args: unknown[]) => setPreferences(...args),
  usePreferences: () => ({ name: '', theme: 'system', accent: 'blue', font: 'serif' }),
  getPreferences: () => ({ locale: 'en' }),
}));
vi.mock('./ui', () => ({ closeDialog: () => closeDialog() }));
vi.mock('./actions', () => ({ formatShortcut: (shortcut: string) => shortcut }));

import { WelcomeDialog } from './components/WelcomeDialog';

// wave102: WelcomeDialog (zero hits in karpathy-wave ledgers before wave100
// listed it). The name field advances to step 2 on Enter. With a CJK input
// method, Enter first confirms the composition; the codebase guards this
// everywhere else (shell/ime.ts isSubmitEnter, AssistantPanel,
// QuickCaptureWindow, PageView all check isComposing), but the welcome name
// field did not, so confirming a Chinese name jumped a step mid-typing.
describe('wave102 welcome name IME enter', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const open = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(WelcomeDialog));
    });
  };
  const input = () => document.querySelector<HTMLInputElement>('.welcome-step input')!;
  const step = () => document.querySelector('.welcome-footer .muted')!.textContent!.trim();
  const enter = async (init: KeyboardEventInit & { keyCode?: number }) => {
    const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    await act(async () => {
      input().dispatchEvent(event);
    });
  };

  beforeEach(() => {
    setPreferences.mockClear();
    closeDialog.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 IME-confirming Enter (isComposing) stays on the name step', async () => {
    await open();
    await enter({ isComposing: true });
    expect(step()).toBe('1 / 3');
  });

  it('A2 IME-confirming Enter (keyCode 229) stays on the name step', async () => {
    await open();
    await enter({ keyCode: 229 });
    expect(step()).toBe('1 / 3');
  });

  it('B1 plain Enter advances to step 2', async () => {
    await open();
    await enter({});
    expect(step()).toBe('2 / 3');
  });

  it('B2 typing the name still saves it trimmed', async () => {
    await open();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input(), '  Raymond Zhu ');
      input().dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    expect(setPreferences).toHaveBeenCalledWith({ name: 'Raymond Zhu' });
  });

  it('C1 composing Enter then plain Enter advances exactly once', async () => {
    await open();
    await enter({ isComposing: true });
    expect(step()).toBe('1 / 3');
    await enter({});
    expect(step()).toBe('2 / 3');
  });

  it('C2 after Back, composing Enter still stays on the name step', async () => {
    await open();
    await enter({});
    expect(step()).toBe('2 / 3');
    const back = [...document.querySelectorAll<HTMLButtonElement>('.welcome-footer button')].find(
      (button) => button.querySelector('svg'),
    )!;
    await act(async () => back.click());
    expect(step()).toBe('1 / 3');
    await enter({ isComposing: true });
    expect(step()).toBe('1 / 3');
  });
});
