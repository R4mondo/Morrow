// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Menu } from './components/Menu';
import { Popover } from './components/Popover';

// wave109: wave108 uncertain (1) -- Menu/Popover Escape had no IME guard.
// Popover autofocuses an input/select/button inside itself, so composing
// in its own input and pressing Escape to cancel the composition closed
// the whole popover (document capture listener, no isComposing/229 check,
// unlike Dialog wave107/108 and shell/ime.ts). Menu's window capture
// Escape closes the top menu "wherever the focus is" -- including an
// editor behind it mid-composition -- and stopPropagation swallows the
// cancel; its React onKeyDown Escape branch is a second unguarded path
// for keys targeted inside the menu. Guard both layers, same signals
// (isComposing, keyCode 229) as ime.ts/Dialog.
describe('wave109 menu and popover IME escape', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  let anchor: HTMLButtonElement | null = null;
  const onClose = vi.fn();

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const makeAnchor = () => {
    anchor = document.createElement('button');
    anchor.textContent = 'open';
    document.body.append(anchor);
    return anchor;
  };
  const openPopover = () =>
    mount(
      createElement(
        Popover,
        { anchor: makeAnchor(), onClose, label: 'panel', children: createElement('input', { 'data-autofocus': '', defaultValue: '开庭' }) },
      ),
    );
  const openMenu = () =>
    mount(
      createElement(Menu, {
        anchor: makeAnchor(),
        label: 'menu',
        onClose,
        entries: [{ label: 'Rename', onSelect: () => {} }],
      }),
    );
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
    onClose.mockClear();
    if (!('ResizeObserver' in globalThis)) {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    anchor?.remove();
    host = null;
    anchor = null;
    document.body.innerHTML = '';
  });

  it('A1 popover: Escape while composing in its input does not close', async () => {
    await openPopover();
    const input = document.querySelector<HTMLInputElement>('.panel-popover input')!;
    const event = await key(input, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('A2 popover: Escape with keyCode 229 does not close', async () => {
    await openPopover();
    const input = document.querySelector<HTMLInputElement>('.panel-popover input')!;
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('A3 menu: Escape while composing does not close or swallow the key', async () => {
    await openMenu();
    const item = document.querySelector<HTMLButtonElement>('.menu-item')!;
    const event = await key(item, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('A4 menu: Escape with keyCode 229 does not close', async () => {
    await openMenu();
    const item = document.querySelector<HTMLButtonElement>('.menu-item')!;
    await key(item, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('B1 popover: plain Escape still closes', async () => {
    await openPopover();
    const input = document.querySelector<HTMLInputElement>('.panel-popover input')!;
    await key(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('B2 menu: plain Escape still closes exactly once', async () => {
    await openMenu();
    const item = document.querySelector<HTMLButtonElement>('.menu-item')!;
    await key(item, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('C1 popover: composing Escape then plain Escape closes once', async () => {
    await openPopover();
    const input = document.querySelector<HTMLInputElement>('.panel-popover input')!;
    await key(input, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    await key(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
