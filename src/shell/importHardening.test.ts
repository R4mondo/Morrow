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
    expect(plan.pages.map((p) => p.title)).toEqual(['ok.txt']);
    expect(plan.failures.map((f) => f.path)).toContain('bundle.zip');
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
    expect(read('src/app/editor/Media.ts')).toMatch(/isDestroyed[\s\S]{0,300}deleteFiles/);
  });
  it('wiring: vault putFiles rolls back files written before a mid-batch failure', () => {
    const repo = read('src/storage/vaultRepository.ts');
    expect(repo).toMatch(/putFiles[\s\S]{0,2000}catch[\s\S]{0,600}(delete|remove)/i);
  });
});
