// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ui', () => ({ dismissToast: () => {}, useUi: () => ({ toasts: [] }) }));
vi.mock('./platform/desktop', () => ({ dialogOpened: () => () => {} }));
vi.mock('./i18n', () => ({ getLocale: () => 'en', t: (key: string) => key }));

import { Dialog } from './components/primitives';

// wave107: primitives Dialog Escape (only read-mentioned in wave89/102/103
// ledgers, never attacked). Every dialog with a text field (capture, math,
// source, welcome, move, settings) sits on this Dialog, whose capture-phase
// keydown closes on any Escape. With a CJK input method, Escape first
// cancels the composition; EditorMenus and QuickCaptureWindow (wave106)
// guard that with isComposing, but Dialog did not, so cancelling a
// composition closed the dialog and dropped the draft in it.
describe('wave107 dialog IME escape', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  const onClose = vi.fn();
  const onCloseTop = vi.fn();

  const open = async (stacked = false) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const field = createElement('textarea', { className: 'draft', defaultValue: '开庭记录' });
    const floating = createElement(
      'div',
      { className: 'floating-layer' },
      createElement('button', { type: 'button', className: 'floating-item' }, '候选'),
    );
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(Dialog, { title: 'Capture', onClose, children: [field, floating] }),
          stacked &&
            createElement(Dialog, {
              title: 'Confirm',
              onClose: onCloseTop,
              children: createElement('textarea', { className: 'draft-top', defaultValue: '确认' }),
            }),
        ),
      );
    });
  };
  const area = (selector = '.draft') => document.querySelector<HTMLTextAreaElement>(selector)!;
  const key = async (target: HTMLElement, init: KeyboardEventInit) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };

  beforeEach(() => {
    onClose.mockClear();
    onCloseTop.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 Escape while composing does not close the dialog or swallow the key', async () => {
    await open();
    const event = await key(area(), { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(area().value).toBe('开庭记录');
  });

  it('C1 composing Escape then plain Escape closes exactly once', async () => {
    await open();
    await key(area(), { key: 'Escape', isComposing: true });
    await key(area(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('C2 stacked dialogs: composing Escape closes neither, plain Escape only the top', async () => {
    await open(true);
    await key(area('.draft-top'), { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(onCloseTop).not.toHaveBeenCalled();
    await key(area('.draft-top'), { key: 'Escape' });
    expect(onCloseTop).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('B1 plain Escape closes once and is consumed', async () => {
    await open();
    const event = await key(area(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('B2 Escape from a floating layer over the dialog does not close it', async () => {
    await open();
    await key(document.querySelector<HTMLElement>('.floating-item')!, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('B3 other keys while composing do not close the dialog', async () => {
    await open();
    await key(area(), { key: 'Enter', isComposing: true });
    await key(area(), { key: 'a', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });
});
