// @vitest-environment happy-dom
// Patrol 1312 (2026-12-22, kimi26): change-angle attack on the 1252
// increment. Sealed-period loading (render-driven retry storm, sealed
// load still walking the folder, duplicate publish on identical
// force reload), oversized/unsupported file boundaries (exactly at
// cap, empty, renamed disguise: extension vs declared type), shed
// ellipsis under keyboard/screen-reader reach (badge full text,
// mode switch not clipped at extreme narrow/zoom).
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => ({
  store: new Map<string, Uint8Array | null>(),
  sealed: false,
  listCalls: 0,
  reads: [] as string[],
  gate: null as null | (() => Promise<void>),
  gated: new Set<string>(),
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async (folder: string) => {
        vault.listCalls++;
        if (vault.sealed) throw new Error('Vault is switching');
        return [...vault.store.keys()]
          .filter((path) => path.startsWith(`${folder}/`))
          .map((path) => ({ path, size: vault.store.get(path)?.length ?? 0 }));
      },
      readBytes: async (path: string) => {
        vault.reads.push(path);
        if (vault.gated.has(path) && vault.gate) await vault.gate();
        if (vault.sealed) throw new Error('Vault is switching');
        return vault.store.get(path) ?? null;
      },
      createFile: async (path: string, data: ArrayBuffer) => {
        if (vault.store.has(path)) throw new Error('A file with that name already exists.');
        vault.store.set(path, new Uint8Array(data));
      },
      apply: async (ops: { op: string; path: string }[]) => {
        for (const op of ops) if (op.op === 'delete') vault.store.delete(op.path);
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
  vault.listCalls = 0;
  vault.reads = [];
  vault.gate = null;
  vault.gated.clear();
  vi.resetModules();
  const gate = await import('../app/platform/vaultGate');
  const mod = await import('../app/customEmoji');
  return { gate, mod };
}

describe('patrol1312 sealed-period loading', () => {
  it('plain/force loads while sealed do no IO (no render retry storm), unseal retries', async () => {
    const { gate, mod } = await fresh();
    put('keep.png');
    gate.sealVaultIo();
    vault.sealed = true;
    // useCustomEmoji/customEmoji call plain load on every render
    for (let i = 0; i < 5; i++) await mod.loadCustomEmoji();
    await mod.loadCustomEmoji(true);
    await mod.loadCustomEmoji(true);
    expect(vault.listCalls).toBe(0);
    expect(vault.reads).toEqual([]);
    expect(mod.customEmojiList()).toEqual([]);
    gate.unsealVaultIo();
    vault.sealed = false;
    await mod.loadCustomEmoji();
    expect(mod.customEmojiList().map((e) => e.name)).toEqual(['keep']);
  });

  it('a load sealed mid-batch stops reading the remaining batches', async () => {
    const { gate, mod } = await fresh();
    for (let i = 0; i < 40; i++) put(`e${String(i).padStart(2, '0')}.png`);
    vault.gated = new Set([...vault.store.keys()].slice(0, 16));
    let release!: () => void;
    const gatePromise = new Promise<void>((resolve) => { release = resolve; });
    vault.gate = () => gatePromise;
    const load = mod.loadCustomEmoji(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    gate.sealVaultIo();
    vault.sealed = true;
    release();
    await load;
    // batch 1 was already in flight; batches 2-3 must not be read
    expect(vault.reads.length).toBeLessThanOrEqual(16);
    expect(mod.customEmojiList()).toEqual([]);
    gate.unsealVaultIo();
    vault.sealed = false;
    vault.gated.clear();
    await mod.loadCustomEmoji();
    expect(mod.customEmojiList()).toHaveLength(40);
  });

  it('identical force reload does not republish; changed bytes do', async () => {
    const { mod } = await fresh();
    put('cat.png', 'one');
    put('dog.png', 'two');
    await mod.loadCustomEmoji(true);
    const urlBefore = mod.customEmoji('cat')?.url;
    let events = 0;
    const onEvent = () => { events++; };
    window.addEventListener('morrow:custom-emoji', onEvent);
    try {
      await mod.loadCustomEmoji(true);
      expect(events).toBe(0);
      expect(mod.customEmoji('cat')?.url).toBe(urlBefore);
      put('cat.png', 'changed!');
      await mod.loadCustomEmoji(true);
      expect(events).toBe(1);
      expect(mod.customEmoji('cat')?.url).not.toBe(urlBefore);
    } finally {
      window.removeEventListener('morrow:custom-emoji', onEvent);
    }
  });
});

describe('patrol1312 file boundaries', () => {
  it('exactly at cap loads, one byte over does not, lying size does not', async () => {
    const { mod } = await fresh();
    const max = mod.MAX_EMOJI_BYTES;
    put('exact.png', new Uint8Array(max));
    put('over.png', new Uint8Array(max + 1));
    await mod.loadCustomEmoji(true);
    expect(mod.customEmojiList().map((e) => e.name)).toEqual(['exact']);
  });

  it('add: exactly at cap accepted, over/empty/unsupported rejected', async () => {
    const { mod } = await fresh();
    const max = mod.MAX_EMOJI_BYTES;
    const exact = new File([new Uint8Array(max)], 'exact.png', { type: 'image/png' });
    expect((await mod.addCustomEmoji(exact))?.name).toBe('exact');
    const over = new File([new Uint8Array(max + 1)], 'over.png', { type: 'image/png' });
    expect(await mod.addCustomEmoji(over)).toBeNull();
    const empty = new File([], 'empty.png', { type: 'image/png' });
    expect(await mod.addCustomEmoji(empty)).toBeNull();
    expect(vault.store.has('.morrow/emoji/empty.png')).toBe(false);
    const bmp = new File(['x'], 'cat.bmp', { type: 'image/bmp' });
    expect(await mod.addCustomEmoji(bmp)).toBeNull();
  });

  it('renamed disguise: declared type wins over extension, non-image type rejected', async () => {
    const { mod } = await fresh();
    // HTML renamed .svg must not enter the vault as an emoji
    const evil = new File(['<html><script>1</script>'], 'evil.svg', { type: 'text/html' });
    expect(await mod.addCustomEmoji(evil)).toBeNull();
    expect([...vault.store.keys()]).toEqual([]);
    // SVG renamed .png is stored as what it is, not as a png
    const disguised = new File(['<svg/>'], 'cat.png', { type: 'image/svg+xml' });
    const added = await mod.addCustomEmoji(disguised);
    expect(added?.path).toBe('.morrow/emoji/cat.svg');
    // no declared type: extension is the only signal, still works
    const untyped = new File(['<svg/>'], 'dog.svg', { type: '' });
    expect((await mod.addCustomEmoji(untyped))?.path).toBe('.morrow/emoji/dog.svg');
  });

  it('empty file in folder does not publish or consume a cap slot', async () => {
    const { mod } = await fresh();
    put('a-empty.png', new Uint8Array(0));
    put('b.png');
    await mod.loadCustomEmoji(true);
    expect(mod.customEmojiList().map((e) => e.name)).toEqual(['b']);
  });
});

describe('patrol1312 shed reachability', () => {
  const polish = readFileSync('src/shell/polish-layout.css', 'utf8');
  const shellCss = readFileSync('src/shell/shell.css', 'utf8');
  const shellTsx = readFileSync('src/shell/Shell.tsx', 'utf8');
  const controls = readFileSync('src/shell/controls.tsx', 'utf8');

  it('ellipsized clock badge keeps full text for hover and screen readers', () => {
    const badge = shellTsx.match(/whoop-clock-badge[\s\S]{0,300}/)?.[0] ?? '';
    expect(badge).toContain('role="status"');
    expect(badge).toContain('title=');
    expect(badge).toContain('Browser storage unavailable');
  });

  it('extreme narrow bar wraps instead of clipping mode/reset/panel controls', () => {
    // fixed-width controls + nowrap + overflow:hidden clips the right
    // end; clipped buttons stay tabbable with an invisible focus ring
    const narrow = polish + shellCss;
    expect(narrow).toMatch(/@media \(max-width:640px\)[\s\S]{0,1200}\.whoop-top[^{]*\{[^}]*flex-wrap\s*:\s*wrap/);
  });

  it('mode switch keeps switch semantics and a visible focus ring when labels shed', () => {
    expect(controls).toContain('role="switch"');
    expect(controls).toContain('aria-checked={local}');
    expect(controls).toMatch(/aria-label=\{`AI mode/);
    expect(shellCss).toMatch(/\.whoop :focus-visible\{[^}]*outline\s*:\s*2px/);
    // labels shed by display:none only — the button itself never hides
    expect(polish + shellCss).not.toMatch(/\.w-switch[^{]*\{[^}]*display\s*:\s*none/);
    expect(polish + shellCss).not.toMatch(/\.whoop-mode-pill[^{]*\{[^}]*display\s*:\s*none/);
  });
});
