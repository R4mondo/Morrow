// Wave 15 (kimi26): backup-restore attachment identity was id-only.
// A backup file whose id already existed was dropped without comparing
// bytes, so the restored page silently pointed at whatever different
// file already held that id; canvas file nodes and page covers were
// not remapped when a file landed under a new id; and a vault backup's
// attachments (ids are vault paths) were rejected by parseBackup at
// all. Second target: CSV-into-database (5000 rows) and PDF import
// (500 pages) truncated silently, unlike archive import's problems.
// Each test was red before its fix.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fileIdsInDoc, remapFileIds } from '../core/doc';
import { newPageMeta } from '../core/model';
import type { DocNode, WorkspaceState } from '../core/model';
import * as portability from '../core/portability';
import { bytesToBase64, parseBackup, planRestore } from '../core/portability';
import type { BackupFile } from '../core/portability';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

type FilePlan = {
  store: Array<{ file: BackupFile; freshId: boolean }>;
  identical: number;
  conflicts: number;
  differingIds: Set<string>;
};
const planBackupFiles = (
  portability as unknown as {
    planBackupFiles: (
      files: BackupFile[],
      existingIds: ReadonlySet<string>,
      existingBytes: ReadonlyMap<string, Uint8Array>,
    ) => FilePlan;
  }
).planBackupFiles;

const backupFile = (id: string, bytes: number[], name = 'exhibit.pdf'): BackupFile => ({
  id,
  name,
  type: 'application/pdf',
  size: bytes.length,
  createdAt: 0,
  data: bytesToBase64(new Uint8Array(bytes)),
});

const imageDoc = (fileId: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'image', attrs: { fileId } }],
});
const canvasDoc = (file: string): DocNode => ({
  type: 'doc',
  content: [
    {
      type: 'canvas',
      attrs: {
        nodes: [{ id: 'n1', type: 'file', file, x: 0, y: 0, width: 200, height: 100 }],
        edges: [],
      },
    },
  ],
});

