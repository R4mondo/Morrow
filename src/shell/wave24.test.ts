// wave24 (kimi26): watcher/read_text non-UTF-8 marking, stranded
// .morrow-move-* crash recovery, site assetPath convergence onto
// safeFileName/pathKey. Attacks first: an external edit that breaks
// UTF-8 was lossy-read by the watcher and the next save overwrote the
// original bytes; a crash mid-swap left a page in a hidden temp folder
// no scan would ever show again; published-site asset names used a
// third cleaning rule that mangled unicode, overflowed the 255-byte
// component cap and registered reserved-folder references.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { WorkspaceState } from '../core/model';
import { buildSite } from '../core/site';
import { loadVault } from '../core/vault/load';
import type { VaultScan } from '../core/vault/load';
import { placePages } from '../core/vault/layout';
import { planMoves } from '../core/vault/plan';
import { MemoryVault } from '../storage/memoryVault';
import type { VaultBridge } from '../storage/vaultBridge';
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

async function openedRepo(vault: MemoryVault) {
  const repo = new VaultRepository(vault, newId);
  const loaded = await repo.load();
  if (!loaded.ok) throw new Error(loaded.error);
  const state: WorkspaceState = {
    pages: Object.fromEntries(loaded.value.pages.map((p) => [p.id, p])),
    docs: loaded.value.docs,
  };
  return { repo, loaded: loaded.value, state };
}

describe('wave24 watcher reports non-UTF-8 instead of lossy-reading it', () => {
  it('an external edit breaking UTF-8 makes the page unreadable, no doc parsed from lossy text', async () => {
    const { repo, loaded, state } = await openedRepo(new MemoryVault({ 'Note.md': 'hello\n' }));
    const id = loaded.pages[0]!.id;
    const result = repo.readChanges(
      [{ path: 'Note.md', text: 'bad � bytes\n', mtime: 2, birthtime: 1, invalidUtf8: true }],
      state,
    );
    expect(result).not.toBeNull();
    expect(result!.patch.unreadable).toContain(id);
    expect(result!.patch.docs[id]).toBeUndefined();
    expect(result!.patch.readable).not.toContain(id);
  });

  it('invalid bytes whose lossy rendering equals the current text still lock the page', async () => {
    // the file legitimately contains U+FFFD; an external tool replaces
    // it with invalid bytes that lossy-render to the same string. The
    // equality shortcut must not keep the page writable over them.
    const { repo, loaded, state } = await openedRepo(new MemoryVault({ 'Note.md': 'a�b\n' }));
    const id = loaded.pages[0]!.id;
    const result = repo.readChanges(
      [{ path: 'Note.md', text: 'a�b\n', mtime: 2, birthtime: 1, invalidUtf8: true }],
      state,
    );
    expect(result).not.toBeNull();
    expect(result!.patch.unreadable).toContain(id);
  });

  it('a newly arriving non-UTF-8 page is shown unreadable, not parsed', async () => {
    const { repo, state } = await openedRepo(new MemoryVault({ 'Note.md': 'hello\n' }));
    const result = repo.readChanges(
      [{ path: 'Broken.md', text: '��\n', mtime: 2, birthtime: 2, invalidUtf8: true }],
      state,
    );
    expect(result).not.toBeNull();
    const page = result!.patch.pages.find((p) => p.title === 'Broken');
    expect(page).toBeDefined();
    expect(result!.patch.unreadable).toContain(page!.id);
    expect(result!.patch.docs[page!.id]).toBeUndefined();
  });

  it('a locked non-UTF-8 page is not reread (and unlocked) when an attachment it names arrives', async () => {
    const bridge: VaultBridge = {
      root: '/vault',
      scan: async () =>
        scan({
          files: [
            {
              path: 'Note.md',
              text: 'look ![](attachments/pic.png) ��\n',
              invalidUtf8: true,
              mtime: 1,
              birthtime: 1,
            },
          ],
        }),
      apply: async () => [],
      readText: async () => null,
      readBytes: async () => null,
      createFile: async () => {},
      exists: async () => false,
      listFiles: async () => [],
      onChange: () => () => {},
      fileUrl: () => null,
    };
    const repo = new VaultRepository(bridge, newId);
    const loaded = await repo.load();
    if (!loaded.ok) throw new Error(loaded.error);
    expect(loaded.value.unreadable).toHaveLength(1);
    const state: WorkspaceState = {
      pages: Object.fromEntries(loaded.value.pages.map((p) => [p.id, p])),
      docs: loaded.value.docs,
    };
    const result = repo.readChanges(
      [{ path: 'attachments/pic.png', text: '', mtime: 2, birthtime: 2, other: true }],
      state,
    );
    expect(result).toBeNull();
  });

  it('guard: live .morrow-move churn from an own save is not read as an external page', async () => {
    const { repo, state } = await openedRepo(new MemoryVault({ 'Note.md': 'hello\n' }));
    const result = repo.readChanges(
      [{ path: '.morrow-move-1-abcd1234.md', text: 'hello\n', mtime: 2, birthtime: 2 }],
      state,
    );
    expect(result).toBeNull();
  });
});

