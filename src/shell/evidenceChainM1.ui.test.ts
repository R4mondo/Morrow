// @vitest-environment happy-dom
// WOOP AutoResearch M1 minimal regression suite:
// 1. Canvas issue-evidence cards open in read-only demo without unlocking edits.
// 2. Missing / unresolved chronology sources never mislink as clickable buttons.
// 3. In-document inline links route inside Whoop Shell and never create pages read-only.
// 4. iPad/narrow right-panel overlay dismisses when opening a cited source.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { Shell } from './Shell';
import seed from './seed-vault.json';
import { openWebDemo, seedDisclosure } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await sleep(20);
  });
};

describe('WOOP M1 evidence chain regression', () => {
  const originalWidth = window.innerWidth;

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalWidth });
    window.dispatchEvent(new window.Event('resize'));
    document.body.innerHTML = '';
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
  });

  it('opens Canvas evidence cards in read-only mode via double-click and selected-card Open without enabling edits', async () => {
    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    const canvasNav = host.querySelector('nav.whoop-nav button[aria-label="Canvas"]')!;
    await click(canvasNav);
    for (let i = 0; i < 40 && host.querySelectorAll('.canvas-node').length < 14; i++) {
      await act(async () => sleep(20));
    }
    const c1Card = host.querySelector('.canvas-node[data-node="f-c1"]')!;
    expect(c1Card).toBeTruthy();

    // Double-clicking a text issue card in read-only mode must NOT enter text editing
    const issue1 = host.querySelector('.canvas-node[data-node="issue1"]')!;
    await act(async () => {
      issue1.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
      await sleep(20);
    });
    expect(host.querySelector('.canvas-textarea')).toBeNull();

    // Double-clicking a linked evidence card opens it read-only
    await act(async () => {
      c1Card.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
      await sleep(60);
    });
    expect(host.querySelector('.whoop-doc')?.textContent).toContain('Framework Supply Agreement');
    expect(host.querySelector('.ProseMirror')?.getAttribute('contenteditable')).not.toBe('true');

    // Back returns cleanly to Canvas in 1 click
    await click(host.querySelector('button[aria-label="Back"]')!);
    expect(host.querySelector('.whoop-canvas-screen')).toBeTruthy();

    // Single-selecting an evidence card reveals a zoom-independent toolbar Open button (for iPad touch)
    const c1Again = host.querySelector('.canvas-node[data-node="f-c1"]')!;
    await act(async () => {
      c1Again.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      await sleep(20);
    });
    const toolbarOpen = host.querySelector('button.canvas-open-selected');
    expect(toolbarOpen).toBeTruthy();
    expect(toolbarOpen?.textContent).toContain('C-1 Framework Supply Agreement');
    await click(toolbarOpen!);
    expect(host.querySelector('.whoop-doc')?.textContent).toContain('Framework Supply Agreement');

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);

  it('marks missing and empty chronology sources explicitly without mislinking them as clickable buttons', async () => {
    const files: Record<string, string> = {
      ...seed.files,
      'Chronology/2025-07-01 Missing exhibit test event.md': [
        '---',
        'Date: 2025-07-01',
        'Party: Vostrel',
        'Status: Disputed',
        'Source: "[[Schedule 4 Missing Bank Details]]"',
        'synthetic: true',
        'classification: L2',
        '---',
        '',
        '# Missing exhibit test event',
        '',
        'References a schedule not in the bundle.',
      ].join('\n'),
      'Chronology/2025-07-02 Unsourced test event.md': [
        '---',
        'Date: 2025-07-02',
        'Party: Aldermere',
        'Status: To check',
        'synthetic: true',
        'classification: L2',
        '---',
        '',
        '# Unsourced test event',
        '',
        'No exhibit linked yet.',
      ].join('\n'),
    };
    let counter = 0;
    const vault = new MemoryVault(files);
    const repo = new VaultRepository(vault, () => `m1-${++counter}`);
    await seedDisclosure(repo);
    const opened = await WorkspaceSession.open(repo, { delayMs: 0 });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    setSession(opened.value);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    // Missing [[Schedule 4 Missing Bank Details]] is NOT a clickable button
    const missingBtns = [...host.querySelectorAll('button.whoop-source')].filter((b) =>
      b.textContent?.includes('Schedule 4 Missing Bank Details'),
    );
    expect(missingBtns).toHaveLength(0);

    const missingSpan = host.querySelector(
      'span.whoop-source.is-missing[aria-label="Missing source: Schedule 4 Missing Bank Details"]',
    );
    expect(missingSpan).toBeTruthy();
    expect(missingSpan?.textContent).toContain('missing');

    // Empty source renders an explicit non-clickable "No source linked" badge
    const unsourcedSpan = [...host.querySelectorAll('span.whoop-source.is-missing')].find((el) =>
      el.textContent?.includes('No source linked'),
    );
    expect(unsourcedSpan).toBeTruthy();

    // Detail dialog also shows non-clickable missing badge, never a broken button
    const rowTitle = [...host.querySelectorAll('.ct-event-title')].find((b) =>
      b.textContent?.includes('Missing exhibit test event'),
    )!;
    await click(rowTitle);
    expect(host.querySelector('.ct-detail button.ct-detail-source')).toBeNull();
    expect(host.querySelector('.ct-detail span.whoop-source.is-missing')?.textContent).toContain('missing');

    await act(async () => root.unmount());
    await opened.value.close();
  }, 20_000);

  it('routes inline evidence links inside DocScreen and never creates pages on unresolved read-only links', async () => {
    const files: Record<string, string> = {
      ...seed.files,
      'Evidence/R-2 Email Directing Change of Bank Account.md':
        `${seed.files['Evidence/R-2 Email Directing Change of Bank Account.md']}\n\nMissing ref: [[Schedule 4 Missing In Bundle]]\n`,
    };
    let counter = 0;
    const vault = new MemoryVault(files);
    const repo = new VaultRepository(vault, () => `m1-doc-${++counter}`);
    await seedDisclosure(repo);
    const opened = await WorkspaceSession.open(repo, { delayMs: 0 });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    setSession(opened.value);
    const initialPageCount = Object.keys(opened.value.getState().pages).length;

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    // Open R-2 from Chronology source chip
    const r2Btn = [...host.querySelectorAll('button.whoop-source')].find((b) =>
      b.textContent?.includes('R-2 Email Directing Change of Bank Account'),
    )!;
    await click(r2Btn);
    for (let i = 0; i < 40 && !host.querySelector('.ProseMirror a.page-link'); i++) {
      await act(async () => sleep(25));
    }

    // Clicking unresolved link in read-only demo must NOT create a page
    const missingInline = [...host.querySelectorAll('.ProseMirror a.page-link')].find((a) =>
      a.textContent?.includes('Schedule 4 Missing In Bundle'),
    )!;
    expect(missingInline).toBeTruthy();
    expect(missingInline.getAttribute('aria-disabled')).toBe('true');
    await click(missingInline);
    expect(Object.keys(opened.value.getState().pages)).toHaveLength(initialPageCount);

    // Clicking valid inline evidence link navigates to X-1 inside Shell
    const x1Inline = [...host.querySelectorAll('.ProseMirror a.page-link')].find((a) =>
      a.textContent?.includes('X-1 Email Header Extract'),
    )!;
    await click(x1Inline);
    for (let i = 0; i < 30 && !host.querySelector('.whoop-doc')?.textContent?.includes('Email Header Extract'); i++) {
      await act(async () => sleep(25));
    }
    expect(host.querySelector('.whoop-doc')?.textContent).toContain('Email Header Extract');

    // Clicking inline "Chronology" link returns to the Chronology timeline screen
    const chronoInline = [...host.querySelectorAll('.ProseMirror a.page-link')].find(
      (a) => a.textContent?.trim() === 'Chronology',
    )!;
    await click(chronoInline);
    expect(host.querySelectorAll('.ct-event')).toHaveLength(19);

    await act(async () => root.unmount());
    await opened.value.close();
  }, 20_000);

  it('dismisses the right-panel overlay on iPad widths when opening a cited source', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 768 });
    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    await click(host.querySelector('button[aria-label="Toggle side panel"]')!);
    expect(host.querySelector('.ww-layout-backdrop')).toBeTruthy();

    const askDisputed = [...host.querySelectorAll('.rp-suggest-main')].find((b) =>
      b.textContent?.includes('Summarise the disputed events'),
    )!;
    await click(askDisputed);
    for (let i = 0; i < 40 && !host.querySelector('.rp-cite'); i++) {
      await act(async () => sleep(25));
    }
    const citeBtn = host.querySelector('.rp-cite')!;
    expect(citeBtn).toBeTruthy();
    await click(citeBtn);

    // Overlay and backdrop must close so the opened document is visible
    expect(host.querySelector('.whoop-doc')).toBeTruthy();
    expect(host.querySelector('.ww-layout-backdrop')).toBeNull();
    expect(host.querySelector('.whoop-right-wrap')?.classList.contains('is-closed')).toBe(true);

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);
});
