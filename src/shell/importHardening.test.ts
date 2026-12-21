// Import-surface NO-GO four (patrol 2026-12-21 09:52, kimi26), attack
// first: (1) lying zip central-directory sizes bypass the decompressed
// budget, (2) multi-file import has no aggregate budget, (3) ICS has
// no size/event cap, (4) failed imports silently orphan attachments.
import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { takeWithinBudget, unzipAll } from '../core/importer';
import { MAX_ICS_BYTES, MAX_ICS_EVENTS, parseIcs } from '../core/ics';
import { planExhibitImport } from './exhibitImport';

const read = (path: string) => readFileSync(path, 'utf8');

/** a zip whose headers claim 1 KB while the entry really expands big */
function lyingZip(actualBytes: number): Uint8Array {
  const zip = zipSync({ 'big.txt': new Uint8Array(actualBytes) });
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let i = 0; i + 4 <= zip.length; i++) {
    const sig = view.getUint32(i, true);
    if (sig === 0x04034b50) view.setUint32(i + 22, 1024, true); // local header uncompressed size
    if (sig === 0x02014b50) view.setUint32(i + 24, 1024, true); // central directory uncompressed size
  }
  return zip;
}

describe('NO-GO 1: lying zip headers cannot bypass the decompressed budget', () => {
  it('unzipAll aborts on actual bytes, not header claims', () => {
    expect(() => unzipAll(lyingZip(300_000), { maxTotalBytes: 50_000 })).toThrow(/too large|limit/i);
  });
  it('many lying entries: aggregate actual size is what counts', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10; i++) entries[`f${i}.txt`] = new Uint8Array(30_000);
    const zip = zipSync(entries);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let i = 0; i + 4 <= zip.length; i++) {
      const sig = view.getUint32(i, true);
      if (sig === 0x04034b50) view.setUint32(i + 22, 100, true);
      if (sig === 0x02014b50) view.setUint32(i + 24, 100, true);
    }
    expect(() => unzipAll(zip, { maxTotalBytes: 50_000 })).toThrow(/too large|limit/i);
  });
  it('exhibit zip expansion uses the same actual-byte budget', () => {
    let seq = 0;
    const plan = planExhibitImport(
      { pages: {}, docs: {} },
      [{ path: 'bundle.zip', data: lyingZip(300_000) }, { path: 'ok.txt', data: new TextEncoder().encode('fine') }],
      null, () => `id-${++seq}`, 1,
      { limits: { maxTotalBytes: 50_000 } },
    );
    // Astra R2: bytes the bomb produced before failing stay charged
    // to the job, so the following file no longer fits this batch
    // (it is listed, not silently dropped) — re-import it separately
    expect(plan.pages.map((p) => p.title)).toEqual([]);
    expect(plan.failures.map((f) => f.path)).toContain('bundle.zip');
    expect(plan.failures.map((f) => f.path)).toContain('ok.txt');
  });
  it('honest zips still import whole', () => {
    const zip = zipSync({ 'a.txt': new TextEncoder().encode('hello') });
    expect(unzipAll(zip).map((e) => e.path)).toEqual(['a.txt']);
  });
});

describe('NO-GO 2: aggregate budget across a multi-file import', () => {
  it('takeWithinBudget keeps what fits and lists the rest', () => {
    const files = [{ name: 'a', size: 400 }, { name: 'b', size: 400 }, { name: 'c', size: 400 }];
    const { kept, skipped } = takeWithinBudget(files, (f) => f.size, 1000);
    expect(kept.map((f) => f.name)).toEqual(['a', 'b']);
    expect(skipped.map((f) => f.name)).toEqual(['c']);
  });
  it('two zips share one decompressed budget in unzipAll', () => {
    const budget = { total: 0, entries: 0 };
    const zip = zipSync({ 'a.txt': new Uint8Array(40_000) });
    unzipAll(zip, { maxTotalBytes: 50_000 }, 0, budget);
    expect(() => unzipAll(zip, { maxTotalBytes: 50_000 }, 0, budget)).toThrow(/too large|limit/i);
  });
  it('wiring: importMarkdown and storeFiles enforce an aggregate cap before reading', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/takeWithinBudget|aggregate/i);
    expect(operations).toMatch(/unzipAll\([\s\S]{0,80}budget/);
    const attachments = read('src/app/platform/attachments.ts');
    expect(attachments).toMatch(/MAX_STORE_TOTAL_BYTES|takeWithinBudget/);
    expect(attachments).not.toMatch(/Promise\.all\(\s*accepted\.map/);
  });
});

