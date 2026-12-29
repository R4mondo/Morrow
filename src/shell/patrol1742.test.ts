// @vitest-environment happy-dom
// Patrol 1732 follow-up (kimi26): useStoredFileName's positive cache
// was keyed by path only and never invalidated — a name resolved
// while unlocked stayed on screen after lockPage (chip/canvas stay
// mounted), and the same path in another vault showed the old name.
// Plus the three P2s: whole-file decrypt just to read a name, a
// manual retryWithheld sync swallowed by a running auto-sync, and
// the unbounded storedNames map.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useStoredFileName } from '../app/platform/attachments';
import { setSession } from '../app/workspace';
import {
  decryptFileBytes,
  decryptFileHeader,
  deriveKey,
  encryptFileBytes,
  wrapPlainFileBytes,
} from '../core/crypto';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const syncState = vi.hoisted(() => ({
  statusCalls: 0,
  manifestCalls: 0,
  releaseStatus: null as (() => void) | null,
}));

vi.mock('../app/platform/desktop', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    desktop: {
      vault: {
        identity: async () => ({ id: 'vault1', name: 'V' }),
        manifest: async () => ({}),
        syncBase: async () => ({}),
        saveSyncBase: async () => {},
        apply: async () => [],
      },
      sync: {
        status: async () => {
          syncState.statusCalls++;
          if (syncState.statusCalls === 1)
            await new Promise<void>((resolve) => (syncState.releaseStatus = resolve));
          return { enabled: true, name: 'here', peers: [] };
        },
        request: async (_peer: string, payload: { op: string }) => {
          if (payload.op === 'hello') return { vaultId: 'vault1', vaultName: 'V', name: 'peer' };
          if (payload.op === 'manifest') {
            syncState.manifestCalls++;
            return { manifest: {} };
          }
          return {};
        },
        mark: async () => {},
        onEvent: () => () => {},
      },
    },
  };
});
vi.mock('../app/platform/recordedSave', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordedImport: async (_kind: string, run: () => Promise<string>) => run(),
}));
vi.mock('../app/editor/commits', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  commitEditors: () => {},
}));

interface FakeSession {
  lockEpoch: number;
  unreadable: Set<string>;
  location: string;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
  notify: () => void;
  flush: () => Promise<void>;
  getFile: (path: string) => Promise<{ meta: { name: string } } | null>;
  storedFileName: (path: string) => Promise<string | null>;
  calls: string[];
}

function fakeSession(location: string, names: Record<string, string | null>): FakeSession {
  const session: FakeSession = {
    lockEpoch: 0,
    unreadable: new Set(),
    location,
    listeners: new Set(),
    calls: [],
    subscribe: (listener) => {
      session.listeners.add(listener);
      return () => session.listeners.delete(listener);
    },
    notify: () => {
      for (const listener of session.listeners) listener();
    },
    flush: async () => {},
    getFile: async (path) => {
      session.calls.push(path);
      const name = names[path] ?? null;
      return name ? { meta: { name } } : null;
    },
    storedFileName: async (path) => {
      session.calls.push(path);
      return names[path] ?? null;
    },
  };
  return session;
}

function Name({ path }: { path: string }) {
  return createElement('span', null, useStoredFileName(path) ?? 'locked');
}

async function mount(path: string) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(Name, { path })));
  return { host, root };
}

describe('1732 P1 stored-name cache invalidates on lock and vault switch', () => {
  it('unlocked name disappears after lock, returns after unlock', async () => {
    const names: Record<string, string | null> = {
      'attachments/a.morrow-enc': 'Secret Merger Plan.pdf',
    };
    const session = fakeSession('/vaultA', names);
    setSession(session as never);
    const { host, root } = await mount('attachments/a.morrow-enc');
    expect(host.textContent).toBe('Secret Merger Plan.pdf');

    // lockPage: key gone (reads null), unreadable grows, epoch bumps, listeners fire
    names['attachments/a.morrow-enc'] = null;
    session.unreadable.add('diary');
    session.lockEpoch++;
    await act(async () => session.notify());
    expect(host.textContent).toBe('locked');

    names['attachments/a.morrow-enc'] = 'Secret Merger Plan.pdf';
    session.unreadable.delete('diary');
    session.lockEpoch++;
    await act(async () => session.notify());
    expect(host.textContent).toBe('Secret Merger Plan.pdf');
    await act(async () => root.unmount());
  });

  it('same path in another vault never shows the previous vault name', async () => {
    const a = fakeSession('/vaultA', { 'attachments/b.morrow-enc': 'Vault A Secret.pdf' });
    setSession(a as never);
    const first = await mount('attachments/b.morrow-enc');
    expect(first.host.textContent).toBe('Vault A Secret.pdf');
    await act(async () => first.root.unmount());

    const b = fakeSession('/vaultB', { 'attachments/b.morrow-enc': null });
    setSession(b as never);
    const second = await mount('attachments/b.morrow-enc');
    expect(second.host.textContent).toBe('locked');
    expect(b.calls).toContain('attachments/b.morrow-enc');
    await act(async () => second.root.unmount());
  });

  it('cache is bounded: oldest names are evicted and re-resolved', async () => {
    const names: Record<string, string | null> = {};
    for (let i = 0; i < 600; i++) names[`attachments/f${i}.morrow-enc`] = `file-${i}.pdf`;
    const session = fakeSession('/vaultC', names);
    setSession(session as never);
    for (let i = 0; i < 600; i++) {
      const { root } = await mount(`attachments/f${i}.morrow-enc`);
      await act(async () => root.unmount());
    }
    session.calls.length = 0;
    const again = await mount('attachments/f0.morrow-enc');
    expect(again.host.textContent).toBe('file-0.pdf');
    // evicted, so it was resolved again instead of served from an unbounded map
    expect(session.calls).toContain('attachments/f0.morrow-enc');
    await act(async () => again.root.unmount());
  });
});

