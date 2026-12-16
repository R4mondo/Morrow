// Day 2 acceptance against the real Aldermere vault (synthetic, CC BY 4.0):
// load through the engine, edit chronology/timetable, prove the change lands
// in the vault file and survives a reopen, and append disclosure lines.
// Skipped when the vault is not beside the clone (e.g. a bare checkout).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canvasDoc, canvasFromDoc } from '../core/canvas';
import { displayTitle } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { canvasPages, docText, nextMilestone, rowsOfTitle, sourceLinks } from './data';
import { DISCLOSURE_FILE, DisclosureLog, disclosureMarkdown } from './disclosure';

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

let counter = 0;
const newId = () => `id${++counter}`;

async function openVault(vault: MemoryVault) {
  const opened = await WorkspaceSession.open(new VaultRepository(vault, newId), { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

describe.skipIf(!existsSync(VAULT))('Aldermere vault, Day 2 edits', () => {
  it('loads, edits chronology + timetable to disk, logs disclosure, survives reopen', async () => {
    const vault = new MemoryVault(readVault(VAULT));
    const session = await openVault(vault);
    const state = session.getState();

    const chronology = rowsOfTitle(state, 'Chronology');
    const timetable = rowsOfTitle(state, 'Timetable');
    expect(chronology).toHaveLength(19);
    expect(timetable).toHaveLength(5);
    expect(nextMilestone(timetable, new Date('2026-01-01T00:00:00'))).toBeTruthy();
    expect(displayTitle(nextMilestone(timetable, new Date('2026-01-01T00:00:00'))!)).toContain('Joint chronology');

    // source wikilinks resolve to real evidence pages
    const impersonation = chronology.find((r) => displayTitle(r).includes('Impersonation email'))!;
    expect(sourceLinks(impersonation)).toContain('R-2 Email Directing Change of Bank Account');

    const log = new DisclosureLog({
      read: () => session.readMeta(DISCLOSURE_FILE),
      write: (text) => session.writeMeta(DISCLOSURE_FILE, text),
    });

    // edit status + date on one chronology row
    const edited = session.execute({
      type: 'page.setProperties',
      id: impersonation.id,
      values: { status: 'agreed', date: '2025-04-07' },
      now: Date.now(),
    });
    expect(edited.ok).toBe(true);
    await log.append('user', 'edit', 'Chronology: "Impersonation email changes bank account" status Disputed -> Agreed');

    // add a timetable item
    const ttParent = Object.values(state.pages).find((p) => displayTitle(p) === 'Timetable')!;
    const created = session.execute({
      type: 'page.create',
      id: newId(),
      parentId: ttParent.id,
      now: Date.now(),
      title: 'Costs submissions',
      properties: { due: '2026-06-12', stage: 'award', owner: 'both', status: 'todo', milestone: false },
    });
    expect(created.ok).toBe(true);
    await log.append('user', 'create', 'Timetable: added "Costs submissions" due 2026-06-12');
    await log.append('ai', 'ai.ask', 'Demo question on synthetic data');

    await session.flush();
    await session.close();

    // the vault file itself carries the edit (frontmatter write-back)
    const rowFile = [...vault.files.keys()].find((p) => p.includes('Impersonation email'))!;
    expect(vault.text(rowFile)).toContain('2025-04-07');
    expect(vault.text(`.morrow/${DISCLOSURE_FILE}`)).toContain('ai.ask');

    // reopen from the same files: edits and log are still there
    const reopened = await openVault(vault);
    const rows = rowsOfTitle(reopened.getState(), 'Chronology');
    const row = rows.find((r) => displayTitle(r).includes('Impersonation email'))!;
    expect(row.properties.status).toBe('agreed');
    expect(row.properties.date).toBe('2025-04-07');
    expect(rowsOfTitle(reopened.getState(), 'Timetable')).toHaveLength(6);

    const reopenedLog = new DisclosureLog({
      read: () => reopened.readMeta(DISCLOSURE_FILE),
      write: (text) => reopened.writeMeta(DISCLOSURE_FILE, text),
    });
    expect(await reopenedLog.verify()).toBe(true);
    expect((await reopenedLog.entries()).map((e) => e.kind)).toEqual(['edit', 'create', 'ai.ask']);
    await reopened.close();
  });

  it('Day 3: canvas drag + document edit land in files, survive reopen, export logs', async () => {
    const vault = new MemoryVault(readVault(VAULT));
    const session = await openVault(vault);
    const state = session.getState();
    const log = new DisclosureLog({
      read: () => session.readMeta(DISCLOSURE_FILE),
      write: (text) => session.writeMeta(DISCLOSURE_FILE, text),
    });

    // canvas: 14 nodes, drag issue1 by (+120, +40) exactly as CanvasView saves
    const boards = canvasPages(state);
    expect(boards).toHaveLength(1);
    expect(displayTitle(boards[0]!)).toBe('Issue-Evidence Map');
    const canvas = canvasFromDoc(state.docs[boards[0]!.id]);
    expect(canvas.nodes).toHaveLength(14);
    expect(canvas.edges.length).toBeGreaterThan(0);
    const issue1 = canvas.nodes.find((n) => n.id === 'issue1')!;
    const moved = {
      ...canvas,
      nodes: canvas.nodes.map((n) => (n.id === 'issue1' ? { ...n, x: n.x + 120, y: n.y + 40 } : n)),
    };
    const canvasSave = session.execute({
      type: 'page.setDoc',
      id: boards[0]!.id,
      doc: canvasDoc(moved),
      now: Date.now(),
    });
    expect(canvasSave.ok).toBe(true);
    await log.append('user', 'edit', 'Canvas: "Issue-Evidence Map" layout updated');

    // document edit: append a paragraph the way PageEditor commits
    const r2 = Object.values(state.pages).find((p) => displayTitle(p).startsWith('R-2 '))!;
    const doc = state.docs[r2.id]!;
    const editedDoc = {
      ...doc,
      content: [
        ...(doc.content ?? []),
        { type: 'paragraph', content: [{ type: 'text', text: 'Tribunal note: SPF/DKIM failure to verify.' }] },
      ],
    };
    const docSave = session.execute({ type: 'page.setDoc', id: r2.id, doc: editedDoc, now: Date.now() });
    expect(docSave.ok).toBe(true);
    await log.append('user', 'edit', `Document: "${displayTitle(r2)}" edited`);

    await session.flush();
    await session.close();

    // files on disk carry both changes
    const canvasFile = [...vault.files.keys()].find((p) => p.endsWith('.canvas'))!;
    const onDisk = JSON.parse(vault.text(canvasFile)!) as { nodes: { id: string; x: number; y: number }[] };
    const diskIssue1 = onDisk.nodes.find((n) => n.id === 'issue1')!;
    expect(diskIssue1.x).toBe(issue1.x + 120);
    expect(diskIssue1.y).toBe(issue1.y + 40);
    const r2File = [...vault.files.keys()].find((p) => p.includes('R-2 '))!;
    expect(vault.text(r2File)).toContain('Tribunal note: SPF/DKIM failure to verify.');

    // reopen: layout + note still there, export renders both lines
    const reopened = await openVault(vault);
    const reCanvas = canvasFromDoc(reopened.getState().docs[canvasPages(reopened.getState())[0]!.id]);
    expect(reCanvas.nodes.find((n) => n.id === 'issue1')!.x).toBe(issue1.x + 120);
    const reR2 = Object.values(reopened.getState().pages).find((p) => displayTitle(p).startsWith('R-2 '))!;
    expect(docText(reopened.getState().docs[reR2.id])).toContain('Tribunal note');
    const reLog = new DisclosureLog({
      read: () => reopened.readMeta(DISCLOSURE_FILE),
      write: (text) => reopened.writeMeta(DISCLOSURE_FILE, text),
    });
    const entries = await reLog.entries();
    expect(await reLog.verify()).toBe(true);
    const md = disclosureMarkdown(entries, true);
    expect(md).toContain('layout updated');
    expect(md).toContain('edited');
    await reopened.close();
  });
});
