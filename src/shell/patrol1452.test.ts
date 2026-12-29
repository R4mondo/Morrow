// Patrol 1452 (kimi26): B2 desktop bridge layer — historyOf treated
// a present-but-empty history file as missing, MemoryVault listed a
// history path that is a plain file as empty; plus P1/P2: MCP
// history subdir symlink, uppercase .JSON history ignored, duplicate
// revision id new-insertion substitution, snapshot tags write side
// unbounded.
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { McpVaultManager } from '../mcp/vault';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';
import { parseRevisions } from './trackchanges';
import { applyRevisionDecision } from './typingRevision';

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const snapshotJson = (tags: string[]) =>
  JSON.stringify({
    snapshots: [
      {
        id: 'snap1',
        title: 'Gone',
        doc: doc('deleted secret wording from the old version here'),
        createdAt: 1,
        extra: { classification: 'L1' },
        tags,
      },
    ],
  });
const put = (vault: MemoryVault, p: string, text: string) =>
  (vault as unknown as { put(p: string, t: string): void }).put(p, text);

describe('1452 B2 history empty / history path is a file', () => {
  it('present-but-empty history file throws and is not cached as empty', async () => {
    const vault = new MemoryVault();
    put(vault, '.morrow/history/gone.json', '');
    const repo = new VaultRepository(vault, () => 'id1');
    await expect(repo.allSnapshots()).rejects.toThrow();
    // repaired on disk: the failure must not have cached []
    put(vault, '.morrow/history/gone.json', snapshotJson(['l3']));
    const all = await repo.allSnapshots();
    expect(all).toHaveLength(1);
    expect(all[0]!.tags).toContain('l3');
  });

  it('missing history file is still an empty history', async () => {
    const repo = new VaultRepository(new MemoryVault(), () => 'id1');
    await expect(repo.allSnapshots()).resolves.toEqual([]);
  });

  it('MemoryVault listFiles on a plain file throws; missing dir is empty', async () => {
    const vault = new MemoryVault();
    put(vault, '.morrow/history', 'not a directory');
    await expect(vault.listFiles('.morrow/history')).rejects.toThrow();
    await expect(new VaultRepository(vault, () => 'id1').allSnapshots()).rejects.toThrow();
    await expect(new MemoryVault().listFiles('.morrow/history')).resolves.toEqual([]);
  });

  it('uppercase .JSON history file is read, not ignored', async () => {
    const vault = new MemoryVault();
    put(vault, '.morrow/history/gone.JSON', snapshotJson(['l3']));
    const all = await new VaultRepository(vault, () => 'id1').allSnapshots();
    expect(all).toHaveLength(1);
    expect(all[0]!.tags).toContain('l3');
  });
});

describe('1452 P1/P2 MCP history symlink and uppercase extension', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'whoop1452-'));
    await writeFile(
      path.join(dir, 'Open.md'),
      '---\nclassification: L1\n---\nquote: deleted secret wording from the old version here\n',
    );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('history subdir symlink to an empty dir fails closed', async () => {
    const empty = path.join(dir, 'empty-elsewhere');
    await mkdir(empty, { recursive: true });
    await mkdir(path.join(dir, '.morrow'), { recursive: true });
    await symlink(empty, path.join(dir, '.morrow', 'history'));
    const vault = await McpVaultManager.open(dir);
    expect(vault.carrierLevel('deleted secret wording from the old version here')).toBe('L3');
    expect(() => vault.readPage('Open')).toThrow(/withheld|classified/i);
  });

  it('uppercase .JSON history is scanned by the carrier', async () => {
    await mkdir(path.join(dir, '.morrow', 'history'), { recursive: true });
    await writeFile(path.join(dir, '.morrow', 'history', 'gone.JSON'), snapshotJson(['l3']));
    const vault = await McpVaultManager.open(dir);
    expect(vault.carrierLevel('deleted secret wording from the old version here')).toBe('L3');
    expect(() => vault.readPage('Open')).toThrow(/withheld|classified/i);
  });
});

describe('1452 P1 duplicate revision id: new same-id insertion', () => {
  const marked =
    'Alpha {--[id=r1]old1--}{++[id=r1]new1++} beta {--[id=r1]old1b--}{++[id=r1]new1b++} gamma {--[id=r2]old2--}{++[id=r2]new2++}.';
  const state = {
    marked,
    pending: { revisionIds: ['r1', 'r2'], baseHash: '', from: '', to: '' },
  } as never;

  it('a new r1 inserted before the true remaining does not eat its slot', () => {
    const next =
      'Alpha new1 {--[id=r1]NEWold--}{++[id=r1]NEW++} beta {--[id=r1]old1b--}{++[id=r1]new1b++} gamma {--[id=r2]old2--}{++[id=r2]new2++}.';
    const outcome = applyRevisionDecision(state, next, { revisionIds: ['r1'] } as never);
    // never an incoherent persist: either the decision is refused
    // (state untouched) or the persisted record describes exactly
    // the revisions in the persisted marked text, true remaining
    // included with its own wording
    if (outcome.action === 'persist') {
      expect(outcome.state.pending!.revisionIds).toEqual(
        parseRevisions(outcome.state.marked!).map((rev) => rev.id),
      );
      expect(outcome.state.pending!.from).toContain('old1b');
      expect(outcome.state.pending!.to).toContain('new1b');
    } else {
      expect(outcome.action).toBe('ignore');
    }
  });

  it('ordinary partial decision still persists coherently', () => {
    const next =
      'Alpha new1 beta {--[id=r1]old1b--}{++[id=r1]new1b++} gamma {--[id=r2]old2--}{++[id=r2]new2++}.';
    const outcome = applyRevisionDecision(state, next, { revisionIds: ['r1'] } as never);
    expect(outcome.action).toBe('persist');
    if (outcome.action === 'persist') {
      expect(outcome.state.pending!.revisionIds).toEqual(['r1', 'r2']);
      expect(outcome.state.pending!.from).toBe('old1bold2');
      expect(outcome.state.pending!.to).toBe('new1bnew2');
    }
  });
});

describe('1452 P2 snapshot tags write side bounded', () => {
  it('writeHistory caps tags but keeps the l3 stamp', async () => {
    const vault = new MemoryVault();
    const repo = new VaultRepository(vault, () => 'id1');
    const filler = Array.from({ length: 600 }, (_, i) => `filler${i}`);
    const snapshot = {
      id: 'snap1',
      pageId: 'gone',
      title: 'Gone',
      doc: doc('deleted secret wording from the old version here'),
      createdAt: 1,
      tags: [...filler, 'l3', 'x'.repeat(500)],
    };
    const op = (
      repo as unknown as { writeHistory(p: string, kept: unknown[]): unknown }
    ).writeHistory('gone', [snapshot]);
    await vault.apply([op as never]);
    const written = JSON.parse(vault.text('.morrow/history/gone.json')!) as {
      snapshots: { tags: string[] }[];
    };
    const tags = written.snapshots[0]!.tags;
    expect(tags.length).toBeLessThanOrEqual(512);
    expect(tags).toContain('l3');
    expect(tags.every((tag) => tag.length <= 128)).toBe(true);
  });
});
