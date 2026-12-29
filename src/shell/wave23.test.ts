// wave23 (kimi26): filesystem path surface. Attachment references could
// address reserved folders (.morrow/.trash) and delete/export them;
// Foo.md+Foo.canvas coexistence lost a page name and its subpage folder
// on any save; NFD names never fit and rename-looped on APFS; reserved
// ignored other files and froze at load; safeFileName truncation left
// trailing dots and lone surrogates; sync case-only renames deleted
// before downloading; MCP trash rollback pruned before saveRegistry and
// swallowed reverse-move failures, MCP writes followed symlinks out of
// the vault, and non-UTF-8 pages were lossy-read then overwritten.
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadVault, resolveFile } from '../core/vault/load';
import type { VaultScan } from '../core/vault/load';
import { placePages } from '../core/vault/layout';
import { planMoves } from '../core/vault/plan';
import { safeFileName } from '../core/vault/paths';
import { safeFileName as exportSafeFileName, attachmentNames } from '../core/portability';
import { planPull } from '../core/sync';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';
import { McpVaultManager } from '../mcp/vault';

let counter = 0;
const newId = () => `id${++counter}`;

const scan = (partial: Partial<VaultScan>): VaultScan => ({
  files: [],
  folders: [],
  others: [],
  registry: null,
  recent: null,
  ...partial,
});
const file = (p: string, text = 'body\n') => ({ path: p, text, mtime: 1, birthtime: 1 });
const folder = (p: string, empty = false) => ({ path: p, mtime: 1, empty });

function layoutAfter(s: VaultScan) {
  const loaded = loadVault(s, newId);
  const state = { pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])), docs: loaded.docs };
  const next = placePages(state, loaded.layout, loaded.folderOnly, loaded.reserved);
  return { loaded, next, ops: planMoves(loaded.layout, next) };
}

describe('wave23 attachment references cannot address reserved folders', () => {
  it('getFile/deleteFiles refuse .morrow and .trash paths', async () => {
    const vault = new MemoryVault({
      'Note.md': 'hi\n',
      '.morrow/history/secret.json': '{"snapshots":[]}',
      '.trash/Old.md': 'old\n',
      'attachments/pic.png': 'PNG',
    });
    const repo = new VaultRepository(vault, newId);
    await repo.load();
    expect(await repo.getFile('.morrow/history/secret.json')).toBeNull();
    expect(await repo.getFile('.trash/Old.md')).toBeNull();
    expect(repo.fileUrl('.morrow/history/secret.json')).toBeNull();
    await repo.deleteFiles(['.morrow', '.trash', '.morrow/history/secret.json']);
    expect(vault.text('.morrow/history/secret.json')).toBe('{"snapshots":[]}');
    expect(vault.text('.trash/Old.md')).toBe('old\n');
    // guard: a real attachment still reads and deletes
    expect(await repo.getFile('attachments/pic.png')).not.toBeNull();
    await repo.deleteFiles(['attachments/pic.png']);
    expect(vault.text('attachments/pic.png')).toBeUndefined();
  });

  it('markdown references do not resolve into .trash', () => {
    const index = new Map([['.trash/secret.png', '.trash/secret.png']]);
    const names = new Map([['secret.png', ['.trash/secret.png']]]);
    expect(resolveFile('', '.trash/secret.png', index, names)).toBeNull();
    expect(resolveFile('Sub', '../.trash/secret.png', index, names)).toBeNull();
  });

  it('cover pointing into reserved folders is dropped at load', () => {
    const loaded = loadVault(
      scan({ files: [file('Note.md', '---\ncover: .morrow/history/x.json\n---\nbody\n')] }),
      newId,
    );
    expect(loaded.pages[0]!.cover).toBeNull();
  });
});