describe('1732 P2 name-only reads', () => {
  it('v2 header decrypts from a small prefix; tampered header reads null; full decrypt still works', async () => {
    const key = await deriveKey('pw', new Uint8Array(16).fill(7), 1);
    const data = new Uint8Array(1024 * 1024).fill(65);
    const blob = await encryptFileBytes(data.buffer as ArrayBuffer, 'Big Exhibit.pdf', 'application/pdf', key);
    const header = await decryptFileHeader(blob.subarray(0, 8192), key);
    expect(header?.name).toBe('Big Exhibit.pdf');
    expect(header?.type).toBe('application/pdf');

    const tampered = blob.slice();
    tampered[20] = tampered[20]! ^ 1;
    expect(await decryptFileHeader(tampered.subarray(0, 8192), key)).toBeNull();
    // header/data binding: a swapped or tampered header fails the full read too
    expect(await decryptFileBytes(tampered, key)).toBeNull();

    const opened = await decryptFileBytes(blob, key);
    expect(opened?.name).toBe('Big Exhibit.pdf');
    expect(opened?.data.byteLength).toBe(data.byteLength);
  });

  it('legacy v1 blobs still decrypt whole', async () => {
    const key = await deriveKey('pw', new Uint8Array(16).fill(9), 1);
    const header = new TextEncoder().encode(JSON.stringify({ name: 'Old.pdf', type: 'application/pdf' }));
    const packed = new Uint8Array(4 + header.length + 3);
    new DataView(packed.buffer).setUint32(0, header.length);
    packed.set(header, 4);
    packed.set([1, 2, 3], 4 + header.length);
    const iv = new Uint8Array(12).fill(3);
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: new TextEncoder().encode('MORROWF1') as BufferSource },
        key.key,
        packed as BufferSource,
      ),
    );
    const blob = new Uint8Array(8 + 12 + cipher.length);
    blob.set(new TextEncoder().encode('MORROWF1'), 0);
    blob.set(iv, 8);
    blob.set(cipher, 20);
    const opened = await decryptFileBytes(blob, key);
    expect(opened?.name).toBe('Old.pdf');
    expect(new Uint8Array(opened!.data)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('repository storedFileName reads only a prefix for plain containers', async () => {
    const vault = new MemoryVault();
    const big = new Uint8Array(512 * 1024).fill(66);
    const blob = wrapPlainFileBytes(big.buffer as ArrayBuffer, 'Plain Exhibit.pdf', 'application/pdf');
    (vault as unknown as { put(p: string, d: ArrayBuffer): void }).put(
      'attachments/plain.morrow-enc',
      blob.buffer as ArrayBuffer,
    );
    const readBytes = vi.spyOn(vault, 'readBytes');
    const repository = new VaultRepository(vault, () => 'id1');
    await expect(repository.storedFileName('attachments/plain.morrow-enc')).resolves.toBe(
      'Plain Exhibit.pdf',
    );
    expect(readBytes).not.toHaveBeenCalled();
  });
});

describe('1732 P2 manual retry is not swallowed by a running auto-sync', () => {
  it('retryWithheld during a running sync queues a second pull', async () => {
    const session = fakeSession('/vaultA', {});
    setSession(session as never);
    const { syncWith } = await import('../app/sync');
    const auto = syncWith('peer1');
    // let the auto pull reach its deferred status()
    await act(async () => {});
    const manual = syncWith('peer1', { retryWithheld: true });
    expect(manual).not.toBe(auto);
    syncState.releaseStatus?.();
    await expect(auto).resolves.toMatchObject({ ok: true });
    await expect(manual).resolves.toMatchObject({ ok: true });
    // the manual ask ran its own pull instead of joining the auto one
    expect(syncState.manifestCalls).toBe(2);
  });
});
