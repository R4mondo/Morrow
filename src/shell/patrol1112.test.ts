// Patrol 1112 residual E1/E2/E3 (kimi26), attack first.
// E1 inlineMath code-span fence merges with edge backticks, tracking
// image revives. E2 calendar auto-refresh + sync-diagnostics copy +
// MCP-config copy left no disclosure line. E3 docx colspan and md
// orderedList start interpolated untrusted numbers verbatim.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { docToDocx } from '../core/docx';
import { docToMarkdown } from '../core/markdown/serialize';
import type { DocNode } from '../core/model';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const text = (value: string): DocNode => ({ type: 'text', text: value });
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });
const math = (latex: string): DocNode => ({ type: 'inlineMath', attrs: { latex } });

describe('E1 inlineMath degrade stays inert at backtick edges', () => {
  it('latex starting with a backtick does not break the code span', () => {
    const out = docToMarkdown(doc(para(math('`x$` ![t](https://evil.example/q.png)'))), {
      safeExport: true,
    });
    // padded code span: opening and closing fence runs are equal and
    // the image syntax stays inside it
    expect(out).toMatch(/^`` `x\$` !\[t\]\(https:\/\/evil\.example\/q\.png\) ``\n?$/);
  });
  it('latex ending with a backtick does not break the code span', () => {
    const out = docToMarkdown(doc(para(math('![t](https://evil.example/q.png) $x`'))), {
      safeExport: true,
    });
    expect(out).toMatch(/^`` !\[t\]\(https:\/\/evil\.example\/q\.png\) \$x` ``\n?$/);
  });
});

describe('E3 numeric interpolation is sanitised', () => {
  const list = (start: unknown): DocNode => ({
    type: 'orderedList',
    attrs: { start },
    content: [{ type: 'listItem', content: [para(text('one'))] }],
  });
  it('md orderedList start NaN/Infinity/huge falls back or clamps', () => {
    for (const start of [Number.NaN, Number.POSITIVE_INFINITY, 1e20, -5]) {
      const out = docToMarkdown(doc(list(start)), { safeExport: true });
      expect(out).not.toMatch(/NaN|Infinity|100000000000000000000/);
      expect(out).toMatch(/^\d+\. one/);
    }
    expect(docToMarkdown(doc(list(3)), { safeExport: true })).toMatch(/^3\. one/);
  });
  it('md table-cell orderedList start is sanitised too', () => {
    const cell: DocNode = {
      type: 'tableCell',
      content: [list(Number.NaN)],
    };
    const table: DocNode = {
      type: 'table',
      content: [{ type: 'tableRow', content: [cell] }],
    };
    const out = docToMarkdown(doc(table), { safeExport: true });
    expect(out).not.toContain('NaN');
  });
  it('docx colspan Infinity/huge clamps to the grid cap', () => {
    const cell = (colspan: unknown): DocNode => ({
      type: 'tableCell',
      attrs: { colspan },
      content: [para(text('x'))],
    });
    const table = (colspan: unknown): DocNode =>
      doc({ type: 'table', content: [{ type: 'tableRow', content: [cell(colspan)] }] });
    for (const colspan of [Number.POSITIVE_INFINITY, 1e9, Number.NaN]) {
      const files = docToDocx(table(colspan), { title: 'T', picture: () => null, titleOf: () => null });
      const xml = Object.values(files)
        .filter((value): value is string => typeof value === 'string')
        .join('\n');
      expect(xml).not.toMatch(/Infinity|1000000000|NaN/);
      const span = /gridSpan w:val="(\d+)"/.exec(xml);
      if (span) expect(Number(span[1])).toBeLessThanOrEqual(100);
    }
  });
});

describe('E2 disclosure wiring for the three missed exits', () => {
  it('calendar auto-refresh records through recordedImport', () => {
    const calendars = read('src/app/calendars.ts');
    expect(calendars).toMatch(/refreshCalendars[\s\S]*recordedImport\('calendar subscription refresh'/);
  });
  it('sync diagnostics copy records through recordedCopy', () => {
    const sync = read('src/app/components/SyncSettings.tsx');
    expect(sync).toMatch(/recordedCopy\('sync diagnostics'/);
    expect(sync).toMatch(/recordedCopy\('sync diagnostics', \(\) =>[\s\S]{0,120}syncDiagnostics/);
  });
  it('MCP config copy records through recordedCopy', () => {
    const assistant = read('src/app/assistant/AssistantSettings.tsx');
    expect(assistant).toMatch(/recordedCopy\('MCP config'/);
    expect(assistant).not.toMatch(/await copyText\(mcpJson\)/);
  });
});
