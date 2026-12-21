// wave29 (kimi26): database `files` property references. Attack first:
// a files value is a vault file path the row opens, but no collector
// counted it — backup left the bytes behind, unused-file GC could
// delete a file in use, delete-forever never collected it, restore
// kept a value the backup did not carry (dangling, or onto whatever
// different local file held that path), a folder rename never rewrote
// it, and a snapshot recorded the value without keeping its file alive.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planArchiveImport } from '../core/importer';
import { emptyWorkspace, newPageMeta } from '../core/model';
import type { DatabaseDef, DocNode, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import {
  backupFileIds,
  fileIdsOfPages,
  planRestore,
  referencedFileIds,
  snapshotFileIds,
} from '../core/portability';

const read = (path: string) => readFileSync(path, 'utf8');
const database: DatabaseDef = {
  properties: [
    { id: 'evidence', name: 'Evidence', type: 'files', options: [] },
    { id: 'note', name: 'Note', type: 'text', options: [] },
    { id: 'related', name: 'Related', type: 'relation', options: [] },
  ],
  views: [],
};
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const dbPage = (id = 'db', fields: Partial<PageMeta> = {}): PageMeta =>
  page(id, { kind: 'database', database, ...fields });
const row = (id: string, files: string[] | string | null, fields: Partial<PageMeta> = {}): PageMeta =>
  page(id, {
    parentId: 'db',
    properties: {
      evidence: files,
      // a text or relation value that looks like a path is not a file
      note: 'attachments/not-a-file.txt',
      related: ['attachments/also-not-a-file.txt'],
    },
    ...fields,
  });
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode> = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs,
});
const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('wave29 collectors count files property values', () => {
  it('referenced/backup/delete collectors see the row file, not text or relation lookalikes', () => {
    const state = stateOf([
      dbPage(),
      row('r1', ['attachments/exhibit.pdf', 'attachments/photo.png']),
      row('r2', 'attachments/single.pdf'),
    ]);
    const expected = ['attachments/exhibit.pdf', 'attachments/photo.png', 'attachments/single.pdf'];
    expect([...referencedFileIds(state)].sort()).toEqual(expected);
    expect([...backupFileIds(state)].sort()).toEqual(expected);
    expect([...fileIdsOfPages(state, ['r1'])].sort()).toEqual([
      'attachments/exhibit.pdf',
      'attachments/photo.png',
    ]);
    expect([...fileIdsOfPages(state, ['db'])]).toEqual([]);
  });

  it('an encrypted row file stays out of backup but counts as used; reserved refs never count', () => {
    const state = stateOf([
      dbPage(),
      row('open', ['attachments/open.pdf']),
      row('secret', ['attachments/secret.pdf', '.morrow/history/x.pdf'], { encrypted: true }),
    ]);
    expect([...backupFileIds(state)]).toEqual(['attachments/open.pdf']);
    expect([...referencedFileIds(state)].sort()).toEqual(['attachments/open.pdf', 'attachments/secret.pdf']);
  });

  it('a row whose parent is not a database contributes nothing (guard)', () => {
    const orphan = page('orphan', { properties: { evidence: ['attachments/orphan.pdf'] } });
    const notDb = page('plain');
    const child = page('child', {
      parentId: 'plain',
      properties: { evidence: ['attachments/child.pdf'] },
    });
    expect([...referencedFileIds(stateOf([orphan, notDb, child]))]).toEqual([]);
  });

  it('GC, delete and legacy go through the collectors with state (wiring)', () => {
    const operations = read('src/app/operations.ts');
    // slice3: GC reads the shared fileUseIndex, which folds snapshots in
    expect(operations).toMatch(/fileUseIndex\(getState\(\), await session\.allSnapshots\(\), session\.unreadable\)/);
    expect(operations).toMatch(/snapshotFileIds\(snapshots, getState\(\)\)/);
    const legacy = read('src/app/legacy.ts');
    expect(legacy).toMatch(/snapshotFileIds\(versions,/);
    expect(legacy).toMatch(/mapPropertyFileIds/);
  });
});

describe('wave29 snapshot files property values keep their files alive', () => {
  const snapshot = (fields: Partial<Snapshot> = {}): Snapshot => ({
    id: 'snap',
    pageId: 'r1',
    title: 'r1',
    doc: { type: 'doc', content: [para('old')] },
    createdAt: 1,
    properties: { evidence: ['attachments/old-exhibit.pdf'], note: 'attachments/not-a-file.txt' },
    ...fields,
  });

  it('snapshotFileIds resolves the parent database definition from state', () => {
    const state = stateOf([dbPage(), row('r1', ['attachments/current.pdf'])]);
    expect([...snapshotFileIds([snapshot()], state)]).toEqual(['attachments/old-exhibit.pdf']);
    // and backup carries the version-only file with the carried row
    expect([...backupFileIds(state, [snapshot()])].sort()).toEqual([
      'attachments/current.pdf',
      'attachments/old-exhibit.pdf',
    ]);
  });

  it('a snapshot that recorded which properties were files survives a retype', () => {
    // the property was files when the version was kept, text by now:
    // the recorded ids still name the file the version holds
    const retyped: DatabaseDef = {
      properties: [{ id: 'evidence', name: 'Evidence', type: 'text', options: [] }],
      views: [],
    };
    const state = stateOf([dbPage('db', { database: retyped }), row('r1', null)]);
    const recorded = snapshot({ fileProperties: ['evidence'] } as Partial<Snapshot>);
    expect([...snapshotFileIds([recorded], state)]).toEqual(['attachments/old-exhibit.pdf']);
  });

  it('snapshotOf records the files properties; vault history keeps them (wiring)', () => {
    expect(read('src/storage/session.ts')).toMatch(/fileProperties/);
    expect(read('src/storage/vaultRepository.ts')).toMatch(/snapshot\.fileProperties/);
  });
});

describe('wave29 restore never leaves a files value the backup did not carry', () => {
  const backupOf = (pages: PageMeta[]) => ({ pages, docs: {}, files: [], problems: [] });

  it('unlinks uncarried values and says so; carried values keep', () => {
    const backup = backupOf([
      dbPage(),
      row('r1', ['attachments/carried.pdf', 'attachments/missing.pdf']),
      row('r2', ['attachments/only-missing.pdf']),
    ]);
    let n = 0;
    const plan = planRestore(
      emptyWorkspace(),
      backup,
      () => `new${n++}`,
      new Set(),
      new Set(['attachments/carried.pdf']),
    );
    const r1 = plan.pages.find((p) => p.id === 'r1')!;
    const r2 = plan.pages.find((p) => p.id === 'r2')!;
    expect(r1.properties.evidence).toEqual(['attachments/carried.pdf']);
    expect(r2.properties.evidence ?? null).toBeNull();
    // text/relation lookalikes are not this rule's business
    expect(r1.properties.note).toBe('attachments/not-a-file.txt');
    expect(plan.problems.join(' ')).toMatch(/attachment/i);
    // the backup's own pages are not mutated by planning
    expect(backup.pages[1]!.properties.evidence).toEqual([
      'attachments/carried.pdf',
      'attachments/missing.pdf',
    ]);
  });

  it('a differing carried file makes an identical row restore as a copy', () => {
    const existing = stateOf([dbPage(), row('r1', ['attachments/exhibit.pdf'])]);
    const backup = backupOf([dbPage(), row('r1', ['attachments/exhibit.pdf'])]);
    const plan = planRestore(
      existing,
      backup,
      () => 'copy0',
      new Set(['attachments/exhibit.pdf']),
      new Set(['attachments/exhibit.pdf']),
    );
    // the row must not skip: its file here holds different bytes, so a
    // copy is restored that the fresh-id remap can point at the backup's
    expect(plan.pages.map((p) => p.id)).toContain('copy0');
    expect(plan.skipped).toBeLessThan(2);
  });

  it('restore remaps property values to fresh ids with the docs and covers (wiring)', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/mapPropertyFileIds/);
  });
});

