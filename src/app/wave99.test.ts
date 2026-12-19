// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Lightbox } from './editor/Lightbox';

// wave99: a page-mode notch (deltaMode 2) is one wheel notch, like the
// ~100px pixel notch (+13%) and the 3-line notch (+6%). Normalising it by
// the stage height made one notch jump round(height/8): +50% on a 400px
// stage, straight to the 200% clamp at 800px and above. The step must stay
// in the pixel notch's league whatever the stage height.
describe('wave99 lightbox page-mode wheel step', () => {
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

  const wheel = async (init: WheelEventInit, stageHeight?: number) => {
    const stage = document.querySelector('.lightbox-stage')!;
    if (stageHeight !== undefined) {
      Object.defineProperty(stage, 'clientHeight', { value: stageHeight, configurable: true });
    }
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

  it('A1: a page notch up on a tall stage zooms like a pixel notch, not to the clamp', async () => {
    await open();
    await wheel({ deltaY: -1, deltaMode: 2 }, 1200);
    expect(zoom()).toBe('113%');
  });

  it('A2: a page notch up on a 400px stage takes the same step', async () => {
    await open();
    await wheel({ deltaY: -1, deltaMode: 2 }, 400);
    expect(zoom()).toBe('113%');
  });

  it('A3: a page notch down on an 800px stage zooms out by the same step', async () => {
    await open();
    await wheel({ deltaY: 1, deltaMode: 2 }, 800);
    expect(zoom()).toBe('87%');
  });

  it('A4: the handler comment does not promise 1% steps the code never takes', () => {
    const source = readFileSync('src/app/editor/Lightbox.tsx', 'utf8');
    expect(source).not.toContain('zoom in steps of 1%');
  });

  it('B1: a line-mode notch still zooms by 6% (wave98 behaviour)', async () => {
    await open();
    await wheel({ deltaY: -3, deltaMode: 1 });
    expect(zoom()).toBe('106%');
  });

  it('B2: a purely horizontal wheel still does not zoom (wave98 behaviour)', async () => {
    await open();
    const event = await wheel({ deltaX: 120, deltaY: 0 }, 1200);
    expect(zoom()).toBe('100%');
    expect(event.defaultPrevented).toBe(false);
  });

  it('B3: a ctrl pinch still zooms in finer steps (existing behaviour)', async () => {
    await open();
    await wheel({ deltaY: -10, ctrlKey: true });
    expect(zoom()).toBe('105%');
  });

  it('C1: a ctrl page-mode notch on a tall stage stays in the ctrl pixel league', async () => {
    await open();
    await wheel({ deltaY: -1, deltaMode: 2, ctrlKey: true }, 1200);
    expect(zoom()).toBe('150%');
  });

  it('C2: two page notches take two steps, not one jump to the clamp', async () => {
    await open();
    await wheel({ deltaY: -2, deltaMode: 2 }, 1200);
    expect(zoom()).toBe('125%');
  });

  it('C3: zoom still clamps at 200% and 50%', async () => {
    await open();
    await wheel({ deltaY: -100000 });
    expect(zoom()).toBe('200%');
    await wheel({ deltaY: 100000 });
    expect(zoom()).toBe('50%');
  });
});