describe('wave15 backup attachment identity is content, not id', () => {
  it('same id, same length, different bytes is a conflict stored under a fresh id', () => {
    const plan = planBackupFiles(
      [backupFile('f1', [1, 2, 3])],
      new Set(['f1']),
      new Map([['f1', new Uint8Array([1, 2, 4])]]),
    );
    expect(plan.conflicts).toBe(1);
    expect(plan.store).toHaveLength(1);
    expect(plan.store[0]!.freshId).toBe(true);
    expect(plan.differingIds.has('f1')).toBe(true);
  });

  it('same id and identical bytes (name aside) is already present, not re-stored', () => {
    const plan = planBackupFiles(
      [backupFile('f1', [1, 2, 3], 'renamed.pdf')],
      new Set(['f1']),
      new Map([['f1', new Uint8Array([1, 2, 3])]]),
    );
    expect(plan.identical).toBe(1);
    expect(plan.store).toHaveLength(0);
    expect(plan.differingIds.size).toBe(0);
  });

  it('a missing attachment is stored keeping its id; an unreadable existing one is not overwritten', () => {
    const missing = planBackupFiles([backupFile('f1', [1])], new Set(), new Map());
    expect(missing.store[0]!.freshId).toBe(false);
    expect(missing.differingIds.has('f1')).toBe(true);
    // listed but bytes could not be read: never clobber it in place
    const unreadable = planBackupFiles([backupFile('f1', [1])], new Set(['f1']), new Map());
    expect(unreadable.conflicts).toBe(1);
    expect(unreadable.store[0]!.freshId).toBe(true);
  });

  it('a vault backup attachment id (a vault path) survives parseBackup', () => {
    const parsed = parseBackup(
      JSON.stringify({
        format: 'morrow-backup',
        schemaVersion: 3,
        pages: [{ id: 'a', title: 'Award' }],
        docs: { a: imageDoc('attachments/exhibit 1.pdf') },
        files: [
          {
            id: 'attachments/exhibit 1.pdf',
            name: 'exhibit 1.pdf',
            type: 'application/pdf',
            size: 1,
            createdAt: 0,
            data: 'QQ==',
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.files.map((file) => file.id)).toEqual(['attachments/exhibit 1.pdf']);
    expect(parsed.value.problems).toEqual([]);
  });

  it('a traversal or scheme attachment id is still rejected', () => {
    const parsed = parseBackup(
      JSON.stringify({
        format: 'morrow-backup',
        schemaVersion: 3,
        pages: [],
        docs: {},
        files: [
          { id: '../outside.pdf', name: 'x.pdf', type: 'application/pdf', size: 1, createdAt: 0, data: 'QQ==' },
          { id: 'https://evil.example/x.pdf', name: 'x.pdf', type: 'application/pdf', size: 1, createdAt: 0, data: 'QQ==' },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.files).toHaveLength(0);
    expect(parsed.value.problems).toHaveLength(2);
  });
});

describe('wave15 file references remap everywhere they ride', () => {
  it('remapFileIds rewrites canvas file nodes, not only image/attachment nodes', () => {
    const remapped = remapFileIds(canvasDoc('old-id'), new Map([['old-id', 'attachments/new.pdf']]));
    expect(JSON.stringify(remapped)).toContain('attachments/new.pdf');
    expect(JSON.stringify(remapped)).not.toContain('old-id');
  });

  it('fileIdsInDoc counts canvas file nodes as stored files the doc points at', () => {
    expect(fileIdsInDoc(canvasDoc('canvas-file'))).toEqual(['canvas-file']);
  });

  it('an otherwise identical page whose attachment differs restores as a copy', () => {
    const page = newPageMeta({ id: 'a', parentId: null, title: 'Award' });
    const existing: WorkspaceState = { pages: { a: page }, docs: { a: imageDoc('f1') } };
    const backup = { pages: [page], docs: { a: imageDoc('f1') }, files: [], problems: [] };
    const plan = planRestore(existing, backup, () => 'copy0', new Set(['f1']));
    expect(plan.skipped).toBe(0);
    expect(plan.pages.map((p) => p.id)).toEqual(['copy0']);
    // guard: no differing attachment, the identical page still skips
    const quiet = planRestore(existing, backup, () => 'copy0', new Set());
    expect(quiet.skipped).toBe(1);
  });

  it('cover and canvas references also defeat the identical-page skip', () => {
    const covered = newPageMeta({ id: 'a', parentId: null, title: 'Award', cover: 'f-cover' });
    const board = newPageMeta({ id: 'b', parentId: null, title: 'Board', kind: 'canvas' });
    const existing: WorkspaceState = {
      pages: { a: covered, b: board },
      docs: { a: imageDoc('other'), b: canvasDoc('f-canvas') },
    };
    const backup = {
      pages: [covered, board],
      docs: { a: imageDoc('other'), b: canvasDoc('f-canvas') },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(existing, backup, () => `copy${n++}`, new Set(['f-cover', 'f-canvas']));
    expect(plan.skipped).toBe(0);
    expect(plan.pages).toHaveLength(2);
  });

  it('a gradient cover is not a file reference', () => {
    const page = newPageMeta({ id: 'a', parentId: null, title: 'Award', cover: 'gradient-3' });
    const existing: WorkspaceState = { pages: { a: page }, docs: { a: imageDoc('f1') } };
    const backup = { pages: [page], docs: { a: imageDoc('f1') }, files: [], problems: [] };
    const plan = planRestore(existing, backup, () => 'copy0', new Set(['gradient-3']));
    expect(plan.skipped).toBe(1);
  });

  it('restoreBackup wires content comparison, fresh ids and cover remapping', () => {
    const operations = read('src/app/operations.ts');
    const restore = operations.slice(operations.indexOf('export async function restoreBackup'));
    expect(restore).toContain('planBackupFiles(');
    expect(restore).toContain('getFile(');
    expect(restore).toContain('freshId');
    expect(restore).toContain('cover');
  });

  it('legacy copy carries canvas/cover files too', () => {
    const legacy = read('src/app/legacy.ts');
    expect(legacy).toContain('referencedFileIds(');
    expect(legacy).toContain('cover');
  });
});

describe('wave15 import truncation is said out loud', () => {
  it('csv into a database reports rows past the cap instead of dropping them silently', () => {
    const operations = read('src/app/operations.ts');
    const csv = operations.slice(
      operations.indexOf('export async function importCsvIntoDatabase'),
      operations.indexOf('export async function importMarkdown'),
    );
    expect(csv).toMatch(/only the first/i);
    expect(csv).toContain('body.length');
  });

  it('pdf import reports pages past the cap', () => {
    const pdf = read('src/app/pdfImport.ts');
    expect(pdf).toContain('totalPages');
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/only the first .* pages/i);
  });
});
