// @vitest-environment happy-dom
// Patrol 1152 (2026-12-22, kimi26): attack the patrol1132 capsule and
// the bd8c39e/2b349f9 increment. The label is vault-derived, so the
// attacks are derivation boundaries (mixed vault, imported synthetic
// page, trashed/archived real page, stamp spellings), switch residue,
// narrow top-bar squeeze, and the emoji loader's unbounded fan-out
// (1122 probable: 500 files x 1MB read at once).
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { newPageMeta } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import { vaultIsSynthetic } from './ai';
import { SyntheticCapsule } from './controls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const emojiVault = vi.hoisted(() => ({
  files: [] as { path: string; size?: number }[],
  inFlight: 0,
  peak: 0,
}));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async () => emojiVault.files,
      readBytes: async () => {
        emojiVault.inFlight += 1;
        emojiVault.peak = Math.max(emojiVault.peak, emojiVault.inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        emojiVault.inFlight -= 1;
        return new Uint8Array([1, 2, 3, 4]);
      },
    },
  },
}));

const synth = { synthetic: true };
const page = (id: string, extra: Record<string, unknown> = {}, rest: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, extra, ...rest });
const stateOf = (...pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs: {},
});

describe('patrol1152 vaultIsSynthetic boundaries', () => {
  it('wholly synthetic vault is labelled; empty vault is not', () => {
    expect(vaultIsSynthetic(stateOf(page('a', synth), page('b', synth)))).toBe(true);
    expect(vaultIsSynthetic(stateOf())).toBe(false);
  });

  it('mixed vault and an imported synthetic page in a real vault stay unlabelled', () => {
    // one unmarked (real/imported) page ends the whole-vault declaration
    expect(vaultIsSynthetic(stateOf(page('a', synth), page('b')))).toBe(false);
    // a single synthetic-stamped page inside a real vault proves nothing:
    // the stamp is writable frontmatter there (W-03), never a label
    expect(vaultIsSynthetic(stateOf(page('real'), page('imported', synth)))).toBe(false);
  });

  it('trashed or archived real pages still break the declaration (fail-closed)', () => {
    expect(vaultIsSynthetic(stateOf(page('a', synth), page('gone', {}, { trashedAt: 5 })))).toBe(false);
    expect(vaultIsSynthetic(stateOf(page('a', synth), page('old', {}, { archivedAt: 5 })))).toBe(false);
  });

  it('stamp spellings: only true / "true" count, anything else fails closed', () => {
    expect(vaultIsSynthetic(stateOf(page('a', { synthetic: ' True ' })))).toBe(true);
    expect(vaultIsSynthetic(stateOf(page('a', { synthetic: 'yes' })))).toBe(false);
    expect(vaultIsSynthetic(stateOf(page('a', { synthetic: 1 })))).toBe(false);
    expect(vaultIsSynthetic(stateOf(page('a', { Synthetic: true })))).toBe(false);
    expect(vaultIsSynthetic(stateOf(page('a', { synthetic: false })))).toBe(false);
  });
});

describe('patrol1152 capsule follows the vault, no residue', () => {
  it('switching synthetic -> real removes the capsule, and back restores it', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(SyntheticCapsule, { synthetic: true })));
    expect(host.querySelector('.whoop-synthetic-capsule')).toBeTruthy();
    await act(async () => root.render(createElement(SyntheticCapsule, { synthetic: false })));
    expect(host.querySelector('.whoop-synthetic-capsule')).toBeNull();
    expect(host.textContent).not.toContain('Synthetic');
    await act(async () => root.render(createElement(SyntheticCapsule, { synthetic: true })));
    expect(host.querySelector('.whoop-synthetic-capsule')?.textContent).toContain('Synthetic');
    await act(async () => root.unmount());
  });

  it('no stylesheet hides the capsule at narrow widths', () => {
    // layout cannot run in happy-dom; the hiding rules are the attack
    // surface, so pin them: .whoop-synthetic (old sidebar note) may
    // hide, .whoop-synthetic-capsule (resident label) may not
    for (const file of ['src/shell/shell.css', 'src/shell/polish-layout.css']) {
      const css = readFileSync(file, 'utf8');
      expect(css).not.toMatch(/\.whoop-synthetic-capsule[^{]*\{[^}]*display\s*:\s*none/);
    }
  });

  it('narrow top bar sheds the save-status icon before squeezing key controls', () => {
    // <=640px the capsule (flex:none) plus save status/save-as/Aa/focus
    // overflow the nowrap bar and overflow:hidden clips the right end;
    // the icon-only save status is the shed item, capsule stays
    const css = readFileSync('src/shell/shell.css', 'utf8');
    const narrow = css.slice(css.indexOf('@media (max-width:640px)'));
    expect(narrow).toMatch(/\.w-save-status\s*\{[^}]*display\s*:\s*none/);
  });
});

describe('patrol1152 emoji loader fan-out', () => {
  it('loads in bounded batches, not 500 reads at once', async () => {
    const { customEmojiList, loadCustomEmoji } = await import('../app/customEmoji');
    emojiVault.files = Array.from({ length: 100 }, (_, i) => ({
      path: `.morrow/emoji/e${i}.png`,
      size: 4,
    }));
    emojiVault.inFlight = 0;
    emojiVault.peak = 0;
    await loadCustomEmoji(true);
    expect(customEmojiList()).toHaveLength(100);
    expect(emojiVault.peak).toBeLessThanOrEqual(16);
  });
});