describe('wave29 archive import carries files property assets', () => {
  it('imports the named asset, drops and says the missing one', () => {
    const enc = (text: string) => new TextEncoder().encode(text);
    const db = [
      '---',
      'kind: database',
      'database:',
      '  properties:',
      '    - id: evidence',
      '      name: Evidence',
      '      type: files',
      '  views: []',
      '---',
      '',
      'Cases',
    ].join('\n');
    const rowText = [
      '---',
      'Evidence:',
      '  - "[[attachments/exhibit.pdf]]"',
      '  - "[[attachments/missing.pdf]]"',
      '---',
      '',
      'Row one',
    ].join('\n');
    let n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Cases.md', data: enc(db) },
        { path: 'Cases/Row one.md', data: enc(rowText) },
        { path: 'attachments/exhibit.pdf', data: enc('pdf bytes') },
      ],
      null,
      () => `id${n++}`,
      1,
    );
    // the asset travels because the row names it, not as unreferenced
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0]!.meta.name).toBe('exhibit.pdf');
    const importedRow = plan.pages.find((p) => p.title === 'Row one')!;
    expect(importedRow.properties.evidence).toEqual([plan.files[0]!.meta.id]);
    expect(plan.problems.join(' ')).toMatch(/missing\.pdf/);
  });
});

describe('wave29 rename and open follow the file', () => {
  it('vault rewrite candidates and render include property files (wiring)', () => {
    const vault = read('src/storage/vaultRepository.ts');
    expect(vault).toMatch(/fileIdsInProperties/);
    expect(vault).toMatch(/mapPropertyFileIds/);
  });

  it('opening a property file resolves where it is now; Files counts it used (wiring)', () => {
    expect(read('src/app/components/database/PropertyValue.tsx')).toMatch(/currentFileId/);
    // slice3: Files reads the same index; property files are counted
    // inside portability's pageFileIds, not re-collected in the view
    expect(read('src/app/components/FilesView.tsx')).toMatch(/currentFileUseIndex/);
    expect(read('src/core/portability.ts')).toMatch(/fileIdsInProperties\(parent\.database, page\.properties\)/);
  });
});

