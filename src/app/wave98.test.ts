// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Lightbox } from './editor/Lightbox';

// wave98: the lightbox wheel zooms on the vertical wheel and a ctrl pinch.
// A purely horizontal wheel (trackpad sideways swipe, deltaY 0) must not
// zoom at all, and a wheel reported in lines or pages (Firefox deltaMode
// 1/2) must zoom like the same notch reported in pixels, not by 1%.
describe('wave98 lightbox wheel zoom', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const open = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(Lightbox, {
          pictures: [{ src: 'https://example.test/a.png', alt: 'a', caption: '', fileId: null }],
          start: 0,
          onClose: () => {},
        }),
      );
    });
  };

  const zoom = () => document.querySelector('.lightbox-zoom')?.textContent;

  const wheel = async (init: WheelEventInit) => {
    const stage = document.querySelector('.lightbox-stage')!;
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    // happy-dom drops ctrlKey from the WheelEvent init; pin it back on
    if (init.ctrlKey) Object.defineProperty(event, 'ctrlKey', { value: true });
    await act(async () => {
      stage.dispatchEvent(event);
    });
    return event;
  };

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1: a horizontal wheel to the right does not zoom out', async () => {
    await open();
    const event = await wheel({ deltaX: 120, deltaY: 0 });
    expect(zoom()).toBe('100%');
    expect(event.defaultPrevented).toBe(false);
  });

  it('A2: a horizontal wheel to the left does not zoom either', async () => {
    await open();
    await wheel({ deltaX: -120, deltaY: 0 });
    expect(zoom()).toBe('100%');
  });

  it('A3: a line-mode notch up (Firefox deltaMode 1) zooms like a pixel notch', async () => {
    await open();
    await wheel({ deltaY: -3, deltaMode: 1 });
    expect(parseInt(zoom()!, 10)).toBeGreaterThanOrEqual(104);
  });

  it('A4: a page-mode wheel up (deltaMode 2) zooms like a pixel notch', async () => {
    await open();
    await wheel({ deltaY: -1, deltaMode: 2 });
    // wave99: one page notch is one notch (+13%), not a jump by stage height
    expect(zoom()).toBe('113%');
  });

  it('B1: a pixel wheel up zooms in by deltaY/8 (existing behaviour)', async () => {
    await open();
    const event = await wheel({ deltaY: -80 });
    expect(zoom()).toBe('110%');
    expect(event.defaultPrevented).toBe(true);
  });

  it('B2: a pixel wheel down zooms out (existing behaviour)', async () => {
    await open();
    await wheel({ deltaY: 80 });
    expect(zoom()).toBe('90%');
  });

  it('B3: a ctrl pinch zooms in finer steps (existing behaviour)', async () => {
    await open();
    await wheel({ deltaY: -10, ctrlKey: true });
    expect(zoom()).toBe('105%');
  });

  it('C1: a line-mode notch down zooms out symmetrically', async () => {
    await open();
    await wheel({ deltaY: 3, deltaMode: 1 });
    expect(parseInt(zoom()!, 10)).toBeLessThanOrEqual(96);
  });

  it('C2: a ctrl wheel with no vertical movement does not zoom', async () => {
    await open();
    await wheel({ deltaX: 40, deltaY: 0, ctrlKey: true });
    expect(zoom()).toBe('100%');
  });

  it('C3: zoom still clamps at 200% and 50%', async () => {
    await open();
    await wheel({ deltaY: -100000 });
    expect(zoom()).toBe('200%');
    await wheel({ deltaY: 100000 });
    expect(zoom()).toBe('50%');
  });
});