describe('NO-GO 3: ICS size and event caps at both entrances', () => {
  it('parseIcs caps events and field lengths', () => {
    expect(MAX_ICS_BYTES).toBeGreaterThan(0);
    expect(MAX_ICS_EVENTS).toBeGreaterThan(0);
    const many = Array.from({ length: MAX_ICS_EVENTS + 50 }, (_, i) =>
      `BEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:event ${i}\r\nEND:VEVENT`).join('\r\n');
    expect(parseIcs(many).length).toBe(MAX_ICS_EVENTS);
    const longField = parseIcs(`BEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:${'x'.repeat(5000)}\r\nEND:VEVENT`);
    expect(longField[0]!.title.length).toBeLessThanOrEqual(1000);
  });
  it('wiring: both ICS entrances check size before reading; truncation is declared', () => {
    expect(read('src/app/calendars.ts')).toMatch(/MAX_ICS_BYTES/);
    const database = read('src/app/components/database/DatabaseView.tsx');
    expect(database).toMatch(/MAX_ICS_BYTES/);
    expect(database).toMatch(/slice\(0, 2000\)[\s\S]{0,600}events\.length > 2000|only the first 2000/i);
    expect(read('src/app/components/Views.tsx')).toMatch(/importFile[\s\S]{0,400}catch/);
  });
});

describe('NO-GO 4: failed imports roll back attachments and say so', () => {
  it('wiring: operations insert/restore/capture failures delete stored files + toast', () => {
    const operations = read('src/app/operations.ts');
    // no silent bare return after pages.insert in import/restore
    const importSegment = operations.slice(operations.indexOf('export async function importMarkdown'));
    expect(importSegment).not.toMatch(/if \(!result\.ok\) return;/);
    expect(operations).toMatch(/deleteFiles\(/);
    expect(operations).toMatch(/captureFilesToToday[\s\S]{0,1200}deleteFiles/);
  });
  it('wiring: editor insertFiles rolls back when the editor is gone', () => {
    // Astra R5: rollback goes through rollbackStored, which deletes and
    // toasts the paths that remain instead of swallowing the failure
    const media = read('src/app/editor/Media.ts');
    expect(media).toMatch(/isDestroyed[\s\S]{0,300}rollbackStored/);
    expect(media).toMatch(/rollbackStored[\s\S]{0,300}deleteFiles/);
    expect(media).not.toMatch(/deleteFiles\([\s\S]{0,120}?\)\.catch\(\(\) => \{\}\)/);
  });
  it('wiring: vault putFiles rolls back files written before a mid-batch failure', () => {
    const repo = read('src/storage/vaultRepository.ts');
    // window widened for the S5 encrypted-attachment branch inside putFiles
    expect(repo).toMatch(/putFiles[\s\S]{0,4000}catch[\s\S]{0,600}(delete|remove)/i);
  });
});

describe('queue slice 2: patrol definite 5/6/8/9/10/13', () => {
  it('9: pages.insert refuses an existing trashed or encrypted parent, allows restore trees', async () => {
    const { applyCommand } = await import('../core/commands');
    const { newPageMeta, emptyDoc } = await import('../core/model');
    const parent = newPageMeta({ id: 'p', parentId: null, title: 'P', trashedAt: 5 });
    const state = { pages: { p: parent }, docs: { p: emptyDoc() } };
    const child = newPageMeta({ id: 'c', parentId: 'p', title: 'C' });
    expect(applyCommand(state, { type: 'pages.insert', pages: [child], docs: { c: emptyDoc() } }).ok).toBe(false);
    const enc = { pages: { p: { ...parent, trashedAt: null, encrypted: true } }, docs: { p: emptyDoc() } };
    expect(applyCommand(enc, { type: 'pages.insert', pages: [child], docs: { c: emptyDoc() } }).ok).toBe(false);
    // restore: parent arrives in the same batch, trashed state preserved
    const restored = applyCommand({ pages: {}, docs: {} }, {
      type: 'pages.insert', pages: [parent, child], docs: { p: emptyDoc(), c: emptyDoc() },
    });
    expect(restored.ok).toBe(true);
  });
  it('6+13: duplicate zip paths and invalid UTF-8 are declared, nothing silently lost', async () => {
    const { planArchiveImport } = await import('../core/importer');
    const { emptyWorkspace } = await import('../core/model');
    let n = 0;
    const plan = planArchiveImport(emptyWorkspace(), [
      { path: 'a/pic.png', data: new Uint8Array([1]) },
      { path: 'a/pic.png', data: new Uint8Array([2]) },
      { path: 'note.md', data: new Uint8Array([0x68, 0x69, 0xff, 0xfe]) },
    ], null, () => `id-${++n}`, 0);
    expect(plan.problems.join(' ')).toMatch(/pic\.png/);
    expect(plan.problems.join(' ')).toMatch(/UTF-8|encoding/i);
  });
  it('10: backup file meta cannot lie about size/type', async () => {
    const { parseBackup, bytesToBase64 } = await import('../core/portability');
    const backup = JSON.stringify({
      format: 'morrow-backup', schemaVersion: 3, exportedAt: '2026-01-01', pages: [], docs: {},
      files: [{ id: 'attachments/x.png', name: 'x.png', type: 'text/html', size: 999999, createdAt: 0, data: bytesToBase64(new Uint8Array([1, 2, 3])) }],
    });
    const parsed = parseBackup(backup);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.files[0]!.size).toBe(3);
      expect(parsed.value.files[0]!.type).toBe('image/png');
    }
  });
  it('5 wiring: importMarkdown skips unknown types with a note instead of garbling them as text', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/not imported \(unsupported|unsupported file type/);
  });
});