describe('wave23 coexisting Foo.md and Foo.canvas keep their names and folder', () => {
  it('save planning is a no-op for the coexisting pair and its child', () => {
    const { loaded, next, ops } = layoutAfter(
      scan({
        files: [file('Foo.md'), file('Foo.canvas', '{"nodes":[],"edges":[]}'), file('Foo/Child.md')],
        folders: [folder('Foo')],
        others: ['Foo/attachments/pic.png'],
      }),
    );
    expect([...next.values()].map((p) => p.file).sort()).toEqual(['Foo.canvas', 'Foo.md', 'Foo/Child.md']);
    expect(ops).toEqual([]);
    const child = loaded.pages.find((p) => p.title === 'Child')!;
    const md = loaded.pages.find((p) => loaded.layout.get(p.id)?.file === 'Foo.md')!;
    expect(child.parentId).toBe(md.id);
  });

  it('case and NFC/NFD spelling variants also coexist', () => {
    const nfd = 'Cafe\u0301';
    const { next, ops } = layoutAfter(
      scan({
        files: [file('foo.md'), file('Foo.canvas', '{"nodes":[],"edges":[]}'), file(`${nfd}.md`), file('Café.canvas', '{"nodes":[],"edges":[]}')],
      }),
    );
    expect(ops).toEqual([]);
    expect([...next.values()].map((p) => p.file).sort()).toEqual(
      ['Café.canvas', `${nfd}.md`, 'Foo.canvas', 'foo.md'].sort(),
    );
  });

  it('an NFD page name fits and is not rename-looped', () => {
    const nfd = 'Cafe\u0301';
    const { next, ops } = layoutAfter(scan({ files: [file(`${nfd}.md`), file(`${nfd}/Child.md`)], folders: [folder(nfd)] }));
    expect(ops).toEqual([]);
    expect([...next.values()].map((p) => p.file).sort()).toEqual([`${nfd}.md`, `${nfd}/Child.md`].sort());
  });
});

describe('wave23 reserved covers other files and spelling variants', () => {
  it('a page is not placed over an existing other file', () => {
    const { loaded, next } = layoutAfter(
      scan({ files: [file('Home.md')], others: ['Foo', 'Bar.md'] }),
    );
    // simulate creating pages Foo and Bar: placePages must avoid both
    const pages = { ...Object.fromEntries(loaded.pages.map((p) => [p.id, p])) };
    const mk = (id: string, title: string) => ({
      ...loaded.pages[0]!,
      id,
      title,
      parentId: null,
      trashedAt: null,
    });
    pages['new-foo'] = mk('new-foo', 'Foo');
    pages['new-bar'] = mk('new-bar', 'Bar');
    const placed = placePages({ pages, docs: {} }, loaded.layout, loaded.folderOnly, loaded.reserved);
    expect(placed.get('new-foo')!.folder).toBe('Foo 2');
    expect(placed.get('new-bar')!.folder).toBe('Bar 2');
    expect(next.size).toBe(1);
  });

  it('an NFD reserved folder blocks the NFC page name', () => {
    const nfd = 'Cafe\u0301';
    const loaded = loadVault(scan({ files: [file('Home.md')], folders: [folder(nfd)], others: [`${nfd}/x.png`] }), newId);
    const pages = { ...Object.fromEntries(loaded.pages.map((p) => [p.id, p])) };
    pages['new'] = { ...loaded.pages[0]!, id: 'new', title: 'Café', parentId: null, trashedAt: null };
    const placed = placePages({ pages, docs: {} }, loaded.layout, loaded.folderOnly, loaded.reserved);
    expect(placed.get('new')!.folder).toBe('Café 2');
  });
});