describe('wave24 stranded .morrow-move-* pages are recovered at load', () => {
  it('a crash mid-swap leaves the page, its children and its registry id visible', () => {
    const loaded = loadVault(
      scan({
        files: [
          file('.morrow-move-1-abcd1234.md', '---\ntitle: Recovered\n---\nbody\n'),
          file('.morrow-move-1-abcd1234/Child.md', 'kid\n'),
        ],
        folders: [folder('.morrow-move-1-abcd1234'), folder('.morrow-move-1-abcd1234/attachments')],
        others: ['.morrow-move-1-abcd1234/attachments/pic.png'],
        registry: { pages: { 'Recovered.md': { id: 'abcd1234efgh', favorite: true } } },
      }),
      newId,
    );
    const recovered = loaded.pages.find((p) => p.title === 'Recovered');
    expect(recovered).toBeDefined();
    expect(recovered!.id).toBe('abcd1234efgh');
    expect(recovered!.favorite).toBe(true);
    const child = loaded.pages.find((p) => p.title === 'Child');
    expect(child?.parentId).toBe('abcd1234efgh');
    expect(loaded.problems.some((p) => p.includes('.morrow-move-1-abcd1234'))).toBe(true);
    // the next save renames it back to its title, folder and file
    const state = { pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])), docs: loaded.docs };
    const next = placePages(state, loaded.layout, loaded.folderOnly, loaded.reserved);
    expect(next.get('abcd1234efgh')).toEqual({ folder: 'Recovered', file: 'Recovered.md' });
    const ops = planMoves(loaded.layout, next);
    expect(ops).toContainEqual({ op: 'rename', from: '.morrow-move-1-abcd1234', to: 'Recovered', optional: true });
    expect(ops).toContainEqual({ op: 'rename', from: '.morrow-move-1-abcd1234.md', to: 'Recovered.md' });
  });

  it('a stranded folder holding only attachments still becomes a visible page', () => {
    const loaded = loadVault(
      scan({
        folders: [folder('.morrow-move-2-zzzz9999'), folder('.morrow-move-2-zzzz9999/attachments')],
        others: ['.morrow-move-2-zzzz9999/attachments/pic.png'],
      }),
      newId,
    );
    expect(loaded.pages).toHaveLength(1);
    expect(loaded.layout.get(loaded.pages[0]!.id)?.folder).toBe('.morrow-move-2-zzzz9999');
    expect(loaded.problems.some((p) => p.includes('.morrow-move-2-zzzz9999'))).toBe(true);
  });

  it('an ambiguous id prefix does not steal a registry id', () => {
    const loaded = loadVault(
      scan({
        files: [file('.morrow-move-1-abcd1234.md', 'body\n')],
        registry: {
          pages: {
            'One.md': { id: 'abcd1234aaaa' },
            'Two.md': { id: 'abcd1234bbbb' },
          },
        },
      }),
      newId,
    );
    expect(loaded.pages).toHaveLength(1);
    expect(['abcd1234aaaa', 'abcd1234bbbb']).not.toContain(loaded.pages[0]!.id);
  });

  it('planMoves never steps a page aside onto a stranded temp name', () => {
    const previous = new Map([
      ['aaaaaaaa1111', { folder: 'Foo', file: 'Foo.md' }],
      ['bbbbbbbb2222', { folder: 'Bar', file: 'Bar.md' }],
      ['stranded0001', { folder: '.morrow-move-1-bbbbbbbb', file: '.morrow-move-1-bbbbbbbb.md' }],
    ]);
    const next = new Map([
      ['aaaaaaaa1111', { folder: 'Bar', file: 'Bar.md' }],
      ['bbbbbbbb2222', { folder: 'Foo', file: 'Foo.md' }],
      ['stranded0001', { folder: '.morrow-move-1-bbbbbbbb', file: '.morrow-move-1-bbbbbbbb.md' }],
    ]);
    const ops = planMoves(previous, next);
    for (const op of ops) {
      if (op.op === 'rename') {
        expect(op.to).not.toBe('.morrow-move-1-bbbbbbbb');
        expect(op.to).not.toBe('.morrow-move-1-bbbbbbbb.md');
      }
    }
  });

  describe('on a real disk through the MCP scanner', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave24-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('the MCP scan descends into stranded temp folders instead of hiding them', async () => {
      await mkdir(path.join(dir, '.morrow-move-1-abcd1234/attachments'), { recursive: true });
      await writeFile(path.join(dir, '.morrow-move-1-abcd1234.md'), '---\ntitle: Recovered\n---\nbody\n');
      await writeFile(path.join(dir, '.morrow-move-1-abcd1234/Child.md'), 'kid\n');
      await writeFile(path.join(dir, '.morrow-move-1-abcd1234/attachments/pic.png'), 'PNG');
      const manager = await McpVaultManager.open(dir);
      const titles = Object.values(manager.getState().pages).map((p) => p.title);
      expect(titles).toContain('Recovered');
      expect(titles).toContain('Child');
    });
  });
});

