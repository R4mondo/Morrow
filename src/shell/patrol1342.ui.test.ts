// @vitest-environment happy-dom
// Patrol 1342 (2026-12-22, kimi26): close 1322 definite P2
// (removeCustomEmoji path guard let bare '.'/'..' segments through
// to a delete op) plus change-angle attack on the 1312 increment
// (32f7384): reload-dedupe fingerprint sampling, sealed-load race
// (1322 uncertain), declared-type parsing edges.
import { describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => ({
  store: new Map<string, Uint8Array>(),
  sealed: false,
  deletes: [] as string[],
  hold: null as null | { resolve: (v: Uint8Array) => void; reject: (e: Error) => void },
  held: new Set<string>(),
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async (folder: string) => {
        if (vault.sealed) throw new Error('Vault is switching');
        return [...vault.store.keys()]
          .filter((path) => path.startsWith(`${folder}/`))
          .map((path) => ({ path, size: vault.store.get(path)?.length ?? 0 }));
      },
      readBytes: async (path: string) => {
        if (vault.held.has(path)) {
          vault.held.delete(path);
          return new Promise<Uint8Array>((resolve, reject) => {
            vault.hold = { resolve, reject };
          });
        }
        if (vault.sealed) throw new Error('Vault is switching');
        return vault.store.get(path) ?? null;
      },
      createFile: async (path: string, data: ArrayBuffer) => {
        if (vault.store.has(path)) throw new Error('A file with that name already exists.');
        vault.store.set(path, new Uint8Array(data));
      },
      apply: async (ops: { op: string; path: string }[]) => {
        for (const op of ops) {
          if (op.op === 'delete') {
            vault.deletes.push(op.path);
            vault.store.delete(op.path);
          }
        }
      },
    },
  },
}));

const put = (name: string, body: Uint8Array | string = 'x') =>
  vault.store.set(
    `.morrow/emoji/${name}`,
    typeof body === 'string' ? new TextEncoder().encode(body) : body,
  );

async function fresh() {
  vault.store.clear();
  vault.sealed = false;
  vault.deletes = [];
  vault.hold = null;
  vault.held.clear();
  vi.resetModules();
  const gate = await import('../app/platform/vaultGate');
  const mod = await import('../app/customEmoji');
  return { gate, mod };
}

describe('patrol1342 removeCustomEmoji path guard (1322 P2)', () => {
  it('bare dot segments, empty segment and backslash forms never reach a delete op', async () => {
    const { mod } = await fresh();
    put('dup.gif');
    put('dup.png');
    await mod.loadCustomEmoji(true);
    const attacks = [
      '.morrow/emoji/..',
      '.morrow/emoji/.',
      '.morrow/emoji/',
      '.morrow/emoji/..\\secret.png',
      '.morrow/emoji/sub\\cat.png',
      '.morrow/emoji/..\\..\\secret.png',
      // patrol1232 forms,固化
      '.morrow/emoji/../secret.png',
      '.morrow/emoji//cat.png',
      'notes/secret.png',
      '.morrow/emoji2/cat.png',
      '.morrow\\emoji\\cat.png',
    ];
    for (const path of attacks) await mod.removeCustomEmoji('dup', path);
    expect(vault.deletes).toEqual([]);
    expect(vault.store.has('.morrow/emoji/dup.png')).toBe(true);
  });

  it('trailing dot/space (Windows strips them) and control chars never reach a delete op', async () => {
    const { mod } = await fresh();
    put('dup.gif');
    await mod.loadCustomEmoji(true);
    const attacks = [
      '.morrow/emoji/.. ',
      '.morrow/emoji/...',
      '.morrow/emoji/cat.png.',
      '.morrow/emoji/cat.png ',
      '.morrow/emoji/cat\u0000.png',
      '.morrow/emoji/cat\u001f.png',
      '.morrow/emoji/cat\u007f.png',
    ];
    for (const path of attacks) await mod.removeCustomEmoji('dup', path);
    expect(vault.deletes).toEqual([]);
  });

  it('legit loser and inner-space/inner-dot names still delete; name-only removal still works', async () => {
    const { mod } = await fresh();
    put('dup.gif');
    put('dup.png');
    put('my pic.png');
    put('cat..png');
    await mod.loadCustomEmoji(true);
    await mod.removeCustomEmoji('dup', '.morrow/emoji/dup.png'); // unpublished loser
    await mod.removeCustomEmoji('my_pic', '.morrow/emoji/my pic.png');
    await mod.removeCustomEmoji('cat', '.morrow/emoji/cat..png');
    expect(vault.deletes).toEqual([
      '.morrow/emoji/dup.png',
      '.morrow/emoji/my pic.png',
      '.morrow/emoji/cat..png',
    ]);
    await mod.removeCustomEmoji('dup'); // published winner by name
    expect(vault.deletes).toContain('.morrow/emoji/dup.gif');
  });
});

