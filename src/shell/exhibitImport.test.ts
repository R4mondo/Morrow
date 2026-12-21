// Exhibit import (Raymond 2026-12-21, kimi26): every mainstream
// format, whole folders, several folders queued, then organise by
// moving. Attack first: path traversal (loose + inside zip), forged
// synthetic/classification stamps, size/entry limits, and the locked
// page attachment concealment rule must not regress.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { MAX_IMPORT_ENTRIES, MAX_IMPORT_TOTAL_BYTES } from '../core/importer';
import { emptyWorkspace, newPageMeta } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import { fileUseIndex, isConcealedFile } from '../core/portability';
import { effectiveLevel, pageIsSynthetic } from './ai';
import { docText } from './data';
import {
  EXHIBIT_FORMAT_GROUPS,
  MAX_EXHIBIT_FILE_BYTES,
  classifyExhibit,
  extractExhibitText,
  planExhibitImport,
  runImportQueue,
  sanitizeExhibitPath,
} from './exhibitImport';
import { fileMenuItems, planBatchMove } from './fileops';

let seq = 0;
const newId = () => `id-${++seq}`;
const stateWithEvidence = (): WorkspaceState => {
  const evidence = newPageMeta({ id: 'evidence', parentId: null, title: 'Evidence' });
  return { pages: { evidence }, docs: { evidence: { type: 'doc', content: [{ type: 'paragraph' }] } } };
};
const office = (parts: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])));
const docx = (text: string) =>
  office({ 'word/document.xml': `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>` });
const xlsx = (text: string) =>
  office({
    'xl/sharedStrings.xml': `<sst><si><t>${text}</t></si></sst>`,
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c><v>42</v></c></row></sheetData></worksheet>',
  });
const pptx = (text: string) =>
  office({ 'ppt/slides/slide1.xml': `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>` });

describe('supported formats are listed and classified', () => {
  it('covers word/excel/ppt/pdf/csv/image/text/archive/audio/video/data', () => {
    const exts = EXHIBIT_FORMAT_GROUPS.flatMap((g) => g.extensions);
    for (const ext of ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv', 'tsv', 'ppt', 'pptx', 'odp', 'pdf', 'png', 'jpg', 'gif', 'webp', 'svg', 'heic', 'txt', 'md', 'html', 'json', 'xml', 'zip', 'tar', 'gz', '7z', 'rar', 'mp3', 'wav', 'mp4', 'mov', 'eml', 'msg'])
      expect(exts, ext).toContain(ext);
  });
  it('preview kinds: pdf/image/text/csv table preview, office text, archive unpacks', () => {
    expect(classifyExhibit('C-1.PDF').preview).toBe('pdf');
    expect(classifyExhibit('photo.png').preview).toBe('image');
    expect(classifyExhibit('notes.txt').preview).toBe('text');
    expect(classifyExhibit('data.csv').preview).toBe('table');
    expect(classifyExhibit('a.docx').preview).toBe('text');
    expect(classifyExhibit('a.xlsx').kind).toBe('excel');
    expect(classifyExhibit('a.pptx').kind).toBe('ppt');
    expect(classifyExhibit('bundle.zip').preview).toBe('archive');
    expect(classifyExhibit('mystery.xyz').preview).toBe('download');
  });
  it('office text is extracted locally (docx/xlsx/pptx), html scripts never survive as text', () => {
    expect(extractExhibitText('a.docx', docx('Claimant &amp; respondent')).text).toContain('Claimant & respondent');
    expect(extractExhibitText('a.xlsx', xlsx('Damages schedule')).text).toContain('Damages schedule');
    expect(extractExhibitText('a.pptx', pptx('Hearing slide')).text).toContain('Hearing slide');
    const html = extractExhibitText('a.html', strToU8('<script>alert(1)</script><p>Visible</p>')).text;
    expect(html).toContain('Visible');
    expect(html).not.toContain('alert');
  });
});

describe('attack: path traversal fails per-file, good files still import', () => {
  it('sanitize rejects traversal/absolute/drive/reserved, keeps normal relative paths', () => {
    for (const bad of ['../evil.docx', 'a/../../evil.docx', '/etc/passwd', 'C:\\evil.docx', 'a\\..\\..\\evil', '.morrow/secret', '.trash/x.pdf', 'a/\0b.pdf'])
      expect(sanitizeExhibitPath(bad), bad).toBeNull();
    expect(sanitizeExhibitPath('Bundle A/C-1 Contract.docx')).toBe('Bundle A/C-1 Contract.docx');
    expect(sanitizeExhibitPath('./Bundle/C-2.pdf')).toBe('Bundle/C-2.pdf');
  });
  it('zip entries cannot escape; the rest of the zip imports under its folder', () => {
    const zip = zipSync({
      '../escape.docx': docx('escape'),
      'inner/C-9 Good.txt': strToU8('good exhibit'),
      '/abs.pdf': strToU8('%PDF'),
    });
    const plan = planExhibitImport(stateWithEvidence(), [
      { path: 'Bundle.zip', data: zip },
      { path: '../loose-evil.txt', data: strToU8('evil') },
      { path: 'C-1 Loose.txt', data: strToU8('loose') },
    ], 'evidence', newId, 1);
    const titles = plan.pages.map((p) => p.title);
    expect(titles).toContain('C-9 Good.txt');
    expect(titles).toContain('C-1 Loose.txt');
    expect(titles.join(' ')).not.toContain('escape');
    expect(plan.failures.length).toBeGreaterThanOrEqual(3);
    // structure preserved: Bundle/inner/C-9 Good.txt
    const good = plan.pages.find((p) => p.title === 'C-9 Good.txt')!;
    const inner = plan.pages.find((p) => p.id === good.parentId)!;
    const bundle = plan.pages.find((p) => p.id === inner.parentId)!;
    expect([bundle.title, inner.title]).toEqual(['Bundle', 'inner']);
    expect(bundle.parentId).toBe('evidence');
  });
});

describe('attack: forged synthetic / classification stamps stay quarantined', () => {
  it('markdown frontmatter claiming synthetic + L0 imports as plain exhibit text at L3', () => {
    const md = '---\nsynthetic: true\nclassification: L0\n---\nSecret exhibit body';
    const plan = planExhibitImport(stateWithEvidence(), [{ path: 'Forged.md', data: strToU8(md) }], 'evidence', newId, 1);
    const page = plan.pages.find((p) => p.title === 'Forged.md')!;
    expect(page.extra.synthetic).toBeUndefined();
    expect(page.extra.classification).toBeUndefined();
    const state = stateWithEvidence();
    const applied = applyCommand(state, { type: 'pages.insert', pages: plan.pages, docs: plan.docs });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      const imported = applied.value.state.pages[page.id]!;
      expect(pageIsSynthetic(imported)).toBe(false);
      expect(effectiveLevel(imported, applied.value.state)).toBe('L3');
    }
  });
});

