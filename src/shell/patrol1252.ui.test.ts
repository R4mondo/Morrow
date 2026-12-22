// @vitest-environment happy-dom
// Patrol 1252 (2026-12-22, kimi26): change-angle attack on the 1232
// increment. Emoji generation guard interleaved with the vault IO
// seal (switch window / failed select unseal), dedupe winner at the
// 500 cap when ineligible files sort ahead of it, shed mode key
// controls reachable at narrow / zoom widths (polish-layout.css is
// loaded after shell.css — 1232 only scanned shell.css).
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => ({
  files: [] as { path: string; size?: number }[],
  sealed: false,
  gate: null as null | (() => Promise<void>),
  gated: new Set<string>(),
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async () => {
        if (vault.sealed) throw new Error('Vault is switching');
        return vault.files;
      },
      readBytes: async (path: string) => {
        if (vault.gated.has(path) && vault.gate) await vault.gate();
        if (vault.sealed) throw new Error('Vault is switching');
        return new Uint8Array([1, 2, 3, 4]);
      },
      apply: async () => {},
    },
  },
}));

const file = (name: string, size = 4) => ({ path: `.morrow/emoji/${name}`, size });

describe('patrol1252 emoji load interleaved with vault seal', () => {
  it('a load sealed mid-batch does not publish a partial set or cache it', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    vault.files = [file('keep.png')];
    vault.sealed = false;
    vault.gated.clear();
    await loadCustomEmoji(true);
    expect(customEmojiList().map((e) => e.name)).toEqual(['keep']);

    // 20 files = 2 batches; seal lands while batch 1 reads, select
    // then fails and unseals — the old vault is still the vault
    vault.files = Array.from({ length: 20 }, (_, i) => file(`e${String(i).padStart(2, '0')}.png`));
    vault.gated = new Set(vault.files.slice(0, 16).map((f) => f.path));
    let release!: () => void;
    const gatePromise = new Promise<void>((resolve) => { release = resolve; });
    vault.gate = () => gatePromise;
    const load = loadCustomEmoji(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    vault.sealed = true;
    const { sealVaultIo, unsealVaultIo } = await import('../app/platform/vaultGate');
    sealVaultIo();
    release();
    await load;
    // sealed reads are refusals, not "file gone": the previously
    // published set must survive, not be replaced by a partial one
    expect(customEmojiList().map((e) => e.name)).toEqual(['keep']);
    // after unseal a plain load retries and publishes the full set
    vault.sealed = false;
    unsealVaultIo();
    vault.gated.clear();
    await loadCustomEmoji();
    expect(customEmojiList()).toHaveLength(20);
  });
});

describe('patrol1252 dedupe winner at the 500 cap', () => {
  it('ineligible files sorting ahead do not consume cap slots', async () => {
    const { customEmoji, loadCustomEmoji } = await import('../app/customEmoji');
    vault.sealed = false;
    vault.gated.clear();
    // 500 files that can never publish (unsupported type / oversized)
    // sort before dup.*; the winner must still load
    const junk = [
      ...Array.from({ length: 250 }, (_, i) => file(`a${String(i).padStart(3, '0')}.txt`)),
      ...Array.from({ length: 250 }, (_, i) => file(`b${String(i).padStart(3, '0')}.png`, 2 * 1024 * 1024)),
    ];
    vault.files = [...junk, file('dup.png'), file('dup.gif')];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
  });

  it('winner at exactly slot 500 still wins, loser past cap stays taken', async () => {
    const { customEmoji, customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    const fillers = Array.from({ length: 499 }, (_, i) => file(`a${String(i).padStart(3, '0')}.png`));
    vault.files = [...fillers, file('dup.gif'), file('dup.png')];
    await loadCustomEmoji(true);
    expect(customEmojiList()).toHaveLength(500);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
  });
});

describe('patrol1252 shed mode key controls reachable', () => {
  const polish = readFileSync('src/shell/polish-layout.css', 'utf8');
  const shell = readFileSync('src/shell/shell.css', 'utf8');

  it('no narrow rule in any loaded sheet hides Reset demo', () => {
    for (const css of [shell, polish]) {
      expect(css).not.toMatch(/\.whoop-reset-btn[^{]*\{[^}]*display\s*:\s*none/);
    }
  });

  it('clock badge can shrink and ellipsize instead of clipping controls', () => {
    // .whoop-capsule is flex:none (polish-layout); the badge needs an
    // explicit shrinkable flex or min-width:0/ellipsis never engage
    // and the nowrap overflow:hidden bar clips mode/panel controls
    expect(polish + shell).toMatch(/\.whoop-clock-badge[^{]*\{[^}]*flex\s*:\s*0\s+1\s+auto/);
  });

  it('print surface keeps the synthetic label', () => {
    for (const css of [shell, polish]) {
      expect(css).not.toMatch(/@media print[\s\S]{0,400}whoop-synthetic-capsule/);
    }
  });
});
