// @vitest-environment happy-dom
// Interaction sweep: render the shell over the real Aldermere vault and click
// through it — five screens, a chronology status edit, a source jump, a new
// timetable item, and the disclosure lines those actions append.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { Shell } from './Shell';
import { DISCLOSURE_FILE } from './disclosure';

const VAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../files/aldermere-vault');

function readVault(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) Object.assign(out, readVault(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let counter = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!existsSync(VAULT))('shell interaction sweep', () => {
  it('walks five screens, edits, adds, and logs', async () => {
    const vault = new MemoryVault(readVault(VAULT));
    const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
      delayMs: 0,
    });
    if (!opened.ok) throw new Error(opened.error);
    const session = opened.value;
    setSession(session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell)));
    const text = () => host.textContent ?? '';
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
    const click = async (el: Element) => {
      await act(async () => {
        el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await sleep(10);
      });
    };

    // AI Insight first, derived from the vault
    expect(text()).toContain('AI Insight');
    expect(text()).toContain('disputed events');

    // Chronology: 19 rows, edit one status
    await click(button('Chronology'));
    expect(host.querySelectorAll('.whoop-table tbody tr')).toHaveLength(19);
    const status = [...host.querySelectorAll<HTMLSelectElement>('select')].find(
      (s) => s.getAttribute('aria-label')?.includes('Impersonation') && s.getAttribute('aria-label')?.endsWith('status'),
    )!;
    expect(status.value).toBe('disputed');
    await act(async () => {
      status.value = 'agreed';
      status.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(10);
    });
    const row = Object.values(session.getState().pages).find((p) => p.title.includes('Impersonation'))!;
    expect(row.properties.status).toBe('agreed');

    // source jump opens the evidence document in the editable engine editor
    await click(button('R-2 Email Directing Change of Bank Account'));
    expect(text()).toContain('R-2 Email Directing Change of Bank Account');
    for (let i = 0; i < 50 && !host.querySelector('.whoop-editor [contenteditable="true"]'); i++) {
      await act(async () => sleep(20));
    }
    expect(host.querySelector('.whoop-editor [contenteditable="true"]')).toBeTruthy();
    expect(text()).toContain('Linked from');

    // Canvas is the engine CanvasView: 14 draggable nodes, not static cards
    await click(button('Canvas'));
    expect(text()).toContain('Issue-Evidence Map');
    for (let i = 0; i < 50 && host.querySelectorAll('.canvas-node').length < 14; i++) {
      await act(async () => sleep(20));
    }
    expect(host.querySelector('.canvas-view')).toBeTruthy();
    expect(host.querySelectorAll('.canvas-node')).toHaveLength(14);

    // drag issue1 by (+120, +40): layout saves through the engine + logs
    const nodeEl = host.querySelector<HTMLElement>('[data-node="issue1"]')!;
    const canvasEl = host.querySelector<HTMLElement>('.canvas-view')!;
    const pointer = async (el: Element, type: string, x: number, y: number) => {
      await act(async () => {
        el.dispatchEvent(
          new window.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }),
        );
        await sleep(10);
      });
    };
    await pointer(nodeEl, 'pointerdown', 100, 100);
    await pointer(canvasEl, 'pointermove', 220, 140);
    await pointer(canvasEl, 'pointerup', 220, 140);
    await act(async () => sleep(600)); // canvas save debounce is 400ms

    // Timetable: board + add an item
    await click(button('Timetable'));
    // seed dates are in 2026 H1, so the board honestly reports overdue items
    expect(text()).toMatch(/days|overdue/);
    expect(text()).toContain('Joint chronology exchange');

    // demo clock: pinning today re-derives the board, seed dates untouched
    const clockInput = host.querySelector<HTMLInputElement>('input[aria-label="Demo clock today"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(clockInput, '2026-01-09');
      clockInput.dispatchEvent(new window.Event('input', { bubbles: true }));
      clockInput.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(10);
    });
    expect(text()).toContain('7 days');
    expect(text()).toContain('0 overdue');
    expect(text()).toContain('Demo clock: 2026-01-09');
    await click(button('Use real today'));
    expect(text()).not.toContain('Demo clock:');
    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="New timetable item title"]')!;
    const dueInput = host.querySelector<HTMLInputElement>('input[aria-label="New item due date"]')!;
    const setValue = async (el: HTMLInputElement, value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
        setter.call(el, value);
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
        await sleep(10);
      });
    };
    await setValue(titleInput, 'Costs submissions');
    await setValue(dueInput, '2026-06-12');
    await click(button('Add'));
    expect(text()).toContain('Costs submissions');

    // Disclosure: both actions logged, chain verified, read-only table
    await act(async () => sleep(50));
    await click(button('Disclosure'));
    expect(text()).toContain('Append-only log');
    expect(text()).toContain('hash chain verified');
    expect(text()).toContain('status Disputed -> Agreed');
    expect(text()).toContain('layout updated');
    expect(text()).toContain('added "Costs submissions"');
    expect(host.querySelector('.whoop-main input, .whoop-main select')).toBeNull();

    // one-click export downloads Disclosure Log.md and records itself
    const downloads: string[] = [];
    const urlApi = URL as unknown as { createObjectURL?: (b: Blob) => string; revokeObjectURL?: () => void };
    const originalCreate = urlApi.createObjectURL;
    urlApi.createObjectURL = () => 'blob:mock';
    urlApi.revokeObjectURL = () => {};
    const anchorClick = window.HTMLAnchorElement.prototype.click;
    window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    };
    await click(button('Export Disclosure Log.md'));
    await act(async () => sleep(50));
    window.HTMLAnchorElement.prototype.click = anchorClick;
    urlApi.createObjectURL = originalCreate;
    expect(downloads).toEqual(['Disclosure Log.md']);
    expect(text()).toContain('exported as Disclosure Log.md');

    // edits reached the vault files
    await session.flush();
    const rowFile = [...vault.files.keys()].find((p) => p.includes('Impersonation email'))!;
    expect(vault.text(rowFile)).toContain('Agreed');
    expect(vault.text(`.morrow/${DISCLOSURE_FILE}`)!.trim().split('\n')).toHaveLength(4);
    const canvasFile = [...vault.files.keys()].find((p) => p.endsWith('.canvas'))!;
    const diskCanvas = JSON.parse(vault.text(canvasFile)!) as { nodes: { id: string; x: number; y: number }[] };
    const diskIssue1 = diskCanvas.nodes.find((n) => n.id === 'issue1')!;
    // exact delta depends on fit-zoom (0-size container in happy-dom);
    // the drag must have moved the node right/down and persisted it
    expect(diskIssue1.x).toBeGreaterThan(-900);
    expect(diskIssue1.y).toBeGreaterThan(-420);

    await act(async () => root.unmount());
    await session.close();
    // lazy engine editor/canvas + save debounces: >5s under parallel load
  }, 20_000);
});