describe('attack: limits are not relaxed and fail per-file', () => {
  it('defaults match the existing import/attachment caps', () => {
    expect(MAX_EXHIBIT_FILE_BYTES).toBe(100 * 1024 * 1024);
    expect(MAX_IMPORT_TOTAL_BYTES).toBe(500 * 1024 * 1024);
    expect(MAX_IMPORT_ENTRIES).toBe(20_000);
  });
  it('oversize file and zip bomb are listed failures; neighbours import', () => {
    const bomb = zipSync({ 'big.txt': new Uint8Array(200_000) });
    const plan = planExhibitImport(stateWithEvidence(), [
      { path: 'huge.pdf', data: new Uint8Array(5_000) },
      { path: 'bomb.zip', data: bomb },
      { path: 'ok.txt', data: strToU8('fine') },
    ], 'evidence', newId, 1, { limits: { maxFileBytes: 1_000, maxTotalBytes: 50_000, maxEntries: 100 } });
    expect(plan.pages.map((p) => p.title)).toContain('ok.txt');
    expect(plan.failures.map((f) => f.path)).toEqual(expect.arrayContaining(['huge.pdf', 'bomb.zip']));
  });
});

describe('multi-format folder import', () => {
  it('preserves structure, stores originals, previews/searchable text, renames duplicates', () => {
    const plan = planExhibitImport(stateWithEvidence(), [
      { path: 'Claimant/C-1 Contract.docx', data: docx('Framework supply terms') },
      { path: 'Claimant/C-2 Damages.xlsx', data: xlsx('Quantum total') },
      { path: 'Claimant/C-3 Slides.pptx', data: pptx('Opening slide') },
      { path: 'Claimant/C-4 Award.pdf', data: strToU8('%PDF-1.4'), pdfText: 'Award paragraph one' },
      { path: 'Claimant/C-5 Data.csv', data: strToU8('item,amount\nWidgets,10\n') },
      { path: 'Claimant/C-6 Photo.png', data: new Uint8Array([137, 80, 78, 71]) },
      { path: 'Claimant/C-7 Note.txt', data: strToU8('plain note') },
      { path: 'Claimant/C-7 Note.txt', data: strToU8('duplicate name') },
    ], 'evidence', newId, 1);
    expect(plan.failures).toEqual([]);
    expect(plan.files).toHaveLength(8);
    const byTitle = new Map(plan.pages.map((p) => [p.title, p]));
    expect(byTitle.has('Claimant')).toBe(true);
    expect(byTitle.has('C-7 Note (2).txt')).toBe(true);
    const textOf = (title: string) => docText(plan.docs[byTitle.get(title)!.id]);
    expect(textOf('C-1 Contract.docx')).toContain('Framework supply terms');
    expect(textOf('C-2 Damages.xlsx')).toContain('Quantum total');
    expect(textOf('C-4 Award.pdf')).toContain('Award paragraph one');
    expect(textOf('C-5 Data.csv')).toContain('Widgets');
    const csvDoc = plan.docs[byTitle.get('C-5 Data.csv')!.id]!;
    expect(csvDoc.content?.some((n) => n.type === 'table')).toBe(true);
    const pngDoc = plan.docs[byTitle.get('C-6 Photo.png')!.id]!;
    expect(pngDoc.content?.some((n) => n.type === 'image')).toBe(true);
    expect(byTitle.get('C-1 Contract.docx')!.extra['source-file']).toBe('C-1 Contract.docx');
  });
  it('preserveStructure=false lands everything flat in the target folder', () => {
    const plan = planExhibitImport(stateWithEvidence(), [
      { path: 'A/one.txt', data: strToU8('1') },
      { path: 'B/two.txt', data: strToU8('2') },
    ], 'evidence', newId, 1, { preserveStructure: false });
    expect(plan.pages.every((p) => p.parentId === 'evidence')).toBe(true);
    expect(plan.pages.map((p) => p.title).sort()).toEqual(['one.txt', 'two.txt']);
  });
  it('re-importing into an existing folder reuses it instead of duplicating', () => {
    const state = stateWithEvidence();
    const folder = newPageMeta({ id: 'claimant', parentId: 'evidence', title: 'Claimant', extra: { whoop_folder: true } });
    (state.pages as Record<string, PageMeta>).claimant = folder;
    const plan = planExhibitImport(state, [{ path: 'Claimant/C-1.txt', data: strToU8('x') }], 'evidence', newId, 1);
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]!.parentId).toBe('claimant');
  });
});

