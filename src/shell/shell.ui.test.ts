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
    // habit surface: the doc screen puts the rail away to icons, so a
    // nav button may carry its label only as aria-label
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
      )!;
    const click = async (el: Element) => {
      await act(async () => {
        el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await sleep(10);
      });
    };
    // L2 (kimi26): poll to a wall-clock deadline, not a fixed
    // iteration count — 50x20ms expired under parallel-suite load
    // before the editor mounted, the recurring shell.ui flake
    const waitFor = async (cond: () => boolean, timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!cond() && Date.now() < deadline) await act(async () => sleep(20));
    };

    // AI tab first, derived from the vault
    expect(text()).toContain('Today · 3 to review');
    expect(text()).toContain('marked disputed');
    const aiSwitch = () =>
      host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label^="AI mode"]')!;
    expect(aiSwitch().getAttribute('aria-label')).toContain('AI mode Demo');
    expect(aiSwitch().getAttribute('aria-checked')).toBe('false');
    // one operable switch in the top bar; the rail only notes the mode
    expect(host.querySelectorAll('button[role="switch"][aria-label^="AI mode"]')).toHaveLength(1);
    expect(text()).toContain('Demo · local extract · logged'); // no endpoint configured: never Cloud (kimi26)
    expect(text()).toContain('Synthetic demo · CC BY 4.0');
    expect(text()).not.toContain('Demo date');
    expect(host.querySelector('[aria-label^="Save status"]')).toBeTruthy();

    // ask the vault: sourced answer, honestly labelled retrieval fallback
    // (no cloud endpoint is configured in this environment)
    const askInput = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask the vault"]')!;
    const type = async (el: HTMLTextAreaElement, value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
        setter.call(el, value);
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
        await sleep(10);
      });
    };
    await type(askInput, 'Which email directed payment of INV-1041 to a new bank account?');
    await click(host.querySelector('button[aria-label="Ask"]')!);
    await waitFor(() => text().includes('not a model answer'));
    expect(text()).toContain('not a model answer');
    const chip = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('R-2'),
    )!;
    expect(chip).toBeTruthy();

    // source chip opens the document inside the shell; chat survives the trip
    await click(chip);
    expect(text()).toContain('R-2 Email Directing Change of Bank Account');
    await click(button('Chronology'));
    expect(text()).toContain('not a model answer');

    // switch flips to Local; with no Ollama running the failure is honest
    await click(aiSwitch());
    expect(aiSwitch().getAttribute('aria-label')).toContain('AI mode Local');
    expect(aiSwitch().getAttribute('aria-checked')).toBe('true');
    const askInput2 = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask the vault"]')!;
    await type(askInput2, 'Which email directed payment of INV-1041 to a new bank account?');
    await click(host.querySelector('button[aria-label="Ask"]')!);
    await waitFor(() => text().includes('Local endpoint localhost:11434 unreachable'));
    expect(text()).toContain('Local endpoint localhost:11434 unreachable');
    await click(aiSwitch());
    expect(aiSwitch().getAttribute('aria-label')).toContain('AI mode Demo');

    // Chronology: 19 rows, edit one status
    await click(button('Chronology'));
    expect(host.querySelectorAll('.ct-event')).toHaveLength(19);
    expect(host.querySelectorAll('.ct-phase')).toHaveLength(4);
    expect(text()).toContain('The contested payment');
    expect(text()).toContain('Worked on this case');
    expect(text()).toContain('local count');
    const status = [...host.querySelectorAll<HTMLSelectElement>('select')].find(
      (s) => s.getAttribute('aria-label')?.includes('Impersonation') && s.getAttribute('aria-label')?.endsWith('status'),
    )!;
    expect(status.value).toBe('disputed');
    await act(async () => {
      status.value = 'agreed';
      status.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(10);
    });
    // editProp is disclosure-guarded (async verify) since Lane A: poll
    let row = Object.values(session.getState().pages).find((p) => p.title.includes('Impersonation'))!;
    await waitFor(() => {
      row = Object.values(session.getState().pages).find((p) => p.title.includes('Impersonation'))!;
      return row.properties.status === 'agreed';
    });
    expect(row.properties.status).toBe('agreed');

    // manual add: inline form, lands in the vault, logged as Manual
    await click(host.querySelector('button[aria-label="New chronology event"]')!);
    const setInput = async (label: string, value: string) => {
      const el = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
        await sleep(10);
      });
    };
    await setInput('New chronology event title', 'Extension requested by respondent');
    await setInput('New chronology event date', '2025-04-20');
    await setInput('New chronology event source', 'C-10');
    await click(host.querySelector('button[aria-label="Add chronology event"]')!);
    await waitFor(() => host.querySelectorAll('.ct-event').length >= 20);
    expect(host.querySelectorAll('.ct-event')).toHaveLength(20);
    expect(text()).toContain('Extension requested by respondent');

    // source jump opens the evidence document in the editable engine editor
    await click(button('R-2 Email Directing Change of Bank Account'));
    expect(text()).toContain('R-2 Email Directing Change of Bank Account');
    await waitFor(() => !!host.querySelector('.whoop-editor [contenteditable="true"]'));
    expect(host.querySelector('.whoop-editor [contenteditable="true"]')).toBeTruthy();
    expect(text()).toContain('Linked from');

    // Canvas is the engine CanvasView: 14 draggable nodes, not static cards.
    // demo-closure: opening zoom must be readable, not fit-all 26% —
    // stub the frame size that reproduced 26% at a 1440 window
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 645, height: 600, left: 0, top: 0, right: 645, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    await click(button('Canvas'));
    expect(text()).toContain('Issue-Evidence Map');
    await waitFor(() => host.querySelectorAll('.canvas-node').length >= 14);
    expect(host.querySelector('.canvas-view')).toBeTruthy();
    expect(host.querySelectorAll('.canvas-node')).toHaveLength(14);
    expect(host.querySelector('.canvas-zoom')?.textContent).toBe('65%');
    HTMLElement.prototype.getBoundingClientRect = origRect;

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

    // explicit Add card button (guardedEdit + addCardToCanvas)
    await click(host.querySelector('button[aria-label="Add card to canvas"]')!);
    await waitFor(() => host.querySelectorAll('.canvas-node').length >= 15);
    expect(host.querySelectorAll('.canvas-node')).toHaveLength(15);

    // double-clicking a page node opens it in the shell DocScreen, not the
    // Morrow router (happy-dom has no layout, so elementFromPoint is stubbed)
    const pageNode = host.querySelector<HTMLElement>('[data-node="f-r2"]')!;
    const originalFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => pageNode;
    await act(async () => {
      canvasEl.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, clientX: 10, clientY: 10 }));
      await sleep(10);
    });
    document.elementFromPoint = originalFromPoint;
    expect(text()).toContain('R-2 Email Directing Change of Bank Account');
    expect(host.querySelector('.whoop-doc')).toBeTruthy();

    // Timetable: board + add an item. The demo date defaults inside the
    // seed period (labelled on screen), so the board opens alive, not
    // all-overdue; one click returns to the real today.
    await click(button('Timetable'));
    expect(text()).toContain('Joint chronology exchange');
    expect(text()).toContain('7 days');
    expect(text()).toContain('0 overdue');
    // Gantt is the default board: milestone bars + today line, list one toggle away
    expect(host.querySelectorAll('.ct-bar')).toHaveLength(5);
    expect(host.querySelector('.ct-today-line')).toBeTruthy();
    await click(button('List'));
    expect(text()).toContain('Pleadings');
    await click(button('Gantt'));
    expect(text()).not.toContain('Demo date');
    // the pin itself lives in Settings > Workspace, not the top bar
    await click(button('Settings'));
    await click(button('Workspace'));
    await click(button('Use real today'));
    await click(button('Timetable'));
    expect(text()).toMatch(/overdue/);
    // pinning again re-derives the board, seed dates untouched
    await click(button('Settings'));
    await click(button('Workspace'));
    const clockInput = host.querySelector<HTMLInputElement>('input[aria-label="Demo clock today"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(clockInput, '2026-01-09');
      clockInput.dispatchEvent(new window.Event('input', { bubbles: true }));
      clockInput.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(10);
    });
    await click(button('Timetable'));
    expect(text()).toContain('7 days');
    expect(text()).toContain('Demo today · 2026-01-09'); // C board clock label; top bar carries no demo date
    await click(button('Add deadline'));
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
    await waitFor(() => text().includes('Costs submissions'));
    expect(text()).toContain('Costs submissions');

    // Disclosure: both actions logged, chain verified, read-only table
    await act(async () => sleep(300)); // disclosure lines land after the vault flush
    await click(button('Disclosure'));
    expect(text()).toContain('Append-only ·');
    expect(text()).toContain('entries · hash chain');
    expect(text()).toContain('hash chain verified');
    expect(text()).toContain('status Disputed -> Agreed');
    expect(text()).toContain('layout updated');
    // wave8: the first edit cleared the row's synthetic flag (wave6
    // anti-forgery), so the vault no longer reads synthetic and later
    // title-bearing lines withhold — same rule as AI source names
    expect(text()).toContain('Timetable: manually added a row (title and due date withheld at level L2)');
    expect(text()).toContain('Read-only');
    expect(text()).toContain('Chronology: manually added a row (title and date withheld at level L2)');
    expect(text()).toContain('card manually added');
    expect(text()).toContain('Manual · no AI invoked');
    // both AI questions logged intent + result (Demo fallback, Local failure)
    expect(text()).toContain('AI question');
    expect(text()).toContain('AI answer');
    expect(text()).toContain('local retrieval extract');
    expect(text()).toContain('FAILED');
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
    await click(host.querySelector('button[title="Export Disclosure Log.md"]')!); // B: short label, full name in title
    await act(async () => sleep(50));
    window.HTMLAnchorElement.prototype.click = anchorClick;
    urlApi.createObjectURL = originalCreate;
    expect(downloads).toEqual(['Disclosure Log.md']);
    expect(text()).toContain('exported as Disclosure Log.md');

    // edits reached the vault files
    await session.flush();
    const rowFile = [...vault.files.keys()].find((p) => p.includes('Impersonation email'))!;
    expect(vault.text(rowFile)).toContain('Agreed');
    // 9 lines before export (shell edits incl. 2 manual adds + 2 AI
    // questions x intent/result) + wave8 export intent + outcome
    expect(vault.text(`.morrow/${DISCLOSURE_FILE}`)!.trim().split('\n')).toHaveLength(11);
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
  }, 60_000);

  it('settings pinned below files; folders and files create into the vault', async () => {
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
    await act(async () => sleep(50));
    const text = () => host.textContent ?? '';
    const click = async (el: Element) => {
      await act(async () => {
        el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await sleep(10);
      });
    };
    // L2 (kimi26): poll to a wall-clock deadline, not a fixed
    // iteration count — 50x20ms expired under parallel-suite load
    // before the editor mounted, the recurring shell.ui flake
    const waitFor = async (cond: () => boolean, timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!cond() && Date.now() < deadline) await act(async () => sleep(20));
    };
    const byLabel = (label: string) => host.querySelector(`[aria-label="${label}"]`)!;
    const type = async (el: HTMLInputElement, value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
        setter.call(el, value);
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
        await sleep(10);
      });
    };
    const enter = async (el: HTMLInputElement) => {
      await act(async () => {
        el.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await sleep(10);
      });
    };

    // Settings sits after the files tree in the rail, not in the nav
    const rail = host.querySelector('.whoop-rail')!;
    expect(rail.querySelector('.whoop-nav')!.textContent).not.toContain('Settings');
    const order = [...rail.children].map((c) => c.className);
    expect(order.findIndex((c) => c.includes('fc-files-wrap'))).toBeLessThan(order.findIndex((c) => c.includes('whoop-nav-settings')));
    // Evidence renders as a folder with its documents nested inside
    expect(byLabel('Collapse Evidence')).toBeTruthy();
    expect(text()).toContain('Framework Supply Agreement'); // B: ref lives in the badge, name shows whole
    expect(text()).toContain('C-1');

    // new subfolder under Evidence via its hover action
    await click(byLabel('New subfolder in Evidence'));
    const folderInput = host.querySelector<HTMLInputElement>('input[aria-label="New folder name"]')!;
    await type(folderInput, 'Submissions');
    await enter(folderInput);
    expect(text()).toContain('Submissions');
    expect(byLabel('Collapse Submissions')).toBeTruthy();

    // duplicate sibling name is rejected inline, nothing created
    await click(byLabel('New subfolder in Evidence'));
    const dupInput = host.querySelector<HTMLInputElement>('input[aria-label="New folder name"]')!;
    await type(dupInput, 'submissions');
    await enter(dupInput);
    expect(text()).toContain('already exists here');
    await act(async () => {
      dupInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(10);
    });

    // new file inside the new folder opens as a document
    await click(byLabel('New file in Submissions'));
    const fileInput = host.querySelector<HTMLInputElement>('input[aria-label="New file name"]')!;
    await type(fileInput, 'Skeleton Argument');
    await enter(fileInput);
    await waitFor(() => text().includes('Skeleton Argument')); // disclosure-guarded create (Lane A)
    expect(text()).toContain('Skeleton Argument');

    // both land in the vault at the nested paths, folder mark in frontmatter
    await act(async () => sleep(200));
    await session.flush();
    const paths = [...vault.files.keys()];
    expect(paths).toContain('Evidence/Submissions.md');
    expect(paths).toContain('Evidence/Submissions/Skeleton Argument.md');
    expect(vault.text('Evidence/Submissions.md')).toContain('whoop_folder');
    const log = vault.text(`.morrow/${DISCLOSURE_FILE}`)!;
    expect(log).toContain('Created folder');
    expect(log).toContain('Created file');

    // file centre (brief 72 §12/13): Evidence folder -> bundle groups
    // in the centre column, group -> documents, icon view, open a file,
    // Back returns into the centre, breadcrumb returns to the groups
    // opening the new file put the rail away (habit surface); expand it
    await click(byLabel('Expand sidebar'));
    const evidenceRow = host.querySelector('.whoop-files .whoop-tree-row.is-folder .whoop-tree-name')!;
    await click(evidenceRow);
    expect(host.querySelector('.fc-root')).toBeTruthy();
    expect([...host.querySelectorAll('.fc-crumb')].map((c) => c.textContent)).toEqual(['Files', 'Evidence']);
    expect(host.querySelectorAll('.fc-row')).toHaveLength(4);
    const claimantRow = [...host.querySelectorAll('.fc-row')].find((r) => r.textContent?.includes('C — Claimant'))!;
    await click(claimantRow);
    expect(host.querySelector('.fc-head h1')!.textContent).toBe('C — Claimant');
    expect(host.querySelectorAll('.fc-row')).toHaveLength(8);
    expect(host.querySelector('.fc-row .fc-ref')!.textContent).toBe('C-1');
    await click(byLabel('Icon view'));
    expect(host.querySelectorAll('.fc-tile')).toHaveLength(8);
    const frameworkTile = [...host.querySelectorAll('.fc-tile')].find((t) =>
      t.textContent?.includes('Framework Supply Agreement'),
    )!;
    await click(frameworkTile);
    await waitFor(() => !host.querySelector('.fc-root'));
    expect(host.querySelector('.fc-root')).toBeNull();
    expect(text()).toContain('Framework Supply Agreement');
    await click(byLabel('Back'));
    expect(host.querySelector('.fc-head h1')!.textContent).toBe('C — Claimant');
    const evidenceCrumb = [...host.querySelectorAll('.fc-crumb')].find((c) => c.textContent === 'Evidence')!;
    await click(evidenceCrumb);
    expect(host.querySelectorAll('.fc-tile')).toHaveLength(4); // icon view persists
    await click(byLabel('List view'));
    expect(host.querySelectorAll('.fc-row')).toHaveLength(4);

    // collapse hides the nested file (after the close animation,
    // brief 72 §9); settings still opens its screen
    await click(byLabel('Collapse Evidence'));
    // poll instead of a fixed sleep: under parallel-suite load the close
    // animation's unmount can land after 340ms (flaky in full runs)
    await waitFor(
      () => !host.querySelector('.whoop-files')!.textContent?.includes('Skeleton Argument'),
    );
    expect(host.querySelector('.whoop-files')!.textContent).not.toContain('Skeleton Argument');
    await click(byLabel('Settings'));
    expect(text()).toContain('Settings');

    await act(async () => root.unmount());
    await session.close();
  }, 60_000);
});
