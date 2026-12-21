// Patrol 1611 / L2 residual round 1 (kimi26): customCss load race
// (a slow load from the previous vault landing after the switch),
// keepDiskVersion stamp audit (external wording kept under memory
// stamps), trash rows naming locked/archived pages (+ restore log),
// and the seal refcount (1612 P2: concurrent switch/copy unseal).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newPageMeta } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';
import { gatedVaultApi, sealVaultIo, unsealVaultIo, vaultIoSealed } from '../app/platform/vaultGate';
import type { DesktopVaultApi } from '../app/platform/desktop';
import { trashConcealed, trashRowLabel } from './data';

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- customCss deferred-load race -------------------------------------
interface FakeSession {
  location: string;
  readMeta: (file: string) => Promise<string | null>;
  writeMeta: (file: string, text: string) => Promise<void>;
}
const sessionBox: { current: FakeSession | null } = { current: null };
vi.mock('../app/workspace', () => ({
  getSession: () => {
    if (!sessionBox.current) throw new Error('Workspace is not open yet.');
    return sessionBox.current;
  },
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

function stubDom() {
  const store = new Map<string, string>();
  const element = { id: '', textContent: '' };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  vi.stubGlobal('document', {
    getElementById: (id: string) => (element.id === id ? element : null),
    createElement: () => element,
    head: { append: () => {} },
  });
  return { store, element };
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionBox.current = null;
  while (vaultIoSealed()) unsealVaultIo();
});

describe('1611 customCss load race', () => {
  it('a slow load from the previous vault cannot overwrite the new vault css', async () => {
    const { store, element } = stubDom();
    const { loadCustomCss, trustCustomCss, CUSTOM_CSS_KEY } = await import('../app/customCss');
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    trustCustomCss(storage, '/vault-a');
    trustCustomCss(storage, '/vault-b');
    const slowA = deferred<string | null>();
    sessionBox.current = {
      location: '/vault-a',
      readMeta: () => slowA.promise,
      writeMeta: async () => {},
    };
    const loadA = loadCustomCss();
    sessionBox.current = {
      location: '/vault-b',
      readMeta: async () => '.b { color: blue; }',
      writeMeta: async () => {},
    };
    await loadCustomCss();
    expect(element.textContent).toContain('.b');
    slowA.resolve('.a { color: red; }');
    await loadA;
    // the stale load lands last and must change nothing: not the
    // applied sheet, not the QuickCapture copy (scope or css)
    expect(element.textContent).toContain('.b');
    expect(element.textContent).not.toContain('.a');
    const copy = JSON.parse(store.get(CUSTOM_CSS_KEY) ?? 'null') as { css: string } | null;
    expect(copy?.css).toContain('.b');
  });

  it('same-vault reload still applies (control)', async () => {
    const { store, element } = stubDom();
    const { loadCustomCss, trustCustomCss } = await import('../app/customCss');
    trustCustomCss(
      {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      '/vault-a',
    );
    sessionBox.current = {
      location: '/vault-a',
      readMeta: async () => '.a { color: red; }',
      writeMeta: async () => {},
    };
    await loadCustomCss();
    expect(element.textContent).toContain('.a');
  });
});

// ---- keepDiskVersion stamp audit --------------------------------------
const page = (fields: Partial<PageMeta> & { id: string }): PageMeta =>
  newPageMeta({ parentId: null, title: fields.id, ...fields });

async function keptSnapshot(current: PageMeta, diskText: string) {
  const repo = new VaultRepository(new MemoryVault(), () => 'snap1');
  const state: WorkspaceState = { pages: { [current.id]: current }, docs: {} };
  (repo as unknown as { lastState: WorkspaceState }).lastState = state;
  await (
    repo as unknown as { keepDiskVersion(id: string, text: string): Promise<void> }
  ).keepDiskVersion(current.id, diskText);
  const snapshots = await repo.listSnapshots(current.id);
  expect(snapshots).toHaveLength(1);
  return snapshots[0]!;
}

describe('1611 keepDiskVersion external-edit stamps', () => {
  it('canvas: external wording is not kept under the memory L1 stamp', async () => {
    const snap = await keptSnapshot(
      page({ id: 'board', kind: 'canvas', tags: ['l1'] }),
      JSON.stringify({ nodes: [{ type: 'text', text: 'external secret wording' }] }),
    );
    expect(snap.tags).toContain('l3');
  });

  it('broken frontmatter: external wording is not kept under memory stamps', async () => {
    const snap = await keptSnapshot(
      page({ id: 'note', tags: ['l1'] }),
      '---\nclassification: [unclosed\nexternal secret wording\n',
    );
    expect(snap.tags).toContain('l3');
  });

  it('external downgrade claim below the page level is raised, not trusted', async () => {
    const snap = await keptSnapshot(
      page({ id: 'note' }), // unmarked = L3
      '---\ntags: [l1]\n---\nexternal secret wording\n',
    );
    expect(snap.tags).toContain('l3');
  });

  it('matching disk/page stamps stay as they are (control)', async () => {
    const snap = await keptSnapshot(
      page({ id: 'note', tags: ['l1'] }),
      '---\ntags: [l1]\n---\nordinary wording\n',
    );
    expect(snap.tags).toEqual(['l1']);
  });
});

// ---- trash locked/archived masking ------------------------------------
describe('1611 trash row masking', () => {
  const state: WorkspaceState = {
    pages: {
      locked: page({ id: 'locked', title: 'Secret Case', encrypted: true, trashedAt: 1 }),
      unread: page({ id: 'unread', title: 'Unreadable Case', trashedAt: 1 }),
      arch: page({ id: 'arch', title: 'Archived Case', archivedAt: 1, trashedAt: 2 }),
      parent: page({ id: 'parent', title: 'Parent', archivedAt: 1 }),
      child: page({ id: 'child', title: 'Child Case', parentId: 'parent', trashedAt: 2 }),
      plain: page({ id: 'plain', title: 'Plain Note', trashedAt: 1 }),
    },
    docs: {},
  };
  const unreadable = new Set(['unread']);

  it('locked, unreadable and archived titles are masked in the trash list', () => {
    expect(trashRowLabel(state, state.pages.locked!, unreadable)).not.toContain('Secret');
    expect(trashRowLabel(state, state.pages.unread!, unreadable)).not.toContain('Unreadable');
    expect(trashRowLabel(state, state.pages.arch!, unreadable)).not.toContain('Archived Case');
    expect(trashRowLabel(state, state.pages.child!, unreadable)).not.toContain('Child');
    expect(trashRowLabel(state, state.pages.plain!, unreadable)).toBe('Plain Note');
  });

  it('concealment flag drives the restore log line too', async () => {
    expect(trashConcealed(state, state.pages.locked!, unreadable)).toBe(true);
    expect(trashConcealed(state, state.pages.arch!, unreadable)).toBe(true);
    expect(trashConcealed(state, state.pages.plain!, unreadable)).toBe(false);
    const shell = await readFile(path.join(here, 'Shell.tsx'), 'utf8');
    const restore = shell.slice(shell.indexOf('const restoreTrashed'));
    expect(restore.slice(0, 600)).toContain('trashConcealed');
    expect(restore.slice(0, 600)).toContain('trashRowLabel');
    const list = shell.slice(shell.indexOf('trashRoots.map'));
    expect(list.slice(0, 600)).toContain('trashRowLabel');
    expect(list.slice(0, 600)).not.toContain('displayTitle(page)');
  });
});

// ---- seal refcount (1612 P2) ------------------------------------------
describe('1611 seal refcount', () => {
  it('one entry failing does not unseal the other entry still switching', async () => {
    const api = gatedVaultApi({
      readText: async () => 'text',
    } as unknown as DesktopVaultApi);
    sealVaultIo(); // switchVault
    sealVaultIo(); // copyVaultFrom, concurrent
    unsealVaultIo(); // copy fails first
    expect(vaultIoSealed()).toBe(true);
    await expect(api.readText('x.md')).rejects.toThrow(/switching/);
    unsealVaultIo(); // switch fails too
    expect(vaultIoSealed()).toBe(false);
    await expect(api.readText('x.md')).resolves.toBe('text');
    unsealVaultIo(); // stray unseal floors at zero, never negative
    sealVaultIo();
    expect(vaultIoSealed()).toBe(true);
    unsealVaultIo();
    expect(vaultIoSealed()).toBe(false);
  });
});