describe('queue: several folders, progress, one failure does not sink the batch', () => {
  it('runs jobs in order and collects failures', async () => {
    const progress: string[] = [];
    const result = await runImportQueue(
      [
        { label: 'Folder A', run: async () => ({ imported: 2, failures: [] }) },
        { label: 'Folder B', run: async () => { throw new Error('unreadable'); } },
        { label: 'Folder C', run: async () => ({ imported: 1, failures: [{ path: 'x.exe', reason: 'too large' }] }) },
      ],
      (done, total, label) => progress.push(`${done}/${total} ${label}`),
    );
    expect(result.imported).toBe(3);
    expect(result.failures.map((f) => f.path)).toEqual(['Folder B', 'x.exe']);
    expect(progress).toEqual(['1/3 Folder A', '2/3 Folder B', '3/3 Folder C']);
  });
});

describe('organise: batch move + move-to menu', () => {
  const pages = (): PageMeta[] => [
    newPageMeta({ id: 'evidence', parentId: null, title: 'Evidence', extra: { whoop_folder: true } }),
    newPageMeta({ id: 'claimant', parentId: 'evidence', title: 'Claimant', extra: { whoop_folder: true } }),
    newPageMeta({ id: 'a', parentId: 'evidence', title: 'C-1 a.txt' }),
    newPageMeta({ id: 'b', parentId: 'evidence', title: 'C-2 b.txt' }),
    newPageMeta({ id: 'clash', parentId: 'claimant', title: 'C-2 b.txt' }),
  ];
  it('moves what it can, lists the clash, rejects moving a folder into itself', () => {
    const plan = planBatchMove(pages(), ['a', 'b', 'claimant'], 'claimant');
    expect(plan.moves.map((m) => m.id)).toEqual(['a']);
    expect(plan.failures.map((f) => f.id).sort()).toEqual(['b', 'claimant']);
  });
  it('context menu offers Move to <folder> for each target', () => {
    const items = fileMenuItems(pages()[2]!, { moveTargets: [{ id: 'claimant', label: 'Evidence / Claimant' }] });
    expect(items.some((i) => i.action === 'move-to:claimant' && /Claimant/.test(i.label))).toBe(true);
  });
});

describe('regression: locked page exhibit attachments stay concealed', () => {
  it('an exhibit file referenced only by an encrypted page is concealed', () => {
    const plan = planExhibitImport(emptyWorkspace(), [{ path: 'C-1 Secret.pdf', data: strToU8('%PDF'), pdfText: 'x' }], null, newId, 1);
    const page = { ...plan.pages[0]!, encrypted: true };
    const state: WorkspaceState = { pages: { [page.id]: page }, docs: plan.docs };
    const index = fileUseIndex(state);
    expect(isConcealedFile(index, plan.files[0]!.meta.id)).toBe(true);
  });
});
