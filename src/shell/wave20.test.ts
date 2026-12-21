// Wave 20 (kimi26): unbounded write side vs MAX_PAGE_BYTES.
// Recon: loadVault and the external-change reader refuse page files
// past MAX_PAGE_BYTES (4_000_000 chars) as unreadable/read-only, and
// the session guard then blocks edit/trash/delete/restore on them.
// But nothing on the write side checked the rendered size: a huge
// doc, frontmatter value, tag list, canvas, encrypted page (base64
// expansion), import, assistant edit or MCP create/edit/append could
// write a file Morrow itself would refuse to reopen — a frozen page
// with no in-app way to shrink or remove it. Command-layer caps are
// not the fix (wave19: they freeze values a file legitimately has);
// the persistence boundary is, where the exact rendered text is
// known and a refusal keeps the old file, surfaces as a save error,
// and succeeds once the page is shortened. Each test was red before
// its fix (guards marked).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { MAX_PAGE_BYTES } from '../core/vault/load';
import { McpVaultManager } from '../mcp/vault';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';

let counter = 0;
const newId = () => `w20-${++counter}`;

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function open(vault: MemoryVault): Promise<WorkspaceSession> {
  const session = await WorkspaceSession.open(new VaultRepository(vault, newId), { delayMs: 0 });
  if (!session.ok) throw new Error(session.error);
  return session.value;
}

const huge = 'x'.repeat(MAX_PAGE_BYTES + 1);

describe('vault writes past MAX_PAGE_BYTES are refused, old file kept', () => {
  it('a doc grown past the limit does not reach disk, and shortening recovers', async () => {
    const vault = new MemoryVault({ 'Note.md': 'small\n' });
    const session = await open(vault);
    const id = Object.values(session.getState().pages)[0]!.id;

    expect(session.execute({ type: 'page.setDoc', id, doc: doc(huge), now: 2 }).ok).toBe(true);
    expect(await session.flush()).toBe(false);
    expect(session.saveStatus.state).toBe('error');
    expect(session.saveStatus.error).toMatch(/too large|limit/i);
    expect(vault.text('Note.md')).toBe('small\n');

    // the page is still editable in memory: shrink and the save lands
    expect(session.execute({ type: 'page.setDoc', id, doc: doc('shrunk'), now: 3 }).ok).toBe(true);
    expect(await session.flush()).toBe(true);
    expect(vault.text('Note.md')).toContain('shrunk');

    const reopened = await open(vault);
    expect(reopened.unreadable.has(id)).toBe(false);
    await session.close();
    await reopened.close();
  }, 30_000);

  it('guard: a page just under the limit still saves and reopens editable', async () => {
    const vault = new MemoryVault({ 'Note.md': 'small\n' });
    const session = await open(vault);
    const id = Object.values(session.getState().pages)[0]!.id;
    const nearLimit = 'y'.repeat(MAX_PAGE_BYTES - 10_000);
    expect(session.execute({ type: 'page.setDoc', id, doc: doc(nearLimit), now: 2 }).ok).toBe(true);
    expect(await session.flush()).toBe(true);
    expect(vault.text('Note.md')!.length).toBeLessThanOrEqual(MAX_PAGE_BYTES);

    const reopened = await open(vault);
    expect(reopened.unreadable.has(id)).toBe(false);
    expect(reopened.getState().docs[id]).toBeDefined();
    await session.close();
    await reopened.close();
  }, 30_000);

  it('creating a page already past the limit writes no file', async () => {
    const vault = new MemoryVault({ 'Note.md': 'small\n' });
    const session = await open(vault);
    const created = session.execute({
      type: 'page.create',
      id: 'big1',
      parentId: null,
      title: 'Big',
      now: 2,
      doc: doc(huge),
    });
    expect(created.ok).toBe(true);
    expect(await session.flush()).toBe(false);
    expect(vault.paths()).not.toContain('Big.md');
    await session.close();
  }, 30_000);

  it('frontmatter alone past the limit (extra value) is refused too', async () => {
    const vault = new MemoryVault({ 'Note.md': 'small\n' });
    const session = await open(vault);
    const id = Object.values(session.getState().pages)[0]!.id;
    const result = session.execute({
      type: 'page.setFields',
      id,
      extra: { note: huge },
      now: 2,
    });
    expect(result.ok).toBe(true);
    expect(await session.flush()).toBe(false);
    expect(vault.text('Note.md')).toBe('small\n');
    await session.close();
  }, 30_000);

  it('an encrypted page whose ciphertext would pass the limit is refused', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'dear diary\n' });
    const session = await open(vault);
    const id = Object.values(session.getState().pages)[0]!.id;
    expect((await session.protectPage(id, 'hunter2 but longer')).ok).toBe(true);
    const ciphertext = vault.text('Diary.md')!;

    // plain text under the limit, base64 ciphertext over it: reopening
    // would hit the size check before the encrypted check and strand it
    const plain = 'z'.repeat(3_500_000);
    expect(session.execute({ type: 'page.setDoc', id, doc: doc(plain), now: 3 }).ok).toBe(true);
    expect(await session.flush()).toBe(false);
    expect(vault.text('Diary.md')).toBe(ciphertext);

    const reopened = await open(vault);
    expect(reopened.getState().pages[id]!.encrypted).toBe(true);
    expect((await reopened.unlockPage(id, 'hunter2 but longer')).ok).toBe(true);
    await session.close();
    await reopened.close();
  }, 30_000);
});

