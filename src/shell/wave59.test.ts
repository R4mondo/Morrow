// wave59 (kimi26): MCP long-lived stale state — external disk changes
// after open. The manager reloads only in open(); every tool call
// re-checks the enable switch but never the vault. Attack first,
// strong policy — nothing the app or another writer changed on disk
// is destroyed by a stale in-memory vault: adjudicated by the wave49
// definite criterion below.
//
// Definite, fixed: mutations now reload from disk first. Encoded
// policies the stale state leaked: (1) wave21's guard — a page
// encrypted in the app after MCP opened was still plain in MCP
// memory, so edit/append overwrote the ciphertext, trash moved it,
// create landed inside it; (2) the desktop write path carries an
// expect/conflict check and keeps the disk version in page history
// (vaultRepository runOps) — MCP append instead rebuilt the page
// from its stale copy and silently dropped the external edit;
// (3) create placement only reserved files seen at open, so an
// externally created same-title file was overwritten; (4) an
// externally deleted page was resurrected by edit; (5) saveRegistry
// rebuilt workspace.json from stale layout, dropping registry
// entries (id/favorite/order) for pages created externally;
// (6) todaysNote duplicated/overwrote a daily note created after
// open. Reloading before each mutation closes the class at the
// same口径 as open; MCP's own writes are already on disk, so ids
// stay stable through the registry.
//
// S1 (2026-12-21) closed the read side too: every MCP handler
// calls prepare() (switch + reload) before answering, so pure
// reads no longer serve the state as of open. The manager's sync
// reads remain a snapshot between reloads, by design.
// A full-replace edit_page after an external edit still replaces
// (caller-supplied whole body, as in the UI) but MCP keeps no page
// history of the overwritten disk version, unlike the desktop.
// Concurrent MCP mutations racing each other remain unserialised,
// as before.
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { McpVaultManager } from '../mcp/vault';

const ENCRYPTED = [
  '---',
  'morrow-encrypted: aes-256-gcm',
  'kdf: pbkdf2-sha256',
  'iterations: 600000',
  'salt: AAECAwQFBgcICQoLDA0ODw==',
  'iv: AAECAwQFBgcICQoL',
  '---',
  'This page is encrypted with a password in Morrow.',
  '',
  'Y2lwaGVydGV4dA==',
  '',
].join('\n');

const withDir = async (run: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave59-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
const put = async (dir: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text, 'utf8');
};
const get = (dir: string, rel: string) => readFile(path.join(dir, rel), 'utf8');
const exists = (dir: string, rel: string) =>
  stat(path.join(dir, rel)).then(
    () => true,
    () => false,
  );

