// Wave 8 fresh angles (kimi26): export record-before-egress (two-phase),
// level-aware disclosure summaries (editProp/chronology plaintext values),
// Morrow-side exports carrying revision deletions.
// Each test was red before its fix.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { DisclosureLog, editPropSummary, recordedExport, summaryForLog } from './disclosure';
import { finalDoc } from './trackchanges';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

/** log whose adapter write fails on the Nth write (1-based), then recovers */
function flakyLog(failOnWrite: number) {
  let text: string | null = null;
  let writes = 0;
  const log = new DisclosureLog({
    read: async () => text,
    write: async (t) => {
      writes += 1;
      if (writes === failOnWrite) throw new Error('disk full');
      text = t;
    },
  });
  return { log, entries: () => log.entries() };
}

describe('wave8 export records intent before egress', () => {
  it('intent append failure means the file is never saved', async () => {
    const { log } = flakyLog(1);
    let saved = false;
    await expect(
      recordedExport(log, 'Export started: “Award.md”', async () => {
        saved = true;
        return true;
      }, (ok) => (ok ? 'Saved as “Award.md”' : 'cancelled')),
    ).rejects.toThrow('disk full');
    expect(saved).toBe(false);
  });

  it('outcome append failure still leaves the intent line proving egress', async () => {
    const { log, entries } = flakyLog(2);
    let saved = false;
    const result = await recordedExport(log, 'Export started: “Award.md”', async () => {
      saved = true;
      return true;
    }, (ok) => (ok ? 'Saved as “Award.md”' : 'cancelled'));
    expect(saved).toBe(true);
    expect(result).toMatchObject({ saved: true, outcomeRecorded: false });
    const summaries = (await entries()).map((e) => e.summary);
    expect(summaries).toEqual(['Export started: “Award.md”']);
  });

  it('intent lands before save, outcome after; cancel records both lines', async () => {
    const { log, entries } = flakyLog(0);
    let entriesAtSave = -1;
    const result = await recordedExport(log, 'Export started: “Award.md”', async () => {
      entriesAtSave = (await entries()).length;
      return false; // user cancels the save dialog
    }, (ok) => (ok ? 'Saved as “Award.md”' : 'Save as “Award.md” cancelled — nothing exported'));
    expect(entriesAtSave).toBe(1);
    expect(result).toMatchObject({ saved: false, outcomeRecorded: true });
    expect((await entries()).map((e) => e.summary)).toEqual([
      'Export started: “Award.md”',
      'Save as “Award.md” cancelled — nothing exported',
    ]);
  });

  it('shell export paths go through recordedExport, not save-then-record', () => {
    const shell = read('src/shell/Shell.tsx');
    expect(shell).toContain('recordedExport(');
    // the old shape: saveFile awaited, then a fire-and-forget record()
    expect(shell).not.toMatch(/const saved = await saveFile\(/);
  });
});

describe('wave8 disclosure summaries are level-aware', () => {
  const secretTitle = 'Impersonation email changes bank account to CH93';
  const before = 'Reserve CHF 4.2m — do not disclose';
  const after = 'Reserve CHF 5.0m — do not disclose';

  it('L3 (unmarked case material) withholds title, property and values', () => {
    const s = editPropSummary('Chronology', secretTitle, 'settlementReserve', before, after, 'L3', false);
    expect(s).not.toContain(secretTitle);
    expect(s).not.toContain(before);
    expect(s).not.toContain(after);
    expect(s).not.toContain('settlementReserve');
    expect(s).toContain('withheld at level L3');
  });

  it('non-synthetic L2 withholds; synthetic-vault L2 and L0/L1 keep the readable line', () => {
    expect(editPropSummary('Chronology', secretTitle, 'status', 'Disputed', 'Agreed', 'L2', false))
      .not.toContain(secretTitle);
    expect(editPropSummary('Chronology', secretTitle, 'status', 'Disputed', 'Agreed', 'L2', true))
      .toBe(`Chronology: "${secretTitle}" status Disputed -> Agreed`);
    expect(editPropSummary('Chronology', secretTitle, 'status', 'Disputed', 'Agreed', 'L1', false))
      .toContain('status Disputed -> Agreed');
    expect(editPropSummary('Chronology', secretTitle, 'status', '', 'Agreed', 'L0', false))
      .toContain('(empty) -> Agreed');
  });

  it('summaryForLog applies the same rule to title-bearing lines', () => {
    expect(summaryForLog('L3', false, `Trashed "${secretTitle}"`, 'Trashed a page (title withheld at level L3)'))
      .toBe('Trashed a page (title withheld at level L3)');
    expect(summaryForLog('L2', true, `Trashed "${secretTitle}"`, 'withheld')).toContain(secretTitle);
    expect(summaryForLog('L2', false, `Trashed "${secretTitle}"`, 'withheld')).toBe('withheld');
  });

  it('shell editProp and chronology/timetable creates use the level-aware builders', () => {
    const shell = read('src/shell/Shell.tsx');
    expect(shell).toContain('editPropSummary(');
    // manual-add full lines exist only inside logSummary(...) gating
    for (const line of shell.split('\n').filter((l) => l.includes('manually added "'))) {
      expect(line).toContain('logSummary(');
    }
    // revision events: ids only from DocRevisions, title gated at call site
    expect(shell).not.toContain('in "${displayTitle(page)}"');
  });
});

describe('wave8 Morrow exports carry no revision deletions', () => {
  const doc: DocNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'The tribunal {--[id=r1;author=AI]secretly doubts--}{++[id=r1;author=AI]notes++} the reserve.' },
          {
            type: 'text',
            text: 'see annex',
            marks: [{ type: 'link', attrs: { href: 'https://x.test/{--hidden--}public' } }],
          } as never,
        ],
      },
      { type: 'image', attrs: { alt: '{--deleted alt--}kept alt', title: '{--gone--}shown' } } as never,
    ],
  };

  it('finalDoc drops deletions in text, attrs and mark hrefs, keeps insertions', () => {
    const out = JSON.stringify(finalDoc(doc));
    expect(out).not.toContain('secretly doubts');
    expect(out).not.toContain('hidden');
    expect(out).not.toContain('deleted alt');
    expect(out).not.toContain('gone');
    expect(out).not.toContain('{--');
    expect(out).toContain('notes');
    expect(out).toContain('kept alt');
  });

  it('finalDoc does not mutate the vault doc and leaves clean docs equal', () => {
    const before = JSON.stringify(doc);
    finalDoc(doc);
    expect(JSON.stringify(doc)).toBe(before);
    const clean: DocNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'plain {brace} text' }] }] };
    expect(finalDoc(clean)).toEqual(clean);
  });

  it('every Morrow text export path applies finalDoc; backup stays a faithful vault copy', () => {
    const ops = read('src/app/operations.ts');
    // md, html, docx, all-markdown, site: each export entry point strips
    expect(ops.match(/finalDoc\(|finalState\(/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
    const backup = ops.slice(ops.indexOf('async function backupJson'), ops.indexOf('export async function exportBackup'));
    expect(backup).not.toContain('finalDoc');
  });
});