describe('sweep: other rendered shapes hit the same guard', () => {
  it('a canvas whose JSON passes the limit is refused, old file kept', async () => {
    const board = JSON.stringify({
      nodes: [{ id: 'a', type: 'text', text: 'hello', x: 0, y: 0, width: 200, height: 80 }],
      edges: [],
    });
    const vault = new MemoryVault({ 'Board.canvas': board });
    const session = await open(vault);
    const id = Object.values(session.getState().pages)[0]!.id;
    const grown: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'canvas',
          attrs: {
            nodes: [{ id: 'a', type: 'text', text: huge, x: 0, y: 0, width: 200, height: 80 }],
            edges: [],
          },
        },
      ],
    };
    expect(session.execute({ type: 'page.setDoc', id, doc: grown, now: 2 }).ok).toBe(true);
    expect(await session.flush()).toBe(false);
    expect(vault.text('Board.canvas')).toBe(board);
    await session.close();
  }, 30_000);

  it('one oversized page holds the whole batch; shrinking lets both land', async () => {
    const vault = new MemoryVault({ 'A.md': 'a\n', 'B.md': 'b\n' });
    const session = await open(vault);
    const byTitle = (title: string) =>
      Object.values(session.getState().pages).find((page) => page.title === title)!.id;
    session.execute({ type: 'page.setDoc', id: byTitle('A'), doc: doc(huge), now: 2 });
    session.execute({ type: 'page.setDoc', id: byTitle('B'), doc: doc('b edited'), now: 2 });
    expect(await session.flush()).toBe(false);
    // nothing in the batch was written, so disk and memory diverge
    // only where the save error says they do
    expect(vault.text('A.md')).toBe('a\n');
    expect(vault.text('B.md')).toBe('b\n');

    session.execute({ type: 'page.setDoc', id: byTitle('A'), doc: doc('a shrunk'), now: 3 });
    expect(await session.flush()).toBe(true);
    expect(vault.text('A.md')).toContain('a shrunk');
    expect(vault.text('B.md')).toContain('b edited');
    await session.close();
  }, 30_000);
});

describe('MCP writes past MAX_PAGE_BYTES are refused without state drift', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'morrow-wave20-'));
    await writeFile(path.join(tempDir, 'Welcome.md'), '---\nclassification: L1\n---\n# Welcome\n\nsmall\n', 'utf8');
  }, 30_000);

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }, 30_000);

  it('create_page with oversized content rejects and leaves no page or file', async () => {
    const manager = await McpVaultManager.open(tempDir);
    await expect(manager.createPage({ title: 'Big', content: huge })).rejects.toThrow(
      /too large|limit/i,
    );
    expect(manager.resolvePage('Big')).toBeNull();
    await expect(readFile(path.join(tempDir, 'Big.md'), 'utf8')).rejects.toThrow();
  }, 30_000);

  it('create_page whose tags alone push frontmatter past the limit rejects cleanly', async () => {
    const manager = await McpVaultManager.open(tempDir);
    const tags = Array.from({ length: 50_000 }, (_, i) => `tag${i}-${'x'.repeat(90)}`);
    await expect(manager.createPage({ title: 'Tagged', content: 'small', tags })).rejects.toThrow(
      /too large|limit/i,
    );
    expect(manager.resolvePage('Tagged')).toBeNull();
    await expect(readFile(path.join(tempDir, 'Tagged.md'), 'utf8')).rejects.toThrow();
  }, 30_000);

  it('edit_page past the limit keeps the old file and the old in-memory page', async () => {
    const manager = await McpVaultManager.open(tempDir);
    await expect(manager.editPage({ page: 'Welcome', content: huge })).rejects.toThrow(
      /too large|limit/i,
    );
    expect(await readFile(path.join(tempDir, 'Welcome.md'), 'utf8')).toContain('small');
    expect(manager.readPage('Welcome').markdown).toContain('small');
  }, 30_000);

  it('append_to_page that crosses the limit rejects and keeps the old file', async () => {
    const manager = await McpVaultManager.open(tempDir);
    await manager.createPage({ title: 'Nearly', content: 'y'.repeat(MAX_PAGE_BYTES - 10_000), tags: ['l1'] });
    await expect(
      manager.appendToPage({ page: 'Nearly', content: 'x'.repeat(20_000) }),
    ).rejects.toThrow(/too large|limit/i);
    const onDisk = await readFile(path.join(tempDir, 'Nearly.md'), 'utf8');
    expect(onDisk.length).toBeLessThanOrEqual(MAX_PAGE_BYTES);
    expect(onDisk).not.toContain('x'.repeat(100));
  }, 30_000);

  it('guard: MCP create just under the limit succeeds and reloads readable', async () => {
    const manager = await McpVaultManager.open(tempDir);
    const created = await manager.createPage({
      title: 'Nearly',
      content: 'y'.repeat(MAX_PAGE_BYTES - 10_000),
      tags: ['l1'],
    });
    expect(created.path).toBe('Nearly.md');
    const reopened = await McpVaultManager.open(tempDir);
    expect(reopened.readPage('Nearly').markdown.length).toBeGreaterThan(MAX_PAGE_BYTES - 20_000);
  }, 30_000);
});
