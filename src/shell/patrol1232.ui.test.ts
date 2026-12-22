// @vitest-environment happy-dom
// Patrol 1232 (2026-12-22, kimi26): change-angle attack on the 1212
// increment. Generation guard under rapid reloads (stale load must
// stop reading and revoke its object URLs, not leak them), a failed
// load (locked/sealed/transient) must be retryable instead of
// caching the failure forever, dedupe winner stable across restart
// regardless of list() enumeration order, locale, or the 500 cap.
// Shed mode: Synthetic capsule + key controls coexist at narrow /
// window-zoom widths and on the print surface.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => ({
  files: [] as { path: string; size?: number }[],
  failList: 0,
  gate: null as null | (() => Promise<void>),
  gated: new Set<string>(),
  reads: [] as string[],
  deletes: [] as string[],
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async () => {
        if (vault.failList > 0) {
          vault.failList--;
          throw new Error('vault locked');
        }
        return vault.files;
      },
      readBytes: async (path: string) => {
        vault.reads.push(path);
        if (vault.gated.has(path) && vault.gate) await vault.gate();
        return new Uint8Array([1, 2, 3, 4]);
      },
      apply: async (ops: { op: string; path: string }[]) => {
        for (const op of ops) {
          vault.deletes.push(op.path);
          vault.files = vault.files.filter((f) => f.path !== op.path);
        }
      },
    },
  },
}));

const file = (name: string) => ({ path: `.morrow/emoji/${name}`, size: 4 });

describe('patrol1232 generation guard under rapid reload', () => {
  it('a stale load stops reading further batches and revokes its URLs', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    // 40 files = 3 batches; gate the first batch, supersede, release
    vault.files = Array.from({ length: 40 }, (_, i) => file(`old${i}.png`));
    vault.gated = new Set(vault.files.slice(0, 16).map((f) => f.path));
    let release!: () => void;
    const gatePromise = new Promise<void>((resolve) => { release = resolve; });
    vault.gate = () => gatePromise;
    vault.reads = [];
    const older = loadCustomEmoji(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    vault.files = [file('new.png')];
    vault.gated.clear();
    await loadCustomEmoji(true);
    expect(customEmojiList().map((e) => e.name)).toEqual(['new']);
    const readsBeforeRelease = vault.reads.length;
    revoke.mockClear();
    release();
    await older;
    // stale load must not keep reading batches 2-3, and every URL it
    // created (16 gated reads) is revoked, never leaked unpublished
    expect(vault.reads.length).toBe(readsBeforeRelease);
    expect(revoke).toHaveBeenCalledTimes(16);
    expect(customEmojiList().map((e) => e.name)).toEqual(['new']);
    revoke.mockRestore();
  });

  it('a failed load is retryable, not cached forever (locked then unlocked)', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    vault.files = [file('back.png')];
    vault.gated.clear();
    vault.failList = 1;
    await loadCustomEmoji(true); // list throws: locked/sealed/transient
    await loadCustomEmoji(); // plain load after unlock must retry
    expect(customEmojiList().map((e) => e.name)).toEqual(['back']);
  });
});

describe('patrol1232 dedupe winner stability across restart', () => {
  it('winner is code-unit by path, not locale collation', async () => {
    const { customEmoji, loadCustomEmoji } = await import('../app/customEmoji');
    // both answer to "dup"; localeCompare puts dup_.png first,
    // code-unit puts dup.png first ('.' < '_') on every machine
    vault.files = [file('dup_.png'), file('dup.png')];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.png');
    vault.files = [file('dup.png'), file('dup_.png')];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.png');
  });

  it('winner survives list() order and the 500 cap', async () => {
    const { customEmoji, loadCustomEmoji } = await import('../app/customEmoji');
    const fillers = Array.from({ length: 499 }, (_, i) => file(`f${String(i).padStart(3, '0')}.png`));
    // dup.gif enumerated last, past the cap if the cap cuts in list order
    vault.files = [file('dup.png'), ...fillers, file('dup.gif')];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
    vault.files = [file('dup.gif'), ...[...fillers].reverse(), file('dup.png')];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
  });

  it('the dedupe loser can still be removed by path, outside paths cannot', async () => {
    const { customEmoji, loadCustomEmoji, removeCustomEmoji } = await import('../app/customEmoji');
    vault.files = [file('dup.gif'), file('dup.png')];
    vault.deletes = [];
    await loadCustomEmoji(true);
    expect(customEmoji('dup')?.path).toBe('.morrow/emoji/dup.gif');
    await removeCustomEmoji('dup', '.morrow/emoji/dup.png'); // unpublished loser
    expect(vault.deletes).toEqual(['.morrow/emoji/dup.png']);
    await removeCustomEmoji('dup', '.morrow/emoji/../secret.png');
    await removeCustomEmoji('dup', 'notes/secret.png');
    expect(vault.deletes).toEqual(['.morrow/emoji/dup.png']);
  });
});

describe('patrol1232 shed mode coexistence (narrow / zoom / print)', () => {
  const css = readFileSync('src/shell/shell.css', 'utf8');
  const narrow = css.slice(css.indexOf('@media (max-width:640px)'), css.indexOf('/* tree rows'));

  it('shed rules never hide the capsule or the key controls', () => {
    for (const sel of ['whoop-synthetic-capsule', 'w-switch', 'whoop-reset-btn', 'whoop-panel-toggle', 'whoop-zoom']) {
      expect(narrow).not.toMatch(new RegExp(`\\.${sel}[^{]*\\{[^}]*display\\s*:\\s*none`));
      expect(css).not.toMatch(new RegExp(`\\.is-narrow[^}]*\\.${sel}[^{]*\\{[^}]*display\\s*:\\s*none`));
    }
    // the capsule itself stays flex:none nowrap so it cannot be
    // squeezed out by the spacer at window-zoom widths
    expect(css).toMatch(/\.whoop-synthetic-capsule\{[^}]*flex:none[^}]*white-space:nowrap/);
  });

  it('print surface keeps the synthetic label (no print/shed rule hides it)', () => {
    for (const f of ['src/shell/shell.css', 'src/shell/polish-layout.css', 'src/app/styles/app.css', 'src/app/styles/blocks.css']) {
      const text = readFileSync(f, 'utf8');
      expect(text).not.toMatch(/@media print[\s\S]{0,400}whoop-synthetic-capsule/);
      expect(text).not.toMatch(/whoop-synthetic-capsule[^{]*\{[^}]*display\s*:\s*none/);
    }
  });
});
