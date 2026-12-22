// @vitest-environment happy-dom
// Day 5 acceptance in the browser shape: open the web demo (IndexedDB seed,
// no login, no folder), render the shell with its web-demo chrome, and click
// through all five screens. Edits land in IndexedDB; Reset asks first.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { setSession } from '../app/workspace';
import { Shell } from './Shell';
import { openWebDemo } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('web demo shell sweep', () => {
  it('opens seeded, walks five screens, edits, logs, and offers reset', async () => {
    const demo = await openWebDemo({ dbName: `whoop-ui-${Date.now()}` });
    expect(demo.seeded).toBe(true);
    expect(demo.persistent).toBe(true);
    setSession(demo.session);

    const onReset = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(createElement(Shell, { webDemo: { persistent: true, onReset } })),
    );
    const text = () => host.textContent ?? '';
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
    const click = async (el: Element) => {
      await act(async () => {
        el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await sleep(10);
      });
    };

    // first screen, no login: AI tab over the seeded case, demo chrome on
    expect(text()).toContain('Today · 3 to review');
    expect(text()).toContain('Aldermere v. Vostrel');
    expect(host.querySelector('button[role="switch"][aria-label^="AI mode Demo"]')).toBeTruthy();
    expect(text()).toContain('Synthetic demo · CC BY 4.0');
    // patrol 1132: resident synthetic capsule in the top bar, before
    // any AI message, and still there with the rail collapsed
    expect(host.querySelector('.whoop-top .whoop-synthetic-capsule')?.textContent).toContain('Synthetic');
    await click(host.querySelector('button[aria-label="Collapse sidebar"]')!);
    expect(host.querySelector('.whoop-top .whoop-synthetic-capsule')).toBeTruthy();
    await click(host.querySelector('button[aria-label="Expand sidebar"]')!);
    expect(text()).not.toContain('Demo date');
    expect(button('Reset demo')).toBeTruthy();
    expect(text()).not.toContain('Browser storage unavailable');

    // Chronology: 19 seeded rows, edit one status
    await click(button('Chronology'));
    expect(host.querySelectorAll('.ct-event')).toHaveLength(19);
    expect(host.querySelectorAll('.ct-phase')).toHaveLength(4);
    expect(text()).toContain('The contested payment');
    expect(text()).toContain('Worked on this case');
    expect(text()).toContain('local count');
    const status = [...host.querySelectorAll<HTMLSelectElement>('select')].find(
      (s) =>
        s.getAttribute('aria-label')?.includes('Impersonation') &&
        s.getAttribute('aria-label')?.endsWith('status'),
    )!;
    expect(status.value).toBe('disputed');
    await act(async () => {
      status.value = 'agreed';
      status.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(10);
    });

    // Canvas: the seeded Issue-Evidence Map, 14 engine nodes
    await click(button('Canvas'));
    expect(text()).toContain('Issue-Evidence Map');
    for (let i = 0; i < 50 && host.querySelectorAll('.canvas-node').length < 14; i++) {
      await act(async () => sleep(20));
    }
    expect(host.querySelectorAll('.canvas-node')).toHaveLength(14);

    // Timetable: seeded PO1 items
    await click(button('Timetable'));
    expect(text()).toContain('Joint chronology exchange');
    expect(text()).toContain('Hearing');

    // Disclosure: genesis seed line + the edit, chain verified, read-only
    await act(async () => sleep(50));
    await click(button('Disclosure'));
    expect(text()).toContain('hash chain verified');
    expect(text()).toContain('Demo seed');
    expect(text()).toContain('status Disputed -> Agreed');
    expect(host.querySelector('.whoop-main input, .whoop-main select')).toBeNull();

    // Reset asks first, and only then calls back
    const confirm = vi.fn(() => false);
    window.confirm = confirm;
    await click(button('Reset demo'));
    expect(confirm).toHaveBeenCalledOnce();
    expect(onReset).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await click(button('Reset demo'));
    expect(onReset).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);

  it('says so on screen when browser storage is unavailable', async () => {
    const demo = await openWebDemo({
      dbName: `whoop-ui-memory-${Date.now()}`,
      openRepo: () => Promise.reject(new Error('IndexedDB blocked')),
    });
    expect(demo.persistent).toBe(false);
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(Shell, { webDemo: { persistent: false, onReset: () => {} } }),
      ),
    );
    expect(host.textContent).toContain('Browser storage unavailable');
    expect(host.textContent).toContain('Today · 3 to review');

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);
});
