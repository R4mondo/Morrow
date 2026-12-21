// Patrol remainder 2026-12-21 (kimi26): 0952 definite 11 (old import
// entrances had no disclosure record) + 1012 register (trashed
// single-page export, export aggregate budget, copy egress, docx
// numeric sanitising). Attack-first: each case is the patrol's
// construction, then the wiring that keeps every entrance on it.
// 0952-12 duplicate-import dedup is a Raymond decision (see ledger);
// nothing here pins a dedup policy.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { docToDocx } from '../core/docx';
import type { DocNode } from '../core/model';
import { exportTotalWithinBudget, MAX_EXPORT_TOTAL_BYTES } from '../core/portability';
import { recordedCopy, recordedImport } from '../app/platform/recordedSave';
import { DisclosureLog } from './disclosure';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

function logHarness(failOnWrite = 0) {
  let text: string | null = null;
  let writes = 0;
  const log = new DisclosureLog(
    {
      read: async () => text,
      write: async (next) => {
        writes += 1;
        if (writes === failOnWrite) throw new Error('log disk full');
        text = next;
      },
    },
    { dedupWindowMs: 0 },
  );
  return { log };
}

describe('1012 docx: numeric attrs and XML-invalid chars are sanitised', () => {
  const para = (content: DocNode[]): DocNode => ({ type: 'paragraph', content });
  const item = (text: string): DocNode => ({
    type: 'listItem',
    content: [para([{ type: 'text', text }])],
  });

  it('float/NaN/Infinity list starts never reach w:startOverride', () => {
    for (const start of [2.5, Number.NaN, Number.POSITIVE_INFINITY, -3, 1e20]) {
      const doc: DocNode = {
        type: 'doc',
        content: [{ type: 'orderedList', attrs: { start }, content: [item('one')] }],
      };
      const numbering = String(
        docToDocx(doc, { title: 'T', picture: () => null, titleOf: () => null })['word/numbering.xml'],
      );
      const match = /<w:startOverride w:val="([^"]+)"/.exec(numbering);
      expect(match, `start=${start}`).not.toBeNull();
      expect(match![1]).toMatch(/^\d+$/);
      expect(Number(match![1])).toBeGreaterThanOrEqual(0);
      expect(Number(match![1])).toBeLessThanOrEqual(1_000_000);
    }
  });

  it('NaN picture geometry never reaches cx/cy', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [
        { type: 'image', attrs: { fileId: 'f1', width: Number.NaN, alt: 'x' } },
        { type: 'image', attrs: { fileId: 'f2', width: Number.POSITIVE_INFINITY, alt: 'y' } },
      ],
    };
    const body = String(
      docToDocx(doc, {
        title: 'T',
        picture: (id) => ({
          data: new Uint8Array([1]),
          extension: 'png',
          width: id === 'f1' ? Number.NaN : 0,
          height: Number.NaN,
        }),
        titleOf: () => null,
      })['word/document.xml'],
    );
    expect(body).not.toContain('NaN');
    expect(body).not.toContain('Infinity');
    for (const match of body.matchAll(/c[xy]="([^"]+)"/g)) {
      expect(match[1]).toMatch(/^\d+$/);
      expect(Number(match[1])).toBeGreaterThan(0);
    }
  });

  it('U+FFFE/U+FFFF and lone surrogates are stripped from text and title', () => {
    const dirty = 'a\uFFFEb\uFFFFc\uD800d\uDC00e';
    const doc: DocNode = { type: 'doc', content: [para([{ type: 'text', text: dirty }])] };
    const files = docToDocx(doc, { title: dirty, picture: () => null, titleOf: () => null });
    for (const part of ['word/document.xml', 'docProps/core.xml']) {
      const xml = String(files[part]);
      expect(xml).not.toContain('\uFFFE');
      expect(xml).not.toContain('\uFFFF');
      expect(xml).not.toMatch(/[\uD800-\uDFFF]/);
      expect(xml).toContain('abcde');
    }
  });
});

