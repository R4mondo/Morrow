// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.fn();
const openPage = vi.fn();
vi.mock('./workspace', () => ({ run: (...args: unknown[]) => run(...args) }));
vi.mock('./router', () => ({ openPage: (...args: unknown[]) => openPage(...args) }));

import { TimelineView } from './components/database/TimelineView';

// wave100: every other drag in the app listens for pointercancel (split
// resizer, canvas grip, database column handle, block handle, media); the
// timeline bar drag did not. A cancelled drag (browser takes the gesture
// over: touch scroll, OS interruption) leaked its window listeners and
// stayed "dragging": plain pointer movement kept moving the bar with no
// button held, and the next pointerup anywhere committed the cancelled
// drag's dates. A cancel must end the drag writing nothing.
describe('wave100 timeline drag pointercancel', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const database = {
    properties: [
      { id: 's', name: 'Start', type: 'date' as const, options: [] },
      { id: 'e', name: 'End', type: 'date' as const, options: [] },
    ],
    views: [],
  };
  const view = {
    id: 'v', name: 'T', type: 'timeline' as const, filters: [], sorts: [],
    groupBy: null, dateProp: 's', endProp: 'e',
  };
  const rows = [{ id: 'r1', title: 'Row', properties: { s: '2026-12-20', e: '2026-12-22' } }] as never[];

  const open = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(TimelineView, { database, view, rows, editable: true } as never));
    });
  };
  const bar = () => document.querySelector('.db-timeline-item') as HTMLElement;
  const fire = async (target: EventTarget, type: string, clientX: number) => {
    await act(async () => {
      target.dispatchEvent(new PointerEvent(type, { button: 0, clientX, bubbles: true, cancelable: true }));
    });
  };
  // month scale: 18px a day, so +36px is +2 days
  const dragTo = async (from: number, to: number) => {
    await fire(bar(), 'pointerdown', from);
    await fire(window, 'pointermove', to);
  };

  beforeEach(() => { run.mockClear(); openPage.mockClear(); });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null; host = null;
  });

  it('A1 a cancelled drag writes nothing when a stray pointerup follows', async () => {
    await open();
    await dragTo(100, 136);
    await fire(window, 'pointercancel', 136);
    await fire(window, 'pointerup', 136);
    expect(run).not.toHaveBeenCalled();
    expect(openPage).not.toHaveBeenCalled();
  });

  it('A2 after a cancel the bar is back at rest and ignores buttonless movement', async () => {
    await open();
    const rest = bar().style.left;
    await dragTo(100, 136);
    expect(bar().style.left).not.toBe(rest);
    await fire(window, 'pointercancel', 136);
    expect(bar().className).not.toContain('is-dragging');
    expect(bar().style.left).toBe(rest);
    await fire(window, 'pointermove', 200);
    expect(bar().style.left).toBe(rest);
  });

  it('A3 a click after a cancelled drag opens the row once and saves nothing', async () => {
    await open();
    await dragTo(100, 136);
    await fire(window, 'pointercancel', 136);
    await fire(bar(), 'pointerdown', 100);
    await fire(window, 'pointerup', 100);
    expect(openPage).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('B1 a normal drag still saves both dates shifted', async () => {
    await open();
    await dragTo(100, 136);
    await fire(window, 'pointerup', 136);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({
      type: 'page.setProperties', id: 'r1', values: { s: '2026-12-22', e: '2026-12-24' },
    });
  });

  it('B2 a click without a drag still opens the row and saves nothing', async () => {
    await open();
    await fire(bar(), 'pointerdown', 100);
    await fire(window, 'pointerup', 100);
    expect(openPage).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('C1 cancelling an end-handle drag also writes nothing', async () => {
    await open();
    const handle = document.querySelector('.db-timeline-handle.is-end') as HTMLElement;
    await fire(handle, 'pointerdown', 100);
    await fire(window, 'pointermove', 136);
    await fire(window, 'pointercancel', 136);
    await fire(window, 'pointerup', 136);
    expect(run).not.toHaveBeenCalled();
  });

  it('C2 a fresh drag after a cancel still works', async () => {
    await open();
    await dragTo(100, 136);
    await fire(window, 'pointercancel', 136);
    await dragTo(100, 82);
    await fire(window, 'pointerup', 82);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ values: { s: '2026-12-19', e: '2026-12-21' } });
  });
});
