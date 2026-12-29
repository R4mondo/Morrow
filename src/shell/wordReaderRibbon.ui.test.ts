// @vitest-environment happy-dom
// WOOP Word-style Continuous Reader + Simplified Ribbon + Original-Doc Gate +
// Antigravity-style Sidebar Divider regression suite:
// 1. Web demo read-only mode: locks mode to Viewing, never renders edit/replace/
//    fake-comment controls, wires real Find, Outline, Zoom, Width, Copy/Cite,
//    and keyboard toolbar navigation.
// 2. Native desktop original-evidence read-only gate:
//    - Seeded original evidence (R-2, C-1, R-7 Draft Amendment No 1 Unsigned)
//      and imported exhibits (`extra.exhibit === true` / `extra['source-file']`)
//      stay strictly read-only Viewing even on native desktop.
//    - Legitimate drafts (Home, newly created working drafts, Tribunal Notes)
//      open editable on native desktop with Home/View tabs and Editing<->Viewing.
//    - Switching directly from an editable draft into R-2 immediately locks Viewing.
// 3. Left & right sidebar dividers: direct children of .whoop, role="separator",
//    keyboard resize + localStorage persistence, no collapse action on divider.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '../app/workspace';
import { newPageMeta } from '../core/model';
import { isOriginalEvidenceDoc } from './data';
import { Shell } from './Shell';
import { openWebDemo } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await sleep(25);
  });
};