describe('wave24 site assetPath uses the one safeFileName/pathKey rule', () => {
  const siteWith = (fileIds: string[]) => {
    const page = newPageMeta({ id: 'home', parentId: null, title: 'Home', order: 0 });
    const state: WorkspaceState = {
      pages: { home: page },
      docs: {
        home: {
          type: 'doc',
          content: fileIds.map((fileId) => ({ type: 'image', attrs: { fileId, alt: 'x' } })),
        },
      },
    };
    return buildSite(state, { rootId: null, title: 'Site' });
  };

  it('keeps unicode, caps the component, and hrefs decode to the copied path', () => {
    const site = siteWith(['attachments/照片 100%.png', `attachments/${'a'.repeat(300)}.png`]);
    const paths = [...site.assets.values()];
    expect(paths).toHaveLength(2);
    expect(paths[0]).toContain('照片');
    for (const p of paths) {
      const component = p.split('/').pop()!;
      expect(new TextEncoder().encode(component).length).toBeLessThanOrEqual(255);
      expect(component.endsWith('.png')).toBe(true);
      expect(component).not.toMatch(/[. ]$/);
    }
    const html = site.files.find((f) => f.path.endsWith('.html'))!.content;
    const hrefs = [...html.matchAll(/<img[^>]*src="([^"]*)"/g)].map((m) => m[1]!);
    expect(hrefs.map((h) => decodeURIComponent(h))).toEqual(paths);
    // no raw space or bare % in an href: both would point elsewhere
    for (const href of hrefs) expect(href).not.toMatch(/[\s]|%(?![0-9A-Fa-f]{2})/);
  });

  it('dot-only and empty basenames become a real file name, never .. or a trailing dot', () => {
    const site = siteWith(['attachments/..', 'attachments/...', 'attachments/']);
    for (const p of site.assets.values()) {
      const component = p.split('/').pop()!;
      expect(component).not.toBe('..');
      expect(component).not.toMatch(/[. ]$/);
      expect(component.length).toBeGreaterThan(2);
    }
  });

  it('a reserved-folder reference is never registered as a site asset', () => {
    const site = siteWith(['.morrow/history/secret.json', '.trash/Old.png', 'attachments/ok.png']);
    expect([...site.assets.keys()]).toEqual(['attachments/ok.png']);
    const html = site.files.map((f) => f.content).join('\n');
    expect(html).not.toContain('secret.json');
    expect(html).not.toContain('.morrow');
    expect(html).not.toContain('.trash');
  });
});

