// Astra verdict 2026-12-22 R1/R2 (kimi26): one shared budget per
// exhibit job, charged in real time on every decompression path.
// Attack first: a failed archive must keep its charge, a nested
// container and its leaves are each charged once (no leak, no
// double), Office XML extraction draws on the same job budget, and
// many small files hit the entry cap. Limits here are scaled down
// through planExhibitImport options; product numbers are unchanged.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { unzipCapped } from '../core/importer';
import { emptyWorkspace } from '../core/model';
import { docText } from './data';
import { planExhibitImport } from './exhibitImport';

let seq = 0;
const newId = () => `id-${++seq}`;
const zeros = (n: number) => new Uint8Array(n);
const plan = (
  entries: Array<{ path: string; data: Uint8Array }>,
  limits: { maxFileBytes: number; maxTotalBytes: number; maxEntries: number },
) => planExhibitImport(emptyWorkspace(), entries, null, newId, 1, { limits });

describe('R2 shared job budget', () => {
  it('cross-ZIP aggregate: two archives under the cap alone do not both fit', () => {
    const a = zipSync({ 'a.txt': zeros(600) });
    const b = zipSync({ 'b.txt': zeros(600) });
    const result = plan(
      [
        { path: 'a.zip', data: a },
        { path: 'b.zip', data: b },
      ],
      { maxFileBytes: 10_000, maxTotalBytes: 1000, maxEntries: 100 },
    );
    expect(result.imported).toHaveLength(1);
    expect(result.failures.length).toBeGreaterThan(0);
  });

  it('failed archive keeps its charge: work produced before the failure still counts', () => {
    // first entry inflates 800 bytes, second entry is over the
    // per-file cap so the whole archive fails — the 800 produced
    // bytes were real work/residency and must stay charged, so the
    // following 800-byte archive no longer fits a 1000-byte job
    const bad = zipSync({ 'big.txt': zeros(800), 'huge.txt': zeros(2000) });
    const good = zipSync({ 'good.txt': zeros(800) });
    const result = plan(
      [
        { path: 'bad.zip', data: bad },
        { path: 'good.zip', data: good },
      ],
      { maxFileBytes: 1000, maxTotalBytes: 1000, maxEntries: 100 },
    );
    expect(result.imported).toHaveLength(0);
    expect(result.failures.map((f) => f.path)).toContain('bad.zip');
    expect(result.failures.map((f) => f.path)).toContain('good.zip');
  });

  it('nested container + leaves charged once each: container bytes are not free', () => {
    const inner = zipSync({ 'leaf.txt': zeros(500) });
    const outer = zipSync({ 'inner.zip': inner, 'sibling.txt': zeros(400) });
    // leaf-only accounting would be 900; true charge is
    // inner-container bytes + 500 + 400
    const tight = plan([{ path: 'outer.zip', data: outer }], {
      maxFileBytes: 10_000,
      maxTotalBytes: 940,
      maxEntries: 100,
    });
    expect(tight.imported.length).toBeLessThan(2);
    // exact-fit boundary: no double charge, everything imports
    const exact = plan([{ path: 'outer.zip', data: outer }], {
      maxFileBytes: 10_000,
      maxTotalBytes: inner.length + 500 + 400,
      maxEntries: 100,
    });
    expect(exact.imported).toHaveLength(2);
    expect(exact.failures).toHaveLength(0);
  });

  it('Office XML extraction draws on the same job budget across files', () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>${'a'.repeat(4000)}</w:t></w:r></w:p></w:body></w:document>`;
    const make = () => zipSync({ 'word/document.xml': strToU8(xml) });
    const one = make();
    // stored bytes for three files + room for ~1.5 XML extractions
    const maxTotalBytes = 3 * one.length + Math.floor(xml.length * 1.5);
    const result = plan(
      [
        { path: 'a.docx', data: make() },
        { path: 'b.docx', data: make() },
        { path: 'c.docx', data: make() },
      ],
      { maxFileBytes: 10_000, maxTotalBytes, maxEntries: 100 },
    );
    expect(result.imported).toHaveLength(3); // originals still stored
    const withText = result.imported.filter((item) =>
      docText(result.docs[item.pageId]).includes('aaaa'),
    );
    expect(withText).toHaveLength(1);
    const without = result.imported.filter(
      (item) => !docText(result.docs[item.pageId]).includes('aaaa'),
    );
    for (const item of without)
      expect(docText(result.docs[item.pageId])).toMatch(/could not be extracted/);
  });

  it('many small files hit the independent entry cap, neighbours past it listed', () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({
      path: `f${i}.txt`,
      data: strToU8('0123456789'),
    }));
    const result = plan(entries, { maxFileBytes: 1000, maxTotalBytes: 1_000_000, maxEntries: 10 });
    expect(result.imported).toHaveLength(10);
    expect(result.failures).toHaveLength(20);
  });

  it('many small entries inside one zip hit the entry cap', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 30; i++) entries[`f${i}.txt`] = strToU8('0123456789');
    const result = plan([{ path: 'many.zip', data: zipSync(entries) }], {
      maxFileBytes: 1000,
      maxTotalBytes: 1_000_000,
      maxEntries: 10,
    });
    expect(result.imported).toHaveLength(0);
    expect(result.failures.length).toBeGreaterThan(0);
  });
});

describe('R1 actual-byte budget + peak memory (measured, labelled)', () => {
  it('high-expansion large entry: charge equals produced bytes, retained on failure', () => {
    const big = zipSync({ 'big.bin': zeros(8 * 1024 * 1024) });
    const budget = { total: 0, entries: 0 };
    const before = process.memoryUsage();
    const out = unzipCapped(big, { maxTotalBytes: 16 * 1024 * 1024 }, budget);
    const after = process.memoryUsage();
    expect(out[0]!.data.length).toBe(8 * 1024 * 1024);
    expect(budget.total).toBe(8 * 1024 * 1024);
    // peak transient is NOT claimed ≤4MB (inflater buffers, chunk
    // retention, final concat, original residency); this only bounds
    // observed growth to a small multiple of the produced entry
    const growth = Math.max(after.heapUsed - before.heapUsed, after.arrayBuffers - before.arrayBuffers);
    console.info(
      `[R1 peak] produced=8MiB heapDelta=${((after.heapUsed - before.heapUsed) / 1048576).toFixed(1)}MiB ` +
        `arrayBuffersDelta=${((after.arrayBuffers - before.arrayBuffers) / 1048576).toFixed(1)}MiB rss=${(after.rss / 1048576).toFixed(0)}MiB`,
    );
    expect(growth).toBeLessThan(64 * 1024 * 1024);

    // failure mid-stream keeps the charge (lying-low header is in
    // importHardening; here an honest entry over a small cap)
    const failBudget = { total: 0, entries: 0 };
    expect(() =>
      unzipCapped(big, { maxTotalBytes: 1024 * 1024, maxEntryBytes: 16 * 1024 * 1024 }, failBudget),
    ).toThrow(/too large|limit/i);
    expect(failBudget.entries).toBe(1);
  });

  it('attachment store chunking bounds in-flight bytes and count', async () => {
    const importer = (await import('../core/importer')) as Record<string, unknown>;
    const chunk = importer.chunkWithinBudget as
      | ((items: Array<{ size: number }>, maxBytes: number, maxCount: number) => Array<Array<{ size: number }>>)
      | undefined;
    expect(typeof chunk).toBe('function');
    const files = Array.from({ length: 10 }, () => ({ size: 30 }));
    const chunks = chunk!(files, 100, 100);
    for (const part of chunks) expect(part.reduce((s, f) => s + f.size, 0)).toBeLessThanOrEqual(100);
    expect(chunks.flat()).toHaveLength(10);
    // a single oversize file travels alone (bounded by per-file cap)
    const mixed = chunk!([{ size: 500 }, { size: 10 }, { size: 10 }], 100, 100);
    expect(mixed[0]).toHaveLength(1);
    // count bound
    const byCount = chunk!(Array.from({ length: 25 }, () => ({ size: 1 })), 1_000_000, 10);
    for (const part of byCount) expect(part.length).toBeLessThanOrEqual(10);
    expect(byCount.flat()).toHaveLength(25);
  });
});