describe('WOOP continuous reader + Word Simplified Ribbon', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
    vi.restoreAllMocks();
  });

  it('renders read-only Viewing Ribbon with real Find, Outline, Copy/Cite, Zoom, Width, and zero edit/fake controls', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          copied.push(text);
        }),
      },
    });

    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    // Open R-2 evidence document from Chronology
    const r2Btn = [...host.querySelectorAll('button.whoop-source')].find((b) =>
      b.textContent?.includes('R-2 Email Directing Change of Bank Account'),
    )!;
    await click(r2Btn);
    for (let i = 0; i < 40 && !host.querySelector('.whoop-doc .ProseMirror'); i++) {
      await act(async () => sleep(25));
    }

    const ribbon = host.querySelector('.wr-ribbon[role="toolbar"]');
    expect(ribbon).toBeTruthy();

    // Strictly Viewing mode, non-interactive status badge (no mode switch button, no Home tab, no Bold/Undo/Comments)
    expect(ribbon?.querySelector('.wr-mode.is-viewing')?.textContent).toContain('Viewing');
    expect(ribbon?.querySelector('.wr-mode-btn')).toBeNull();
    expect(ribbon?.querySelector('button[aria-label="Bold"]')).toBeNull();
    expect(ribbon?.querySelector('button[aria-label="Undo"]')).toBeNull();
    expect(ribbon?.textContent).not.toMatch(/Comment|Track changes|Home/i);
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).not.toBe('true');

    // Outline toggle flips data-outline attribute and reveals headings
    const wrap = host.querySelector('.whoop-doc-wrap')!;
    expect(wrap.getAttribute('data-outline')).toBe('closed');
    const outlineBtn = ribbon!.querySelector('button[aria-label="Show navigation outline"]')!;
    await click(outlineBtn);
    expect(wrap.getAttribute('data-outline')).toBe('open');
    expect(host.querySelectorAll('.whoop-outline-item').length).toBeGreaterThanOrEqual(2);

    // Width toggle flips data-doc-width
    expect(wrap.getAttribute('data-doc-width')).toBe('normal');
    await click(ribbon!.querySelector('button[aria-label="Switch to wide page width"]')!);
    expect(wrap.getAttribute('data-doc-width')).toBe('wide');

    // Zoom in/reset updates percentage
    const zoomPct = () => ribbon!.querySelector('.wr-zoom-pct')?.textContent?.trim();
    expect(zoomPct()).toBe('100%');
    await click(ribbon!.querySelector('button[aria-label="Zoom in"]')!);
    expect(zoomPct()).not.toBe('100%');
    await click(ribbon!.querySelector('.wr-zoom-pct')!);
    expect(zoomPct()).toBe('100%');

    // Copy & Copy citation write real document text / title
    await click(ribbon!.querySelector('button[aria-label="Copy text"]')!);
    expect(copied.at(-1)).toContain('INV-1041');
    await click(ribbon!.querySelector('button[aria-label="Copy citation"]')!);
    expect(copied.at(-1)).toContain('R-2 Email Directing Change of Bank Account');

    // Find button opens real Tiptap FindBar inside .whoop-doc-wrap WITHOUT Replace button
    await click(ribbon!.querySelector('button[aria-label="Find in document"]')!);
    for (let i = 0; i < 20 && !host.querySelector('.whoop-doc-wrap .find-bar'); i++) {
      await act(async () => sleep(20));
    }
    const findBar = host.querySelector('.whoop-doc-wrap .find-bar');
    expect(findBar).toBeTruthy();
    expect(findBar?.querySelector('button[aria-label="Replace"]')).toBeNull();

    // Keyboard ArrowRight moves focus across ribbon buttons
    const findBtn = ribbon!.querySelector<HTMLButtonElement>('button[aria-label="Find in document"]')!;
    findBtn.focus();
    await act(async () => {
      ribbon!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.activeElement?.getAttribute('aria-label')).toContain('navigation outline');

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);

  it('classifies original exhibits strictly read-only while preserving legitimate editable drafts', () => {
    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'r2',
          parentId: 'ev',
          title: 'R-2 Email Directing Change of Bank Account',
          tags: ['aldermere', 'evidence'],
          extra: { 'source-file': '06-impersonation-email.md' },
        }),
      ),
    ).toBe(true);

    // Exhibit whose title contains "Draft" is still an evidentiary original
    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'r7',
          parentId: 'ev',
          title: 'R-7 Draft Amendment No 1 Unsigned',
          tags: ['aldermere', 'evidence'],
          extra: { 'source-file': '20-draft-amendment-unsigned.md' },
        }),
      ),
    ).toBe(true);

    // Imported exhibit from exhibitImport.ts
    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'imp1',
          parentId: 'ev',
          title: 'Contract.pdf',
          extra: { exhibit: true, 'source-file': 'Contract.pdf' },
        }),
      ),
    ).toBe(true);

    // Append-only disclosure log
    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'disc',
          parentId: null,
          title: 'Disclosure Log',
          tags: ['aldermere', 'disclosure'],
        }),
      ),
    ).toBe(true);

    // Legitimate editable working drafts
    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'home',
          parentId: null,
          title: 'Home',
          tags: ['aldermere'],
          extra: { synthetic: true, classification: 'L2' },
        }),
      ),
    ).toBe(false);

    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'draft1',
          parentId: null,
          title: 'Draft Procedural Order No 2',
          tags: [],
          extra: {},
        }),
      ),
    ).toBe(false);

    expect(
      isOriginalEvidenceDoc(
        newPageMeta({
          id: 'notes',
          parentId: null,
          title: 'Tribunal Notes',
          tags: [],
          extra: {},
        }),
      ),
    ).toBe(false);
  });

  it('keeps native desktop original evidence R-2 and R-7 strictly read-only while allowing legitimate drafts to enter Editing', async () => {
    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    // Non-webDemo Shell = native desktop mode
    await act(async () => root.render(createElement(Shell)));

    // 1. Original evidence R-2 MUST stay strictly read-only Viewing on native desktop
    const r2Btn = [...host.querySelectorAll('button.whoop-source')].find((b) =>
      b.textContent?.includes('R-2 Email Directing Change of Bank Account'),
    )!;
    await click(r2Btn);
    for (let i = 0; i < 40 && !host.querySelector('.whoop-doc .ProseMirror'); i++) {
      await act(async () => sleep(25));
    }
    const r2Ribbon = host.querySelector('.wr-ribbon[role="toolbar"]')!;
    expect(r2Ribbon.querySelector('.wr-mode.is-viewing')?.textContent).toContain('Viewing');
    expect(r2Ribbon.querySelector('.wr-mode-btn')).toBeNull();
    expect(r2Ribbon.querySelector('button[aria-label="Bold"]')).toBeNull();
    expect(r2Ribbon.querySelector('select[aria-label="Text style"]')).toBeNull();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');

    // Find on original R-2 must NOT render Replace
    await click(r2Ribbon.querySelector('button[aria-label="Find in document"]')!);
    for (let i = 0; i < 20 && !host.querySelector('.whoop-doc-wrap .find-bar'); i++) {
      await act(async () => sleep(20));
    }
    expect(host.querySelector('.whoop-doc-wrap .find-bar button[aria-label="Replace"]')).toBeNull();

    // 2. Original exhibit R-7 ("Draft Amendment No 1 Unsigned") MUST also stay read-only
    await click(host.querySelector('button[aria-label="Back"]')!);
    const r7Btn = [...host.querySelectorAll('button.whoop-source')].find((b) =>
      b.textContent?.includes('R-7 Draft Amendment No 1 Unsigned'),
    )!;
    await click(r7Btn);
    for (let i = 0; i < 40 && !host.querySelector('.whoop-doc .ProseMirror'); i++) {
      await act(async () => sleep(25));
    }
    expect(host.querySelector('.wr-ribbon .wr-mode.is-viewing')).toBeTruthy();
    expect(host.querySelector('.wr-ribbon .wr-mode-btn')).toBeNull();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');

    // 3. Legitimate working draft ("Home" in sidebar / newly created draft) enters Editing
    await click(host.querySelector('button[aria-label="Expand sidebar"]')!);
    const homeBtn = [...host.querySelectorAll('.whoop-files button.whoop-tree-name')].find(
      (b) => b.textContent?.trim() === 'Home',
    )!;
    await click(homeBtn);
    for (let i = 0; i < 40 && !host.querySelector('.wr-ribbon button[aria-label="Bold"]'); i++) {
      await act(async () => sleep(25));
    }

    const draftRibbon = host.querySelector('.wr-ribbon[role="toolbar"]')!;
    expect(draftRibbon.querySelector('button[aria-label="Bold"]')).toBeTruthy();
    expect(draftRibbon.querySelector('select[aria-label="Text style"]')).toBeTruthy();
    expect(draftRibbon.querySelector('.wr-mode-btn.is-editing')).toBeTruthy();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('true');

    // Switching draft Editing -> Viewing -> Editing works cleanly
    await click(draftRibbon.querySelector('.wr-mode-btn')!);
    expect(draftRibbon.querySelector('button[aria-label="Bold"]')).toBeNull();
    expect(draftRibbon.querySelector('.wr-mode-btn.is-viewing')).toBeTruthy();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');

    await click(draftRibbon.querySelector('.wr-mode-btn')!);
    expect(draftRibbon.querySelector('button[aria-label="Bold"]')).toBeTruthy();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('true');

    // 4. Switching directly from an editable draft in Editing mode to R-2 immediately locks Viewing
    await click(host.querySelector('button[aria-label="Expand sidebar"]')!);
    const r2Inline = [...host.querySelectorAll('.whoop-files button.whoop-tree-name')].find((b) =>
      b.textContent?.includes('Email Directing Change of Bank Account'),
    )!;
    await click(r2Inline);
    for (let i = 0; i < 40 && host.querySelector('.wr-ribbon .wr-mode-btn'); i++) {
      await act(async () => sleep(25));
    }
    expect(host.querySelector('.wr-ribbon .wr-mode.is-viewing')).toBeTruthy();
    expect(host.querySelector('.wr-ribbon .wr-mode-btn')).toBeNull();
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);

  it('mounts left and right sidebar dividers as direct grid separators with keyboard resize and persistence', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
    window.dispatchEvent(new window.Event('resize'));

    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    // Open R-2 in Word Reader
    const r2Btn = [...host.querySelectorAll('button.whoop-source')].find((b) =>
      b.textContent?.includes('R-2 Email Directing Change of Bank Account'),
    )!;
    await click(r2Btn);

    // Expand left sidebar and open right AI panel
    await click(host.querySelector('button[aria-label="Expand sidebar"]')!);
    await click(host.querySelector('button[aria-label="Toggle side panel"]')!);

    const shellEl = host.querySelector<HTMLElement>('.whoop')!;
    expect(shellEl.getAttribute('data-left-docked')).toBe('true');
    expect(shellEl.getAttribute('data-right-docked')).toBe('true');

    // Both handles are direct children of .whoop (never clipped by overflow:hidden panels)
    const leftSep = shellEl.querySelector<HTMLElement>(':scope > .whoop-rail-drag')!;
    const rightSep = shellEl.querySelector<HTMLElement>(':scope > .whoop-right-drag')!;
    expect(leftSep).toBeTruthy();
    expect(rightSep).toBeTruthy();
    expect(leftSep.getAttribute('role')).toBe('separator');
    expect(leftSep.getAttribute('aria-orientation')).toBe('vertical');
    expect(leftSep.getAttribute('tabindex')).toBe('0');
    expect(rightSep.getAttribute('role')).toBe('separator');
    expect(rightSep.getAttribute('aria-orientation')).toBe('vertical');
    expect(rightSep.getAttribute('tabindex')).toBe('0');

    // Clicking separator does NOT collapse either panel
    await click(leftSep);
    await click(rightSep);
    expect(shellEl.getAttribute('data-left-docked')).toBe('true');
    expect(shellEl.getAttribute('data-right-docked')).toBe('true');

    // Keyboard resize left sidebar (+16px, Home -> min, End -> max)
    const initialLeft = Number(leftSep.getAttribute('aria-valuenow'));
    await act(async () => {
      leftSep.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(Number(leftSep.getAttribute('aria-valuenow'))).toBe(initialLeft + 16);
    expect(localStorage.getItem('whoop-rail-width-v2')).toBe(String(initialLeft + 16));

    await act(async () => {
      leftSep.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(Number(leftSep.getAttribute('aria-valuenow'))).toBe(240);

    // Keyboard resize right sidebar (ArrowLeft widens right panel by +16px, Shift+ArrowRight narrows by 32px)
    const initialRight = Number(rightSep.getAttribute('aria-valuenow'));
    await act(async () => {
      rightSep.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(Number(rightSep.getAttribute('aria-valuenow'))).toBe(initialRight + 16);
    expect(localStorage.getItem('whoop-right-width')).toBe(String(initialRight + 16));

    await act(async () => {
      rightSep.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      );
    });
    expect(Number(rightSep.getAttribute('aria-valuenow'))).toBe(initialRight - 16);

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);
});