describe('0952-11: old import entrances are disclosure-recorded, intent first', () => {
  it('intent precedes the import, outcome carries counts only, never a filename', async () => {
    const { log } = logHarness();
    const order: string[] = [];
    const result = await recordedImport(
      'markdown/archive import',
      async () => {
        order.push(`import after ${(await log.entries()).length} entries`);
        return '3 pages, 1 attachment';
      },
      { log, notify: () => {} },
    );
    expect(result).toBe('3 pages, 1 attachment');
    expect(order).toEqual(['import after 1 entries']);
    const entries = await log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.kind).toBe('import');
    expect(entries[0]!.summary).toMatch(/started/i);
    expect(entries[1]!.summary).toContain('3 pages, 1 attachment');
    expect(JSON.stringify(entries)).not.toMatch(/\.md|Exhibit|secret/i);
  });

  it('an unwritable log means nothing is imported (fail-closed)', async () => {
    const { log } = logHarness(1);
    const run = vi.fn(async () => '1 page');
    await expect(recordedImport('backup restore', run, { log, notify: () => {} })).rejects.toThrow(
      /disclosure/i,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('a failed import records outcome=failed and the error still reaches the caller', async () => {
    const { log } = logHarness();
    await expect(
      recordedImport(
        'csv import',
        async () => {
          throw new Error('bad csv');
        },
        { log, notify: () => {} },
      ),
    ).rejects.toThrow('bad csv');
    const entries = await log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[1]!.summary).toMatch(/failed/i);
  });

  it('nothing imported (cancelled/empty) records outcome, not success', async () => {
    const { log } = logHarness();
    const result = await recordedImport('calendar (.ics) import', async () => null, {
      log,
      notify: () => {},
    });
    expect(result).toBeNull();
    const entries = await log.entries();
    expect(entries[1]!.summary).toMatch(/nothing imported/i);
  });

  it('wiring: every old entrance goes through recordedImport', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/recordedImport\('markdown\/archive import'/);
    expect(operations).toMatch(/recordedImport\('backup restore'/);
    expect(operations).toMatch(/recordedImport\('csv import'/);
    const attachments = read('src/app/platform/attachments.ts');
    expect(attachments).toMatch(/recordedImport\('attachment store'/);
    const calendars = read('src/app/calendars.ts');
    expect(calendars).toMatch(/recordedImport\('calendar \(\.ics\) import'/);
    const database = read('src/app/components/database/DatabaseView.tsx');
    expect(database).toMatch(/recordedImport\('database calendar \(\.ics\) import'/);
  });
});

describe('1012 copy egress: copy exits are disclosure-recorded, intent first', () => {
  it('intent precedes the clipboard write; a broken log copies nothing', async () => {
    const { log } = logHarness();
    const order: string[] = [];
    const copied = await recordedCopy(
      'block link to clipboard',
      async () => {
        order.push(`copy after ${(await log.entries()).length} entries`);
        return true;
      },
      { log, notify: () => {} },
    );
    expect(copied).toBe(true);
    expect(order).toEqual(['copy after 1 entries']);

    const broken = logHarness(1);
    const write = vi.fn(async () => true);
    const refused = await recordedCopy('ai answer to clipboard', write, {
      log: broken.log,
      notify: () => {},
    });
    expect(refused).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('wiring: link/block-link/answer/citation copies are recorded', () => {
    const menus = read('src/app/editor/EditorMenus.tsx');
    expect(menus).toMatch(/recordedCopy\('link to clipboard'/);
    expect(menus).toMatch(/recordedCopy\('block link to clipboard'/);
    expect(menus).not.toMatch(/void copyText\(/);
    const shell = read('src/shell/Shell.tsx');
    expect(shell).toMatch(/recordedCopy\('citation title to clipboard'/);
    expect(shell).toMatch(/onCopyText=/);
    const rail = read('src/shell/rightpanel.tsx');
    expect(rail).toMatch(/onCopyText/);
    expect(rail).not.toMatch(/navigator\.clipboard\?\.writeText\(text\)/);
  });
});

describe('1012 export aggregate budget', () => {
  it('the cap is the established 500 MB and sums are what count', () => {
    expect(MAX_EXPORT_TOTAL_BYTES).toBe(500 * 1024 * 1024);
    expect(exportTotalWithinBudget([100, 200, 300])).toBe(true);
    expect(exportTotalWithinBudget([300 * 1024 * 1024, 300 * 1024 * 1024])).toBe(false);
    expect(exportTotalWithinBudget([MAX_EXPORT_TOTAL_BYTES])).toBe(true);
    expect(exportTotalWithinBudget([MAX_EXPORT_TOTAL_BYTES + 1])).toBe(false);
  });

  it('lying sizes (NaN/negative/infinite) never pass the budget', () => {
    expect(exportTotalWithinBudget([Number.NaN])).toBe(false);
    expect(exportTotalWithinBudget([-1])).toBe(false);
    expect(exportTotalWithinBudget([Number.POSITIVE_INFINITY])).toBe(false);
  });

  it('wiring: whole-vault/site/backup/single-page exports check the budget before building', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/exportTotalWithinBudget/);
    // zip assembly itself refuses past the cap, whatever the caller checked
    expect(operations).toMatch(/function zipBytes[\s\S]{0,400}exportTotalWithinBudget/);
    expect(operations).toMatch(/MAX_EXPORT_TOTAL_BYTES/);
  });
});

describe('1012 trashed single-page export: fail-closed pending Raymond decision', () => {
  it('wiring: md/html/docx/pdf single-page exports refuse effectively-trashed pages', () => {
    const operations = read('src/app/operations.ts');
    for (const fn of ['exportPageMarkdown', 'exportPageHtml', 'exportPageDocx', 'exportPagePdf']) {
      const start = operations.indexOf(`export async function ${fn}`);
      expect(start, fn).toBeGreaterThanOrEqual(0);
      const slice = operations.slice(start, start + 1600);
      expect(slice, fn).toMatch(
        /isEffectivelyTrashed\(state\.pages, id\)|isEffectivelyTrashed\(getState\(\)\.pages, id\)/,
      );
    }
  });
});
