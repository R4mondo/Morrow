// Patrol 1552 (kimi26): B2 residual — allSnapshots' exists check
// swallowed the bridge's new error back into an empty history set
// (.morrow as a plain file: listFiles throws, exists says false,
// carrier scans nothing). Plus P2: switchVault select-reject left
// the IO seal stuck, copyVaultFrom select+reload bypassed the
// seal, syncIgnored was not gated.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';
import { gatedVaultApi, sealVaultIo, unsealVaultIo, vaultIoSealed } from '../app/platform/vaultGate';
import type { DesktopVaultApi } from '../app/platform/desktop';

vi.mock('../app/platform/desktop', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    desktop: {
      vault: {
        select: async () => {
          throw new Error('ipc down');
        },
      },
    },
  };
});
vi.mock('../app/assistant/chat', () => ({ stopTurnAndWait: async () => {} }));
vi.mock('../app/editor/commits', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  commitEditors: async () => {},
}));
vi.mock('../app/workspace', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSession: () => ({ flush: async () => {} }),
}));

const put = (vault: MemoryVault, p: string, text: string) =>
  (vault as unknown as { put(p: string, t: string): void }).put(p, text);

describe('1552 B2 residual allSnapshots rethrows bridge errors', () => {
  it('.morrow as a plain file: allSnapshots rejects, not []', async () => {
    const vault = new MemoryVault();
    put(vault, '.morrow', 'not a directory');
    await expect(new VaultRepository(vault, () => 'id1').allSnapshots()).rejects.toThrow();
  });

  it('history dir as a plain file rejects; genuinely missing is []', async () => {
    const vault = new MemoryVault();
    put(vault, '.morrow/history', 'not a directory');
    await expect(new VaultRepository(vault, () => 'id1').allSnapshots()).rejects.toThrow();
    await expect(
      new VaultRepository(new MemoryVault(), () => 'id1').allSnapshots(),
    ).resolves.toEqual([]);
  });
});

describe('1552 P2 seal旁路', () => {
  it('switchVault select reject unseals', async () => {
    const { switchVault } = await import('../app/vaults');
    await expect(switchVault('/vaultB')).rejects.toThrow('ipc down');
    expect(vaultIoSealed()).toBe(false);
  });

  it('syncIgnored is gated while sealed', async () => {
    const api = {
      syncIgnored: async () => ['x.md'],
    } as unknown as DesktopVaultApi;
    const gated = gatedVaultApi(api);
    sealVaultIo();
    try {
      await expect(gated.syncIgnored!('/other', ['x.md'])).rejects.toThrow(/switch/i);
    } finally {
      unsealVaultIo();
    }
    await expect(gated.syncIgnored!('/other', ['x.md'])).resolves.toEqual(['x.md']);
  });

  it('copyVaultFrom seals before select and unseals on failure', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = await readFile(path.join(here, '../app/sync.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function copyVaultFrom'));
    const seal = body.indexOf('sealVaultIo()');
    const select = body.indexOf('vault.select(dir)');
    expect(seal).toBeGreaterThan(-1);
    expect(select).toBeGreaterThan(seal);
    expect(body).toContain('unsealVaultIo()');
    expect(body).toContain('stopTurnAndWait');
  });
});