describe('re-review 1022: A-D + residuals', () => {
  it('D: directory and excluded entries count toward the entry cap', async () => {
    const { unzipCapped } = await import('../core/importer');
    const { zipSync, strToU8 } = await import('fflate');
    const dirs: Record<string, Uint8Array> = {};
    for (let i = 0; i < 50; i++) dirs[`d${i}/`] = new Uint8Array(0);
    expect(() => unzipCapped(zipSync(dirs), { maxEntries: 10 })).toThrow(/too many entries/);
    const junk: Record<string, Uint8Array> = {};
    for (let i = 0; i < 50; i++) junk[`junk${i}.bin`] = strToU8('x');
    expect(() =>
      unzipCapped(zipSync(junk), { maxEntries: 10 }, { total: 0, entries: 0 }, (name) => name.endsWith('.xml')),
    ).toThrow(/too many entries/);
  });
  it('A wiring: binaryStrings has no quadratic join in its loop', () => {
    expect(read('src/shell/exhibitImport.ts')).not.toMatch(/runs\.join\(' '\)\.length/);
  });
  it('B wiring: exhibit import log withholds source names at imported level', () => {
    const shell = read('src/shell/Shell.tsx');
    expect(shell).toMatch(/source and folder names withheld/);
    expect(shell).not.toMatch(/Imported \$\{plan\.imported\.length\} exhibits from/);
  });
  it('C: canDrop refuses encrypted/trashed targets; plan refuses encrypted parent', async () => {
    const { canDrop } = await import('./fileops');
    const { newPageMeta } = await import('../core/model');
    const drag = newPageMeta({ id: 'drag', parentId: null, title: 'C-1.pdf' });
    const enc = newPageMeta({ id: 'enc', parentId: null, title: 'Vault', encrypted: true });
    const bin = newPageMeta({ id: 'bin', parentId: null, title: 'Bin', trashedAt: 5 });
    expect(canDrop([drag, enc], 'drag', 'enc').ok).toBe(false);
    expect(canDrop([drag, bin], 'drag', 'bin').ok).toBe(false);
    const { planExhibitImport } = await import('./exhibitImport');
    const { emptyWorkspace } = await import('../core/model');
    const state = { ...emptyWorkspace(), pages: { enc } };
    let n = 0;
    const plan = planExhibitImport(
      state,
      [{ path: 'a.txt', data: new TextEncoder().encode('hi') }],
      'enc',
      () => `id-${++n}`,
      0,
    );
    expect(plan.pages.length).toBe(0);
    expect(plan.failures.length).toBeGreaterThan(0);
  });
  it('2b: import queue has a cross-job aggregate cap with listed failures', async () => {
    const { runImportQueue } = await import('./exhibitImport');
    const ran: string[] = [];
    const results = await runImportQueue(
      [
        { label: 'a', bytes: 600, run: async () => { ran.push('a'); return { imported: 1, failures: [] }; } },
        { label: 'b', bytes: 600, run: async () => { ran.push('b'); return { imported: 1, failures: [] }; } },
      ],
      undefined,
      1000,
    );
    expect(ran).toEqual(['a']);
    expect(results.failures.some((f) => f.path === 'b')).toBe(true);
  });
  it('3b: parseIcs reports truncation instead of posing as complete', async () => {
    const ics = await import('../core/ics');
    expect(typeof (ics as Record<string, unknown>).parseIcsDetailed).toBe('function');
    const many = Array.from({ length: ics.MAX_ICS_EVENTS + 5 }, (_, i) =>
      `BEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:e${i}\r\nEND:VEVENT`).join('\r\n');
    const detailed = (ics as unknown as { parseIcsDetailed: (t: string) => { events: unknown[]; truncated: boolean; total: number } }).parseIcsDetailed(many);
    expect(detailed.truncated).toBe(true);
    expect(detailed.total).toBe(ics.MAX_ICS_EVENTS + 5);
  });
  it('3c/4 wiring: DatabaseView importIcs guarded; rollback failures declared; zero-page import rolls back', () => {
    expect(read('src/app/components/database/DatabaseView.tsx')).toMatch(/importIcs[\s\S]{0,200}try \{/);
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/could not be rolled back|rollback failed/);
    expect(read('src/app/editor/Media.ts')).toMatch(/catch[\s\S]{0,300}rollbackStored/);
  });
});
