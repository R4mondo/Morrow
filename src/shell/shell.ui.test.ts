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

    // source jump opens the evidence document
    await click(button('R-2 Email Directing Change of Bank Account'));
    expect(text()).toContain('R-2 Email Directing Change of Bank Account');

    // Canvas renders cards
    await click(button('Canvas'));
    expect(text()).toContain('Issue-Evidence Map');

    // Timetable: board + add an item
    await click(button('Timetable'));
    // seed dates are in 2026 H1, so the board honestly reports overdue items
    expect(text()).toMatch(/days|overdue/);
    expect(text()).toContain('Joint chronology exchange');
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
    expect(text()).toContain('added "Costs submissions"');
    expect(host.querySelector('.whoop-main input, .whoop-main select')).toBeNull();

    // edits reached the vault files
    await session.flush();
    const rowFile = [...vault.files.keys()].find((p) => p.includes('Impersonation email'))!;
    expect(vault.text(rowFile)).toContain('Agreed');
    expect(vault.text(`.morrow/${DISCLOSURE_FILE}`)!.trim().split('\n')).toHaveLength(2);

    await act(async () => root.unmount());
    await session.close();
  });
});
