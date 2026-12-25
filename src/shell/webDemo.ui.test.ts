// @vitest-environment happy-dom
// Read-only judge demo acceptance: open the web demo (in-memory seed, no
// login, no folder, nothing stored), walk all five screens, and prove
// editing, Reset and the Local/Ollama switch are absent.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { Shell } from './Shell';
import { openWebDemo } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('web demo shell sweep', () => {
  it('opens seeded read-only, walks five screens, and offers no edit/reset/local switch', async () => {
    const demo = await openWebDemo();
    expect(demo.seeded).toBe(true);
    expect(demo.persistent).toBe(false);
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(createElement(Shell, { webDemo: { readOnly: true } })),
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
    // read-only: no AI mode switch (Local/Ollama not offered), no Reset
    expect(host.querySelector('button[role="switch"][aria-label^="AI mode"]')).toBeNull();
    expect(text()).toContain('Read-only demo');
    expect(text()).toContain('Synthetic demo · CC BY 4.0');
    // patrol 1132: resident synthetic capsule in the top bar, before
    // any AI message, and still there with the rail collapsed
    expect(host.querySelector('.whoop-top .whoop-synthetic-capsule')?.textContent).toContain('Synthetic');
    await click(host.querySelector('button[aria-label="Collapse sidebar"]')!);
    expect(host.querySelector('.whoop-top .whoop-synthetic-capsule')).toBeTruthy();
    await click(host.querySelector('button[aria-label="Expand sidebar"]')!);
    expect(text()).not.toContain('Demo date');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Reset demo')).toBe(false);
    expect(host.querySelector('button[aria-label="New file at vault root"]')).toBeNull();
    expect(host.querySelector('button[aria-label="New canvas"]')).toBeNull();

    // Chronology: 19 seeded rows, status controls disabled
    await click(button('Chronology'));
    expect(host.querySelectorAll('.ct-event')).toHaveLength(19);
    expect(host.querySelectorAll('.ct-phase')).toHaveLength(4);
    expect(text()).toContain('The contested payment');
    // read-only: no work-time chip, no select that looks clickable —
    // party/status render as plain labels
    expect(text()).not.toContain('Worked on this case');
    expect(host.querySelector('.whoop-main select')).toBeNull();
    const status = [...host.querySelectorAll('.whoop-select-label')].find(
      (s) =>
        s.getAttribute('aria-label')?.includes('Impersonation') &&
        s.getAttribute('aria-label')?.endsWith('status'),
    )!;
    expect(status.textContent).toBe('Disputed');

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
    // read-only: demo clock is static text, no date picker
    expect(host.querySelector('input[aria-label="Demo clock today"]')).toBeNull();
    expect(host.querySelector('.whoop-main select')).toBeNull();

    // Disclosure: genesis seed line only (no edit was possible), chain verified
    await act(async () => sleep(50));
    await click(button('Disclosure'));
    expect(text()).toContain('hash chain verified');
    expect(text()).toContain('Demo seed');
    expect(text()).not.toContain('status Disputed -> Agreed');
    expect(host.querySelector('.whoop-main input, .whoop-main select')).toBeNull();

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);

  it('document editor is not editable in the read-only demo', async () => {
    const demo = await openWebDemo();
    setSession(demo.session);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(createElement(Shell, { webDemo: { readOnly: true } })),
    );
    const docBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Procedural Order'),
    );
    if (docBtn) {
      await act(async () => {
        docBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await sleep(50);
      });
      const editor = host.querySelector('.ProseMirror');
      if (editor) expect(editor.getAttribute('contenteditable')).not.toBe('true');
    }
    expect(host.textContent).toContain('Read-only demo');
    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);
});
