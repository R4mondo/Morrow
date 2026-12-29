// Wave 21 (kimi26): MCP tool surface vs the unreadable/encrypted guard.
// Recon: the session guard (storage/session.ts) and the assistant tools
// (app/assistant/tools.ts guarded()/writable()) refuse to read, edit,
// append to, trash, or create inside a page whose content could not be
// read — locked encrypted, corrupt, oversized, broken canvas — and the
// assistant refuses markdown edits of canvas/database pages. The MCP
// manager discarded loadVault's unreadable list and had no guard at all:
// edit/append overwrote locked ciphertext and corrupt files with fresh
// markdown (irreversible), trash moved them, read_page reported them as
// empty pages, and editing a canvas wrote markdown into its .canvas
// file. Trash also moved only the target file, leaving subpage files
// behind to resurrect as ghost folders on reload, and a failed trash
// rename left in-memory state claiming a trash the disk never did.
// Each test was red before its fix (guards marked).
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PAGE_BYTES } from '../core/vault/load';
import { dateKey } from '../core/daily';
import { McpVaultManager } from './vault';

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

const CORRUPT = '---\n- not\n- a\n- map\n---\nOriginal body that must survive.\n';

describe('wave21 MCP unreadable/encrypted guard parity', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave21-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };
  const get = (rel: string) => readFile(path.join(dir, rel), 'utf8');
  const exists = (rel: string) =>
    stat(path.join(dir, rel)).then(
      () => true,
      () => false,
    );

  it('edit_page cannot overwrite a locked encrypted page', async () => {
    await put('Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.editPage({ page: 'Secret', content: 'pwned' })).rejects.toThrow(
      /locked|protected|could not be read/i,
    );
    expect(await get('Secret.md')).toBe(ENCRYPTED);
  });

  it('append_to_page cannot overwrite a locked encrypted page', async () => {
    await put('Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.appendToPage({ page: 'Secret', content: 'pwned' })).rejects.toThrow(
      /locked|protected|could not be read/i,
    );
    expect(await get('Secret.md')).toBe(ENCRYPTED);
  });

  it('trash_page cannot move a locked encrypted page', async () => {
    await put('Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.trashPage('Secret')).rejects.toThrow(/locked|protected|could not be read/i);
    expect(await get('Secret.md')).toBe(ENCRYPTED);
    // S1: locked pages are not listed at all any more
    expect(manager.listPages().map((p) => p.title)).not.toContain('Secret');
  });

  it('read_page refuses a locked page instead of reporting it empty', async () => {
    await put('Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    expect(() => manager.readPage('Secret')).toThrow(/locked|protected|could not be read/i);
  });

  it('create_page cannot create inside a locked encrypted parent', async () => {
    await put('Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await expect(
      manager.createPage({ title: 'Child', content: 'x', parent: 'Secret' }),
    ).rejects.toThrow(/locked|protected|could not be read/i);
    expect(await exists('Secret/Child.md')).toBe(false);
    expect(await get('Secret.md')).toBe(ENCRYPTED);
  });

  it('edit/append/trash/read refuse a corrupt unreadable page, file untouched', async () => {
    await put('Broken.md', CORRUPT);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.editPage({ page: 'Broken', content: 'pwned' })).rejects.toThrow(
      /locked|protected|could not be read/i,
    );
    await expect(manager.appendToPage({ page: 'Broken', content: 'pwned' })).rejects.toThrow(
      /locked|protected|could not be read/i,
    );
    await expect(manager.trashPage('Broken')).rejects.toThrow(/locked|protected|could not be read/i);
    expect(() => manager.readPage('Broken')).toThrow(/locked|protected|could not be read/i);
    expect(await get('Broken.md')).toBe(CORRUPT);
  });

  it(
    'edit refuses an oversized unreadable page instead of replacing it',
    async () => {
      const huge = `start\n${'x'.repeat(MAX_PAGE_BYTES)}\n`;
      await put('Huge.md', huge);
      const manager = await McpVaultManager.open(dir);
      await expect(manager.editPage({ page: 'Huge', content: 'small' })).rejects.toThrow(
        /locked|protected|could not be read/i,
      );
      expect(await get('Huge.md')).toBe(huge);
    },
    30_000,
  );

  it('edit/append refuse a broken canvas and a readable canvas, file untouched', async () => {
    const broken = '{not json';
    const canvas = JSON.stringify({ nodes: [], edges: [] });
    await put('Broken.canvas', broken);
    await put('Board.canvas', canvas);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.editPage({ page: 'Broken', content: 'pwned' })).rejects.toThrow(
      /locked|protected|could not be read|canvas/i,
    );
    await expect(manager.editPage({ page: 'Board', content: 'pwned' })).rejects.toThrow(/canvas/i);
    await expect(manager.appendToPage({ page: 'Board', content: 'pwned' })).rejects.toThrow(
      /canvas/i,
    );
    expect(await get('Broken.canvas')).toBe(broken);
    expect(await get('Board.canvas')).toBe(canvas);
  });

  it("today's note refuses when today's daily note is locked", async () => {
    await put('Journal.md', '---\nkind: journal\n---\n');
    await put(`Journal/${dateKey(new Date())}.md`, ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await expect(manager.todaysNote()).rejects.toThrow(/locked|protected|could not be read/i);
    expect(await get(`Journal/${dateKey(new Date())}.md`)).toBe(ENCRYPTED);
  });

  it('trash moves subpage files with the page, no ghost folder on reload', async () => {
    await put('Parent.md', '---\nclassification: L1\n---\n# Parent\n');
    await put('Parent/Child.md', '# Child\n');
    await put('Parent/Child/Grand.md', '# Grand\n');
    const manager = await McpVaultManager.open(dir);
    await manager.trashPage('Parent');
    expect(await exists('Parent.md')).toBe(false);
    expect(await exists('Parent/Child.md')).toBe(false);
    expect(await get('.trash/Parent.md')).toContain('# Parent');
    expect(await get('.trash/Parent/Child.md')).toContain('# Child');
    expect(await get('.trash/Parent/Child/Grand.md')).toContain('# Grand');

    const reopened = await McpVaultManager.open(dir);
    expect(reopened.listPages().map((p) => p.title)).not.toContain('Parent');
    expect(reopened.listPages().map((p) => p.title)).not.toContain('Child');
  });

  it('a failed trash rename rolls back in-memory state', async () => {
    await put('Note.md', '---\nclassification: L1\n---\n# Note\n');
    await put('.trash', 'a file where the trash folder should be');
    const manager = await McpVaultManager.open(dir);
    const before = manager.listPages().find((p) => p.title === 'Note')!;
    await expect(manager.trashPage('Note')).rejects.toThrow();
    const after = manager.getState().pages[before.id]!;
    expect(after.trashedAt).toBeNull();
    expect(await get('Note.md')).toContain('# Note');
    expect(manager.listPages().map((p) => p.title)).toContain('Note');
  });

  // second wave, different angle: kind and trash-state parity
  it('edit/append refuse a database page, file untouched', async () => {
    const db = '---\nkind: database\nclassification: L1\ndatabase:\n  properties: []\n---\nRows live here.\n';
    await put('Cases.md', db);
    const manager = await McpVaultManager.open(dir);
    expect(manager.listPages().find((p) => p.title === 'Cases')?.kind).toBe('database');
    await expect(manager.editPage({ page: 'Cases', content: 'pwned' })).rejects.toThrow(/database/i);
    await expect(manager.appendToPage({ page: 'Cases', content: 'pwned' })).rejects.toThrow(
      /database/i,
    );
    expect(await get('Cases.md')).toBe(db);
  });

  it('a trashed page cannot be read, edited, re-trashed or created inside by id', async () => {
    await put('Note.md', '---\nclassification: L1\n---\n# Note\n\nBody.\n');
    const manager = await McpVaultManager.open(dir);
    const id = manager.listPages().find((p) => p.title === 'Note')!.id;
    await manager.trashPage(id);
    expect(() => manager.readPage(id)).toThrow(/not found/i);
    await expect(manager.editPage({ page: id, content: 'pwned' })).rejects.toThrow(/not found/i);
    await expect(manager.appendToPage({ page: id, content: 'pwned' })).rejects.toThrow(/not found/i);
    await expect(manager.trashPage(id)).rejects.toThrow(/not found/i);
    await expect(manager.createPage({ title: 'Kid', parent: id })).rejects.toThrow(/not found/i);
    expect(await get('.trash/Note.md')).toContain('Body.');
    expect(await exists('.trash/Note/Kid.md')).toBe(false);
  });

  it('guard: trashing a parent carries a locked child intact, as in the app', async () => {
    await put('Parent.md', '---\nclassification: L1\n---\n# Parent\n');
    await put('Parent/Secret.md', ENCRYPTED);
    const manager = await McpVaultManager.open(dir);
    await manager.trashPage('Parent');
    expect(await get('.trash/Parent/Secret.md')).toBe(ENCRYPTED);
    const reopened = await McpVaultManager.open(dir);
    expect(reopened.listPages().map((p) => p.title)).not.toContain('Parent');
    await expect(reopened.trashPage('Secret')).rejects.toThrow(/not found|locked/i);
  });

  it('guard: ordinary pages still read, edit, append, create inside and trash', async () => {
    await put('Note.md', '---\nclassification: L1\n---\n# Note\n\nBody.\n');
    const manager = await McpVaultManager.open(dir);
    expect(manager.readPage('Note').markdown).toContain('Body.');
    const child = await manager.createPage({ title: 'Kid', content: 'kid body', parent: 'Note', tags: ['l1'] });
    expect(await get(child.path)).toContain('kid body');
    await manager.appendToPage({ page: 'Note', content: 'More.' });
    expect(manager.readPage('Note').markdown).toContain('More.');
    await manager.editPage({ page: 'Note', content: '# Note\n\nReplaced.\n' });
    expect(manager.readPage('Note').markdown).toContain('Replaced.');
    const trashed = await manager.trashPage('Kid');
    expect(trashed.trashedAt).not.toBeNull();
  });
});
