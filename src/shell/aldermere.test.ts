// Day 2 acceptance against the real Aldermere vault (synthetic, CC BY 4.0):
// load through the engine, edit chronology/timetable, prove the change lands
// in the vault file and survives a reopen, and append disclosure lines.
// Skipped when the vault is not beside the clone (e.g. a bare checkout).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { displayTitle } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { nextMilestone, rowsOfTitle, sourceLinks } from './data';
import { DISCLOSURE_FILE, DisclosureLog } from './disclosure';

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
});
