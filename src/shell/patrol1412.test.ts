// Patrol 1412 (kimi26): history carrier boundary fail-opens —
// tags slice(0,512) cut the l3 stamp at position 513, history load
// errors swallowed into an empty set (MCP readdir, repository
// allSnapshots/historyOf), aiMode synthetic flip never persisted so
// stored Demo revived on remount. Plus graph concealed mid-ancestor
// group, duplicate revision id remaining, flush error typing.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildGraph } from '../core/graph';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { DisclosureRecordError, recordedRead } from '../mcp/handler';
import { McpVaultManager } from '../mcp/vault';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';
import { applyRevisionDecision } from './typingRevision';

const here = path.dirname(fileURLToPath(import.meta.url));
const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const fillerTags = Array.from({ length: 512 }, (_, i) => `filler${i}`);
const snapshotJson = (tags: string[]) =>
  JSON.stringify({
    snapshots: [
      {
        id: 'snap1',
        title: 'Gone',
        doc: doc('deleted secret wording here'),
        createdAt: 1,
        extra: { classification: 'L1' },
        tags,
      },
    ],
  });

describe('1412 B1 tags stamp survives the 512 bound', () => {
  it('repository read-back keeps the l3 stamp past position 512', async () => {
    const vault = new MemoryVault();
    (vault as unknown as { put(p: string, t: string): void }).put('.morrow/history/gone.json', snapshotJson([...fillerTags, 'l3']));
    const repo = new VaultRepository(vault, () => 'id1');
    const all = await repo.allSnapshots();
    expect(all).toHaveLength(1);
    expect(all[0]!.tags).toContain('l3');
  });
});

describe('1412 B2 history load failure fails closed', () => {
  it('repository: corrupt history rejects, missing history is empty', async () => {
    const corrupt = new MemoryVault();
    (corrupt as unknown as { put(p: string, t: string): void }).put('.morrow/history/gone.json', '{not json');
    await expect(new VaultRepository(corrupt, () => 'id1').allSnapshots()).rejects.toThrow();
    const empty = new MemoryVault();
    await expect(new VaultRepository(empty, () => 'id1').allSnapshots()).resolves.toEqual([]);
  });

  describe('MCP', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'whoop1412-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('history path is a file (ENOTDIR): carrier fails closed at L3', async () => {
      await writeFile(path.join(dir, 'Open.md'), '---\nclassification: L1\n---\nopen body\n');
      await mkdir(path.join(dir, '.morrow'), { recursive: true });
      await writeFile(path.join(dir, '.morrow', 'history'), 'not a directory');
      const vault = await McpVaultManager.open(dir);
      expect(vault.carrierLevel('open body')).toBe('L3');
    });

    it('no history yet: carrier stays at page level', async () => {
      await writeFile(path.join(dir, 'Open.md'), '---\nclassification: L1\n---\nopen body\n');
      const vault = await McpVaultManager.open(dir);
      expect(vault.carrierLevel('open body')).toBe('L1');
    });

    it('B1 MCP: l3 stamp past 512 still withholds the quoting L1 page', async () => {
      await writeFile(
        path.join(dir, 'Open.md'),
        '---\nclassification: L1\n---\nquote: deleted secret wording here\n',
      );
      await mkdir(path.join(dir, '.morrow', 'history'), { recursive: true });
      await writeFile(
        path.join(dir, '.morrow', 'history', 'gone.json'),
        snapshotJson([...fillerTags, 'l3']),
      );
      const vault = await McpVaultManager.open(dir);
      expect(() => vault.readPage('Open')).toThrow(/withheld|classified/i);
    });
  });
});

describe('1412 B3 aiMode flip persists', () => {
  it('Shell synthetic flip writes local to storage (and unpins demo clock)', () => {
    const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
    const effect = shell.slice(shell.indexOf('wasSynthetic'), shell.indexOf('wasSynthetic') + 900);
    expect(effect).toContain("setItem(aiModeKey(scope), 'local')");
    expect(effect).toContain('demoClockKey(scope)');
  });
});

describe('1412 P1 graph concealed mid-ancestor', () => {
  it('leaf under a concealed mid groups under itself, not the visible root', () => {
    const root = newPageMeta({ id: 'root', parentId: null, title: 'Root' });
    const mid = newPageMeta({ id: 'mid', parentId: 'root', title: 'Mid', encrypted: true });
    const leaf = newPageMeta({ id: 'leaf', parentId: 'mid', title: 'Leaf' });
    const pages: Record<string, PageMeta> = { root, mid, leaf };
    const state: WorkspaceState = {
      pages,
      docs: { root: doc('r'), mid: doc('m'), leaf: doc('l') },
    };
    const graph = buildGraph(state, { tags: false, hierarchy: true, orphans: true, focus: null, depth: 1 });
    expect(graph.nodes.find((n) => n.id === 'leaf')!.group).toBe('leaf');
  });
});

describe('1412 P1 duplicate revision id remaining', () => {
  it('deciding one of two same-id revisions keeps the other pending', () => {
    const marked =
      'Alpha {--[id=r1]old1--}{++[id=r1]new1++} beta {--[id=r1]old1b--}{++[id=r1]new1b++} gamma {--[id=r2]old2--}{++[id=r2]new2++}.';
    const next =
      'Alpha new1 beta {--[id=r1]old1b--}{++[id=r1]new1b++} gamma {--[id=r2]old2--}{++[id=r2]new2++}.';
    const outcome = applyRevisionDecision(
      {
        marked,
        pending: { revisionIds: ['r1', 'r2'], baseHash: '', from: '', to: '' },
      } as never,
      next,
      { revisionIds: ['r1'] } as never,
    );
    expect(outcome.action).toBe('persist');
    if (outcome.action === 'persist') {
      expect(outcome.state.pending!.revisionIds).toEqual(['r1', 'r2']);
    }
  });
});

describe('1412 P1 flush failure typing', () => {
  it('recordedRead flush failure surfaces as DisclosureRecordError', async () => {
    const vault = {
      prepare: () => Promise.resolve(),
      record: () => Promise.resolve(),
      flushRegistry: () => Promise.reject(new Error('registry write failed')),
    };
    await expect(
      recordedRead(vault as never, 'read_page', () => ({
        value: 1,
        level: 'L1' as const,
        full: 'x',
        withheld: 'y',
      })),
    ).rejects.toBeInstanceOf(DisclosureRecordError);
  });
});
