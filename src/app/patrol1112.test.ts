// @vitest-environment happy-dom
// patrol 1112 (2026-12-22) old-red four: attack first, then fix.
// Assertions are behavioural where a behaviour exists to run
// (patrol 1132): emoji cap drives the real loader against a mocked
// vault; cloud-copy exclusion is asserted behaviourally in Rust
// (vault.rs copy_excluded tests, incl. .morrow/deleted); the shell
// title is a literal assignment with no behaviour to drive, so that
// one stays a source check.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseFlatIcon } from './components/flatIcons';

const vaultFiles = vi.hoisted(() => ({
  files: [] as { path: string; size?: number }[],
  bytes: new Map<string, Uint8Array>(),
  reads: [] as string[],
}));

vi.mock('./platform/desktop', () => ({
  desktop: {
    vault: {
      list: async () => vaultFiles.files,
      readBytes: async (path: string) => {
        vaultFiles.reads.push(path);
        return vaultFiles.bytes.get(path) ?? null;
      },
    },
  },
}));

describe('patrol1112 old reds', () => {
  it('icon:constructor and other prototype keys are not icons', () => {
    expect(parseFlatIcon('icon:constructor')).toBeNull();
    expect(parseFlatIcon('icon:tostring')).toBeNull();
    expect(parseFlatIcon('icon:hasownproperty')).toBeNull();
  });

  it('custom emoji load enforces the byte cap on read, not only on add', async () => {
    const { customEmojiList, loadCustomEmoji, MAX_EMOJI_BYTES } = await import('./customEmoji');
    vaultFiles.files = [
      { path: '.morrow/emoji/honest-big.png', size: MAX_EMOJI_BYTES + 1 },
      { path: '.morrow/emoji/lying-size.png', size: 10 },
      { path: '.morrow/emoji/small.png', size: 4 },
    ];
    vaultFiles.bytes = new Map([
      ['.morrow/emoji/honest-big.png', new Uint8Array(MAX_EMOJI_BYTES + 1)],
      ['.morrow/emoji/lying-size.png', new Uint8Array(MAX_EMOJI_BYTES + 1)],
      ['.morrow/emoji/small.png', new Uint8Array([1, 2, 3, 4])],
    ]);
    vaultFiles.reads = [];
    await loadCustomEmoji(true);
    // honest oversize is never read; lying size is read then dropped;
    // only the small picture loads
    expect(vaultFiles.reads).not.toContain('.morrow/emoji/honest-big.png');
    expect(customEmojiList().map((e) => e.name)).toEqual(['small']);
  });

  it('shell title does not hardcode the synthetic demo name', () => {
    const source = readFileSync('src/main.tsx', 'utf8');
    expect(source).not.toContain('Aldermere demo (synthetic data only)');
  });
});