describe('wave59 MCP stale state attacks', () => {
  it('a page encrypted after open is guarded, not overwritten', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Secret.md', 'plain body\n');
      const manager = await McpVaultManager.open(dir);
      // the app encrypts it while MCP keeps running
      await put(dir, 'Secret.md', ENCRYPTED);
      await expect(manager.editPage({ page: 'Secret', content: 'pwned' })).rejects.toThrow(
        /locked|protected|could not be read/i,
      );
      await expect(manager.appendToPage({ page: 'Secret', content: 'pwned' })).rejects.toThrow(
        /locked|protected|could not be read/i,
      );
      await expect(manager.trashPage('Secret')).rejects.toThrow(/locked|protected|could not be read/i);
      await expect(manager.createPage({ title: 'Child', parent: 'Secret' })).rejects.toThrow(
        /locked|protected|could not be read/i,
      );
      expect(await get(dir, 'Secret.md')).toBe(ENCRYPTED);
    });
  });

  it('append keeps an external edit instead of rebuilding from stale state', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Note.md', '---\nclassification: L1\n---\noriginal\n');
      const manager = await McpVaultManager.open(dir);
      await put(dir, 'Note.md', '---\nclassification: L1\n---\noriginal\nexternal line\n');
      await manager.appendToPage({ page: 'Note', content: 'appended' });
      const text = await get(dir, 'Note.md');
      expect(text).toContain('external line');
      expect(text).toContain('appended');
    });
  });

  it('create does not overwrite a same-title file created after open', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Seed.md', 'seed\n');
      const manager = await McpVaultManager.open(dir);
      await put(dir, 'Clash.md', 'external clash body\n');
      const created = await manager.createPage({ title: 'Clash', content: 'mcp body' });
      expect(created.path).not.toBe('Clash.md');
      expect(await get(dir, 'Clash.md')).toContain('external clash body');
      expect(await get(dir, created.path)).toContain('mcp body');
    });
  });

  it('edit does not resurrect a page deleted after open', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Gone.md', 'body\n');
      const manager = await McpVaultManager.open(dir);
      await rm(path.join(dir, 'Gone.md'));
      await expect(manager.editPage({ page: 'Gone', content: 'back' })).rejects.toThrow(/not found/i);
      expect(await exists(dir, 'Gone.md')).toBe(false);
    });
  });

  it('a mutation does not clobber registry entries created after open', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Seed.md', 'seed\n');
      const manager = await McpVaultManager.open(dir);
      // another writer adds a page plus its registry entry
      await put(dir, 'External.md', 'external\n');
      await put(
        dir,
        '.morrow/workspace.json',
        `${JSON.stringify(
          {
            version: 1,
            pages: {
              'Seed.md': { id: 'seed1', created: 1, order: 0 },
              'External.md': { id: 'ext1', created: 2, order: 1, favorite: true },
            },
          },
          null,
          2,
        )}\n`,
      );
      await manager.createPage({ title: 'Fresh', content: 'fresh' });
      const registry = JSON.parse(await get(dir, '.morrow/workspace.json')) as {
        pages: Record<string, { id: string; favorite?: boolean }>;
      };
      expect(registry.pages['External.md']).toMatchObject({ id: 'ext1', favorite: true });
    });
  });

  it('todaysNote does not duplicate a daily note created after open', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Seed.md', 'seed\n');
      const manager = await McpVaultManager.open(dir);
      const other = await McpVaultManager.open(dir);
      const made = await other.todaysNote();
      // S1: the MCP-created daily is unmarked (= L3); a second
      // todaysNote finds it after reload and withholds it instead of
      // creating a duplicate or serving it stale
      await expect(manager.todaysNote()).rejects.toThrow(/withheld|classified/i);
      const journalChildren = Object.values(manager.getState().pages).filter(
        (page) => page.dailyDate !== null,
      );
      expect(journalChildren.map((page) => page.id)).toEqual([made.page.id]);
    });
  });

  it('corrupted or trashed after open is likewise refused, not rewritten', async () => {
    await withDir(async (dir) => {
      await put(dir, 'Note.md', 'body\n');
      await put(dir, 'Moved.md', 'moved body\n');
      const manager = await McpVaultManager.open(dir);
      await put(dir, 'Note.md', '---\n- not\n- a\n- map\n---\nOriginal body that must survive.\n');
      await put(dir, '.trash/Moved.md', 'moved body\n');
      await rm(path.join(dir, 'Moved.md'));
      await expect(manager.editPage({ page: 'Note', content: 'pwned' })).rejects.toThrow(
        /locked|protected|could not be read/i,
      );
      expect(await get(dir, 'Note.md')).toContain('must survive');
      await expect(manager.editPage({ page: 'Moved', content: 'back' })).rejects.toThrow(/not found/i);
      expect(await exists(dir, 'Moved.md')).toBe(false);
      expect(await get(dir, '.trash/Moved.md')).toContain('moved body');
    });
  });

  it('S1: prepare() reloads the read surface; sync reads alone stay as of last reload', async () => {
    // patrol 1152 B2: no NODE_ENV=test bypass; opt in explicitly
    const saved = process.env.MORROW_MCP_ENABLED;
    process.env.MORROW_MCP_ENABLED = 'true';
    try {
      await withDir(async (dir) => {
        await put(dir, 'Note.md', '---\nclassification: L1\n---\noriginal\n');
        const manager = await McpVaultManager.open(dir);
        await put(dir, 'Note.md', '---\nclassification: L1\n---\nchanged outside\n');
        await put(dir, 'New.md', '---\nclassification: L1\n---\nbrand new\n');
        // the manager's sync reads are a snapshot; every MCP handler
        // calls prepare() first (s1Gate.test.ts covers the handlers)
        expect(manager.readPage('Note').markdown).toContain('original');
        await manager.prepare();
        expect(manager.readPage('Note').markdown).toContain('changed outside');
        expect(manager.listPages().map((page) => page.title)).toContain('New');
      });
    } finally {
      if (saved === undefined) delete process.env.MORROW_MCP_ENABLED;
      else process.env.MORROW_MCP_ENABLED = saved;
    }
  });
});