describe('wave24 re-attack from other angles', () => {
  it('a stranded page inside .trash stays trashed and keeps its parent', () => {
    const loaded = loadVault(
      scan({
        files: [file('Parent.md', 'p\n'), file('.trash/.morrow-move-1-abcd1234.md', '---\ntitle: Gone\n---\nx\n')],
        folders: [folder('.trash')],
        registry: {
          pages: {
            'Parent.md': { id: 'parent000001' },
            '.trash/Gone.md': { id: 'abcd1234efgh', trashed: 5, parent: 'parent000001' },
          },
        },
      }),
      newId,
    );
    const gone = loaded.pages.find((p) => p.title === 'Gone');
    expect(gone?.id).toBe('abcd1234efgh');
    expect(gone?.trashedAt).not.toBeNull();
    expect(gone?.parentId).toBe('parent000001');
    const state = { pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])), docs: loaded.docs };
    const next = placePages(state, loaded.layout, loaded.folderOnly, loaded.reserved);
    expect(next.get('abcd1234efgh')?.folder).toBe('.trash/Gone');
  });

  it('a stranded canvas and a nested stranded page recover under their parents', () => {
    const loaded = loadVault(
      scan({
        files: [
          file('Parent.md', 'p\n'),
          file('Parent/.morrow-move-1-abcd1234.canvas', '{"nodes":[],"edges":[]}'),
          file('Parent/.morrow-move-2-zzzz9999.md', '---\ntitle: Nested\n---\nx\n'),
        ],
        folders: [folder('Parent'), folder('Parent/.morrow-move-1-abcd1234')],
      }),
      newId,
    );
    const parent = loaded.pages.find((p) => p.title === 'Parent')!;
    const board = loaded.pages.find((p) => p.kind === 'canvas');
    expect(board?.parentId).toBe(parent.id);
    const nested = loaded.pages.find((p) => p.title === 'Nested');
    expect(nested?.parentId).toBe(parent.id);
    const state = { pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])), docs: loaded.docs };
    const next = placePages(state, loaded.layout, loaded.folderOnly, loaded.reserved);
    expect(next.get(nested!.id)).toEqual({ folder: 'Parent/Nested', file: 'Parent/Nested.md' });
    expect(next.get(board!.id)?.file?.endsWith('.canvas')).toBe(true);
  });

  it('lookalike hidden folders are not exempted', () => {
    const loaded = loadVault(
      scan({
        files: [
          file('.morrow-move-x-abcd1234/Child.md', 'x\n'),
          file('.morrow-move-1-abcdefghij.md', 'x\n'),
          file('.hidden/Child.md', 'x\n'),
        ],
        folders: [folder('.morrow-move-x-abcd1234'), folder('.hidden')],
      }),
      newId,
    );
    expect(loaded.pages).toHaveLength(0);
  });

  it('the in-memory vault scan shows stranded pages like the real scanners', async () => {
    const { loaded } = await openedRepo(
      new MemoryVault({
        '.morrow-move-1-abcd1234.md': '---\ntitle: Recovered\n---\nbody\n',
        '.morrow-move-1-abcd1234/Child.md': 'kid\n',
      }),
    );
    expect(loaded.pages.map((p) => p.title)).toContain('Recovered');
    expect(loaded.pages.map((p) => p.title)).toContain('Child');
    expect(loaded.problems.some((p) => p.includes('.morrow-move-1-abcd1234'))).toBe(true);
  });

  it('a page broken then fixed externally goes unreadable, then readable again', async () => {
    const { repo, loaded, state } = await openedRepo(new MemoryVault({ 'Note.md': 'hello\n' }));
    const id = loaded.pages[0]!.id;
    const broken = repo.readChanges(
      [{ path: 'Note.md', text: 'bad �\n', mtime: 2, birthtime: 1, invalidUtf8: true }],
      state,
    )!;
    expect(broken.patch.unreadable).toContain(id);
    broken.commit(new Set([id]));
    const fixed = repo.readChanges(
      [{ path: 'Note.md', text: 'fixed again\n', mtime: 3, birthtime: 1 }],
      state,
    )!;
    expect(fixed.patch.readable).toContain(id);
    expect(fixed.patch.unreadable).not.toContain(id);
    expect(JSON.stringify(fixed.patch.docs[id])).toContain('fixed again');
  });

  it('a rename whose new bytes are invalid keeps the page id and locks it', async () => {
    const { repo, loaded, state } = await openedRepo(new MemoryVault({ 'Note.md': 'a�b\n' }));
    const id = loaded.pages[0]!.id;
    const result = repo.readChanges(
      [
        { path: 'Note.md', text: null, mtime: 2, birthtime: 0 },
        { path: 'Moved.md', text: 'a�b\n', mtime: 2, birthtime: 1, invalidUtf8: true },
      ],
      state,
    )!;
    expect(result.patch.removed).not.toContain(id);
    expect(result.patch.unreadable).toContain(id);
    expect(result.patch.pages.find((p) => p.id === id)).toBeDefined();
  });

  it('site assets: quotes, hashes and ampersands cannot break out of the href', () => {
    const page = newPageMeta({ id: 'home', parentId: null, title: 'Home', order: 0 });
    const fileIds = ['attachments/a"b<c>#d?e&f.png', '.morrow./history/secret.json', 'attachments\\evil.png'];
    const site = buildSite(
      {
        pages: { home: page },
        docs: {
          home: {
            type: 'doc',
            content: fileIds.map((fileId) => ({ type: 'image', attrs: { fileId, alt: 'x' } })),
          },
        },
      },
      { rootId: null, title: 'Site' },
    );
    expect([...site.assets.keys()]).toEqual(['attachments/a"b<c>#d?e&f.png']);
    const html = site.files.map((f) => f.content).join('\n');
    expect(html).not.toContain('secret.json');
    expect(html).not.toContain('evil.png');
    const src = /<img[^>]*src="([^"]*)"/.exec(html)![1]!;
    expect(decodeURIComponent(src)).toBe([...site.assets.values()][0]);
  });

  it('a canvas file card pointing into reserved folders leaks nothing into the site', async () => {
    const { canvasDoc, readCanvas } = await import('../core/canvas');
    const doc = canvasDoc(
      readCanvas(
        {
          nodes: [
            { id: 'n1', type: 'file', file: '.morrow/history/secret.json', x: 0, y: 0, width: 100, height: 50 },
            { id: 'n2', type: 'file', file: 'attachments/ok.png', x: 0, y: 60, width: 100, height: 50 },
          ],
          edges: [],
        },
        () => null,
      )!,
    );
    const page = newPageMeta({ id: 'board', parentId: null, title: 'Board', kind: 'canvas', order: 0 });
    const site = buildSite({ pages: { board: page }, docs: { board: doc } }, { rootId: null, title: 'Site' });
    const html = site.files.map((f) => f.content).join('\n');
    expect(html).not.toContain('secret.json');
    expect(html).not.toContain('.morrow');
    expect([...site.assets.keys()]).toEqual(['attachments/ok.png']);
  });
});
