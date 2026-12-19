// wave46 (kimi26): the unreadable-page notice promises "Saving a
// backup will not include it", but createBackup excluded only
// encrypted pages. A page corrupted in-session (stale doc retained)
// rode into the plaintext backup with its title, tags, extra,
// properties, cover/attachment bytes and snapshot files, while the
// same page unreadable at load shipped an empty shell — the exact
// path fork wave45 closed for exports, left open on backup.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import { backupFileIds, createBackup } from '../core/portability';

const read = (path: string) => readFileSync(path, 'utf8');
const doc = (text: string, fileId?: string): DocNode => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
    ...(fileId ? [{ type: 'image', attrs: { fileId, alt: '' } }] : []),
  ],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave46 backup excludes an unreadable page, as its notice promises', () => {
  const acme = page('acme', {
    title: 'SecretAcme',
    tags: ['secret-tag'],
    cover: 'attachments/acme-cover.png',
    extra: { note: 'secret-extra' },
  });
  const child = page('child', { parentId: 'acme' });
  const open = page('open', { cover: 'attachments/shared.png' });
  const state: WorkspaceState = {
    pages: Object.fromEntries([acme, child, open].map((p) => [p.id, p])),
    docs: {
      acme: doc('secret-acme', 'attachments/acme-only.png'),
      child: doc('child words'),
      open: doc('open words', 'attachments/shared.png'),
    },
  };
  const unreadable = new Set(['acme']);
  const snapshot = (pageId: string, fileId: string): Snapshot => ({
    id: `snap-${pageId}`,
    pageId,
    title: pageId,
    doc: doc('old words', fileId),
    createdAt: 1,
  });

  it('createBackup carries neither the page nor its retained doc', () => {
    const backup = createBackup(state, new Date(0), [], unreadable);
    expect(backup.pages.map((p) => p.id).sort()).toEqual(['child', 'open']);
    expect(Object.keys(backup.docs).sort()).toEqual(['child', 'open']);
    const json = JSON.stringify(backup);
    expect(json).not.toContain('SecretAcme');
    expect(json).not.toContain('secret-acme');
    expect(json).not.toContain('secret-tag');
    expect(json).not.toContain('secret-extra');
    // guard: readable pages, including the unreadable page's child, stay
    expect(json).toContain('child words');
    expect(json).toContain('open words');
  });

  it('backupFileIds drops its cover/doc/snapshot files, keeps shared ones', () => {
    const ids = backupFileIds(
      state,
      [snapshot('acme', 'attachments/acme-old.png'), snapshot('open', 'attachments/open-old.png')],
      unreadable,
    );
    expect([...ids].sort()).toEqual(['attachments/open-old.png', 'attachments/shared.png']);
  });

  it('operations passes the session unreadable set into both backup paths (wiring)', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(
      /backupFileIds\(getState\(\), await getSession\(\)\.allSnapshots\(\), getSession\(\)\.unreadable\)/,
    );
    expect(operations).toMatch(
      /createBackup\(getState\(\), new Date\(\), await backupFiles\(includeAttachments\), getSession\(\)\.unreadable\)/,
    );
  });
});
