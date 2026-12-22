// @vitest-environment happy-dom
// Patrol 1212 (2026-12-22, kimi26): change-angle attack on the 1152
// increment. Emoji batches: one unreadable file, concurrent force
// reloads racing, duplicate names. Capsule: extreme-narrow top bar
// (mode pill + clock badge + reset share the nowrap bar), locked /
// read-only / print visibility pinned.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => ({
  files: [] as { path: string; size?: number }[],
  fail: new Set<string>(),
  gate: null as null | (() => Promise<void>),
  gated: new Set<string>(),
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async () => vault.files,
      readBytes: async (path: string) => {
        if (vault.gated.has(path) && vault.gate) await vault.gate();
        if (vault.fail.has(path)) throw new Error('unreadable');
        return new Uint8Array([1, 2, 3, 4]);
      },
    },
  },
}));

const file = (name: string) => ({ path: `.morrow/emoji/${name}`, size: 4 });

describe('patrol1212 emoji batch failure isolation', () => {
  it('one unreadable file does not kill the whole batch', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    vault.files = [file('a.png'), file('bad.png'), file('c.png')];
    vault.fail = new Set(['.morrow/emoji/bad.png']);
    vault.gated.clear();
    await loadCustomEmoji(true);
    expect(customEmojiList().map((e) => e.name)).toEqual(['a', 'c']);
  });

  it('a slower older force-load never overwrites a newer one', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    vault.fail.clear();
    vault.files = [file('old.png')];
    vault.gated = new Set(['.morrow/emoji/old.png']);
    let release!: () => void;
    vault.gate = () => new Promise<void>((resolve) => { release = resolve; });
    const older = loadCustomEmoji(true);
    await new Promise((resolve) => setTimeout(resolve, 5)); // older reaches the gate
    // newer load (emoji removed / vault changed) completes first
    vault.files = [file('new.png')];
    vault.gated.clear();
    await loadCustomEmoji(true);
    expect(customEmojiList().map((e) => e.name)).toEqual(['new']);
    release();
    await older;
    expect(customEmojiList().map((e) => e.name)).toEqual(['new']);
  });

  it('duplicate names publish once, deterministically by path', async () => {
    const { customEmoji, customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    vault.files = [file('dup.png'), file('dup.gif'), file('DUP.jpg'), file('solo.png')];
    await loadCustomEmoji(true);
    const names = customEmojiList().map((e) => e.name);
    expect(names).toEqual(['dup', 'solo']);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
  });
});

describe('patrol1212 capsule at extreme narrow / print', () => {
  const css = readFileSync('src/shell/shell.css', 'utf8');
  const narrow = css.slice(css.indexOf('@media (max-width:640px)'));

  it('narrow bar sheds mode-pill words and shrinks the clock badge, capsule stays', () => {
    // the nowrap bar also carries clock badge (long nowrap text),
    // Reset demo, the Demo/Local mode pill and the panel toggle;
    // shedding only save-status still clips the right end at 360px
    expect(narrow).toMatch(/\.w-ai-switch-label\s*\{[^}]*display\s*:\s*none/);
    expect(narrow).toMatch(/\.whoop-clock-badge\s*\{[^}]*min-width\s*:\s*0[^}]*text-overflow\s*:\s*ellipsis/);
    expect(css).not.toMatch(/\.whoop-synthetic-capsule[^{]*\{[^}]*display\s*:\s*none/);
  });

  it('no print rule hides the synthetic capsule', () => {
    for (const f of ['src/shell/shell.css', 'src/shell/polish-layout.css', 'src/app/styles/app.css']) {
      const text = readFileSync(f, 'utf8');
      expect(text).not.toMatch(/@media print[^}]*whoop-synthetic-capsule/);
      expect(text).not.toMatch(/is-printing[^{]*whoop-synthetic-capsule/);
    }
  });
});