describe('wave29 re-attack from another angle', () => {
  it('restore resolves the definition from a database already here', () => {
    const existing = stateOf([dbPage()]);
    const backup = {
      pages: [row('r1', ['attachments/missing.pdf', 'attachments/carried.pdf'])],
      docs: {},
      files: [],
      problems: [],
    };
    const plan = planRestore(
      existing,
      backup,
      () => 'copy0',
      new Set(),
      new Set(['attachments/carried.pdf']),
    );
    expect(plan.pages[0]!.properties.evidence).toEqual(['attachments/carried.pdf']);
  });

  it('a differing carried value keeps for the remap; an identical row still skips (guards)', () => {
    const backup = {
      pages: [dbPage(), row('r1', ['attachments/exhibit.pdf'])],
      docs: {},
      files: [],
      problems: [],
    };
    const differing = planRestore(
      emptyWorkspace(),
      backup,
      () => 'copy0',
      new Set(['attachments/exhibit.pdf']),
      new Set(['attachments/exhibit.pdf']),
    );
    expect(differing.pages.find((p) => p.id === 'r1')!.properties.evidence).toEqual([
      'attachments/exhibit.pdf',
    ]);
    expect(differing.problems).toEqual([]);

    const existing = stateOf([dbPage(), row('r1', ['attachments/exhibit.pdf'])]);
    const identical = planRestore(existing, backup, () => 'copy0', new Set(), new Set());
    expect(identical.pages).toEqual([]);
    expect(identical.skipped).toBe(2);
  });

  it('a recorded empty files set is a record, not a fallback to today\u2019s definition', () => {
    const state = stateOf([dbPage(), row('r1', null)]);
    const recorded: Snapshot = {
      id: 's',
      pageId: 'r1',
      title: 'r1',
      doc: { type: 'doc', content: [para('old')] },
      createdAt: 1,
      // evidence was text when this version was kept; the path-like
      // value is words, not a file, however the property reads now
      properties: { evidence: ['attachments/words.pdf'] },
      fileProperties: [],
    };
    expect([...snapshotFileIds([recorded], state)]).toEqual([]);
  });

  it('archive values resolve relative to the row folder and through an alias', () => {
    const enc = (text: string) => new TextEncoder().encode(text);
    const db = [
      '---',
      'kind: database',
      'database:',
      '  properties:',
      '    - id: evidence',
      '      name: Evidence',
      '      type: files',
      '  views: []',
      '---',
      '',
      'Cases',
    ].join('\n');
    const rowText = [
      '---',
      'Evidence:',
      '  - "[[../attachments/exhibit.pdf|the exhibit]]"',
      '---',
      '',
      'Row one',
    ].join('\n');
    let n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Cases.md', data: enc(db) },
        { path: 'Cases/Row one.md', data: enc(rowText) },
        { path: 'attachments/exhibit.pdf', data: enc('pdf bytes') },
      ],
      null,
      () => `id${n++}`,
      1,
    );
    expect(plan.files).toHaveLength(1);
    const importedRow = plan.pages.find((p) => p.title === 'Row one')!;
    expect(importedRow.properties.evidence).toEqual([plan.files[0]!.meta.id]);
    expect(plan.problems).toEqual([]);
  });

  it('a kept version records which properties were files (session)', async () => {
    const { openRepository } = await import('../storage/repository');
    const { WorkspaceSession } = await import('../storage/session');
    const name = `morrow-wave29-${Math.random().toString(36).slice(2)}`;
    const opened = await WorkspaceSession.open(await openRepository(name));
    if (!opened.ok) throw new Error(opened.error);
    const session = opened.value;
    session.execute({
      type: 'page.create',
      id: 'db',
      parentId: null,
      now: 1,
      title: 'Cases',
      kind: 'database',
      database,
    });
    session.execute({
      type: 'page.create',
      id: 'r1',
      parentId: 'db',
      now: 2,
      title: 'Row',
      properties: { evidence: ['attachments/exhibit.pdf'] },
    });
    session.execute({
      type: 'page.setDoc',
      id: 'r1',
      doc: { type: 'doc', content: [para('words')] },
      now: 3,
    });
    await session.flush();
    const versions = await session.listSnapshots('r1');
    expect(versions).toHaveLength(1);
    expect(versions[0]!.fileProperties).toEqual(['evidence']);
    expect([...snapshotFileIds(versions, session.getState())]).toEqual(['attachments/exhibit.pdf']);
    await session.close();
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  });
});