describe('wave23 safeFileName truncation and reserved names', () => {
  it('never leaves trailing dots/spaces or lone surrogates', () => {
    for (const name of [safeFileName(`${'a'.repeat(119)}.b`, 120), safeFileName(`${'a'.repeat(59)}.b`)]) {
      expect(name.endsWith('.')).toBe(false);
      expect(name.endsWith(' ')).toBe(false);
    }
    const emoji = safeFileName(`${'a'.repeat(119)}😀x`, 120);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it('export naming matches vault naming, including reserved stems', () => {
    for (const title of ['CON.md', 'CONIN$', 'com¹', 'a#b', `${'a'.repeat(59)}.b`, 'Cafe\u0301']) {
      expect(exportSafeFileName(title)).toBe(safeFileName(title));
      expect(safeFileName(title)).not.toMatch(/^(con|conin\$|com¹)(\.|$)/i);
    }
  });

  it('attachment export names drop a trailing-dot extension', () => {
    const names = attachmentNames(['attachments/x.png.'], {
      'attachments/x.png.': { id: 'attachments/x.png.', name: 'x.png.', type: 'image/png', size: 1, createdAt: 0 },
    });
    expect(names.get('attachments/x.png.')!.endsWith('.')).toBe(false);
  });
});

describe('wave23 sync case-only rename never deletes before downloading', () => {
  it('both directions fold to no delete/download pair', () => {
    for (const [localName, remoteName] of [['Foo.md', 'foo.md'], ['foo.md', 'Foo.md']] as const) {
      const plan = planPull({ [localName]: 'h1' }, { [remoteName]: 'h1' }, { [localName]: 'h1' }, 'dev', new Date());
      expect(plan.actions).toEqual([]);
    }
    // content changed under the new spelling: one download to the local name
    const plan = planPull({ 'Foo.md': 'h1' }, { 'foo.md': 'h2' }, { 'Foo.md': 'h1' }, 'dev', new Date());
    expect(plan.actions).toEqual([{ kind: 'download', path: 'Foo.md', hash: 'h2', from: 'foo.md' }]);
  });
});

describe('wave23 MCP path guards', () => {
  let dir: string;
  let outside: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave23-'));
    outside = await mkdtemp(path.join(tmpdir(), 'morrow-wave23-out-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await rm(outside, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };
  const exists = (base: string, rel: string) =>
    stat(path.join(base, rel)).then(
      () => true,
      () => false,
    );

  it('trash rollback restores the file when saveRegistry fails', async () => {
    await put('A.md', 'a\n');
    await put('A/B.md', 'b\n');
    const manager = await McpVaultManager.open(dir);
    // make saveRegistry fail: workspace.json becomes a directory
    await rm(path.join(dir, '.morrow/workspace.json'), { force: true });
    await mkdir(path.join(dir, '.morrow/workspace.json'), { recursive: true });
    await expect(manager.trashPage('B')).rejects.toThrow();
    expect(await exists(dir, 'A/B.md')).toBe(true);
    expect(await exists(dir, '.trash/B.md')).toBe(false);
  });

  it('create under a symlinked parent folder does not write outside', async () => {
    await put('Parent.md', 'p\n');
    await writeFile(path.join(outside, 'Kid.md'), 'sentinel\n');
    await symlink(outside, path.join(dir, 'Parent'));
    const manager = await McpVaultManager.open(dir);
    await expect(manager.createPage({ title: 'Kid', parent: 'Parent', content: 'new\n' })).rejects.toThrow();
    expect(await readFile(path.join(outside, 'Kid.md'), 'utf8')).toBe('sentinel\n');
  });

  it('a non-UTF-8 page is unreadable and cannot be overwritten', async () => {
    await writeFile(path.join(dir, 'Old.md'), Buffer.from([0x47, 0x42, 0x4b, 0xff, 0xfe, 0x0a]));
    const manager = await McpVaultManager.open(dir);
    await expect(manager.editPage({ page: 'Old', content: 'new\n' })).rejects.toThrow(/locked|read/i);
    expect([...(await readFile(path.join(dir, 'Old.md')))]).toEqual([0x47, 0x42, 0x4b, 0xff, 0xfe, 0x0a]);
  });

  it('canvas writable error does not promise text pages', async () => {
    await put('Board.canvas', '{"nodes":[],"edges":[]}');
    const manager = await McpVaultManager.open(dir);
    await expect(manager.editPage({ page: 'Board', content: 'x\n' })).rejects.toThrow(/canvas/i);
    await expect(manager.editPage({ page: 'Board', content: 'x\n' })).rejects.not.toThrow(/only its text pages/);
  });
});

describe('wave23 second wave: rename, round trip, temp names', () => {
  it('renaming the canvas alone does not move the shared folder', () => {
    const { loaded } = layoutAfter(
      scan({
        files: [file('Foo.md'), file('Foo.canvas', '{"nodes":[],"edges":[]}'), file('Foo/Child.md')],
        folders: [folder('Foo')],
      }),
    );
    const next = new Map(loaded.layout);
    const canvas = loaded.pages.find((p) => loaded.layout.get(p.id)?.file === 'Foo.canvas')!;
    next.set(canvas.id, { folder: 'Bar', file: 'Bar.canvas' });
    expect(planMoves(loaded.layout, next)).toEqual([{ op: 'rename', from: 'Foo.canvas', to: 'Bar.canvas' }]);
  });

  it('planMoves temp names stay within the component cap for long titles', () => {
    const long = '法'.repeat(80);
    const previous = new Map([
      ['a'.repeat(36), { folder: long, file: `${long}.md` }],
      ['b'.repeat(36), { folder: `${long}二`, file: `${long}二.md` }],
    ]);
    const next = new Map([
      ['a'.repeat(36), { folder: `${long}二`, file: `${long}二.md` }],
      ['b'.repeat(36), { folder: long, file: `${long}.md` }],
    ]);
    for (const op of planMoves(previous, next)) {
      if (op.op !== 'rename') continue;
      for (const part of op.to.split('/'))
        expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(255);
    }
  });

  it('attachment names with %, # and ? round-trip through markdown', async () => {
    const { docToMarkdown } = await import('../core/markdown/serialize');
    const { markdownToDoc } = await import('../core/markdown/parse');
    const others = ['attachments/a%20b.png', 'attachments/a b.png', 'attachments/a#b.png'];
    const index = new Map(others.map((p) => [p.toLowerCase(), p]));
    const names = new Map(others.map((p) => [p.split('/')[1]!.toLowerCase(), [p]]));
    for (const fileId of others) {
      const doc = {
        type: 'doc',
        content: [{ type: 'image', attrs: { fileId, alt: 'x' } }],
      };
      const markdown = docToMarkdown(doc as never, { filePath: (id) => id });
      const back = markdownToDoc(markdown, {
        resolveFile: (href) => resolveFile('', href, index, names),
      });
      const image = JSON.stringify(back);
      expect(image).toContain(fileId);
    }
  });
});

describe('wave23 second wave: MCP reserved folders and truncation', () => {
  let dir: string;
  let outside: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave23b-'));
    outside = await mkdtemp(path.join(tmpdir(), 'morrow-wave23b-out-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await rm(outside, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };

  it('trash through a symlinked .trash does not write outside', async () => {
    await put('Note.md', 'n\n');
    await writeFile(path.join(outside, 'Note.md'), 'sentinel\n');
    await symlink(outside, path.join(dir, '.trash'));
    const manager = await McpVaultManager.open(dir);
    await expect(manager.trashPage('Note')).rejects.toThrow();
    expect(await readFile(path.join(outside, 'Note.md'), 'utf8')).toBe('sentinel\n');
    expect(await readFile(path.join(dir, 'Note.md'), 'utf8')).toBe('n\n');
  });

  it('a truncated scan keeps registry entries for unseen pages', async () => {
    const deep = Array.from({ length: 70 }, (_, i) => `d${i}`).join('/');
    await put(`${deep}/Deep.md`, 'deep\n');
    await put('Home.md', 'home\n');
    await put(
      '.morrow/workspace.json',
      JSON.stringify({
        version: 1,
        pages: { [`${deep}/Deep.md`]: { id: 'deeppage', created: 1, order: 0, favorite: true } },
      }),
    );
    const manager = await McpVaultManager.open(dir);
    await manager.createPage({ title: 'Fresh', content: 'x\n' });
    const registry = JSON.parse(await readFile(path.join(dir, '.morrow/workspace.json'), 'utf8'));
    expect(registry.pages[`${deep}/Deep.md`]).toMatchObject({ id: 'deeppage', favorite: true });
  });
});