describe('patrol1342 attack on 1312 reload dedupe', () => {
  it('changed byte outside the sampled windows still republishes', async () => {
    const { mod } = await fresh();
    const body = new Uint8Array(100_000).fill(7);
    put('big.png', body);
    await mod.loadCustomEmoji(true);
    const urlBefore = mod.customEmoji('big')?.url;
    let events = 0;
    const onEvent = () => { events++; };
    window.addEventListener('morrow:custom-emoji', onEvent);
    try {
      // identical reload: no republish (1312 behaviour,固化)
      await mod.loadCustomEmoji(true);
      expect(events).toBe(0);
      expect(mod.customEmoji('big')?.url).toBe(urlBefore);
      // one byte changed at offset 20000 — between the head sample
      // (0..16384) and the middle sample (41808..58192)
      const changed = new Uint8Array(body);
      changed[20_000] = 9;
      put('big.png', changed);
      await mod.loadCustomEmoji(true);
      expect(events).toBe(1);
      expect(mod.customEmoji('big')?.url).not.toBe(urlBefore);
      // and one at 70000, between middle and tail samples
      const changed2 = new Uint8Array(changed);
      changed2[70_000] = 3;
      put('big.png', changed2);
      await mod.loadCustomEmoji(true);
      expect(events).toBe(2);
    } finally {
      window.removeEventListener('morrow:custom-emoji', onEvent);
    }
  });
});

describe('patrol1342 attack on 1312 sealed load (1322 uncertain)', () => {
  it('seal refuses a read, unseal lands before the catch: no partial set published or cached', async () => {
    const { gate, mod } = await fresh();
    put('a.png');
    put('b.png');
    vault.held.add('.morrow/emoji/a.png');
    const load = mod.loadCustomEmoji(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(vault.hold).not.toBeNull();
    // switch window: seal refuses the in-flight read, the select
    // fails and unseals before the rejection is handled
    gate.sealVaultIo();
    vault.sealed = true;
    gate.unsealVaultIo();
    vault.sealed = false;
    vault.hold!.reject(new Error('Vault is switching'));
    await load;
    // must not publish/cache the partial [b] set as the whole folder
    expect(mod.customEmojiList().map((e) => e.name)).not.toEqual(['b']);
    await mod.loadCustomEmoji(); // plain load retries
    expect(mod.customEmojiList().map((e) => e.name)).toEqual(['a', 'b']);
  });
});

describe('patrol1342 declared-type parsing edges (固化)', () => {
  it('case/parameter/whitespace forms resolve; smuggled forms fail closed', async () => {
    const { mod } = await fresh();
    const upper = new File(['x'], 'a.bin', { type: 'IMAGE/PNG' });
    expect((await mod.addCustomEmoji(upper))?.path).toBe('.morrow/emoji/a.png');
    const param = new File(['x'], 'b.bin', { type: 'image/png;charset=binary' });
    expect((await mod.addCustomEmoji(param))?.path).toBe('.morrow/emoji/b.png');
    // File constructor normalizes a non-token type to '' (spec), so
    // a NUL-smuggled type arrives untyped and the extension decides
    const nul = new File(['x'], 'c.png', { type: 'image/png\u0000text/html' });
    expect(nul.type).toBe('');
    expect((await mod.addCustomEmoji(nul))?.path).toBe('.morrow/emoji/c.png');
    const slash = new File(['x'], 'd.png', { type: 'image//png' });
    expect(await mod.addCustomEmoji(slash)).toBeNull();
    const emptySvg = new File([], 'e.svg', { type: 'image/svg+xml' });
    expect(await mod.addCustomEmoji(emptySvg)).toBeNull();
    expect([...vault.store.keys()].sort()).toEqual([
      '.morrow/emoji/a.png',
      '.morrow/emoji/b.png',
      '.morrow/emoji/c.png',
    ]);
  });
});
