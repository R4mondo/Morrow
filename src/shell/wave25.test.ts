// wave25 (kimi26): the wave23-review residue. Attacks first: a lone
// surrogate in a title or file reference (a crafted canvas/frontmatter
// can carry one, no scanned UTF-8 path ever does) passed safeFileName
// untouched and made encodeURIComponent throw in site export and
// fileUrl; pathKey lowercased after NFC but never re-normalised, so
// 'İ' + a below-mark split from its canonically equivalent reordered
// spelling; isReservedRef's '.'/'..' branches were unreachable (the
// trailing-dot strip already empties them). Drive-letter refs are
// pinned as contained-by-bridge, not refused: 'C:' is a legal folder
// name on Unix vaults.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { WorkspaceState } from '../core/model';
import { buildSite } from '../core/site';
import { workspaceMarkdownFiles } from '../core/portability';
import { encodePathForUrl, isReservedRef, pathKey, safeFileName, uniqueName } from '../core/vault/paths';
import { MemoryVault } from '../storage/memoryVault';
import { VaultRepository } from '../storage/vaultRepository';

const LONE = '\uD800';
const hasLoneSurrogate = (s: string) =>
  [...s].some((c) => c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff);

describe('wave25 safeFileName never emits a lone surrogate', () => {
  it('replaces lone surrogates like other unusable characters, keeps real pairs', () => {
    expect(safeFileName(`a${LONE}b`)).toBe('a b');
    expect(safeFileName('\uDC00x\uD83D')).toBe('x');
    expect(safeFileName(LONE)).toBe('Untitled');
    expect(safeFileName('a😀b')).toBe('a😀b');
    // a genuine replacement character in a title is not a surrogate
    expect(safeFileName('a�b')).toBe('a�b');
    expect(() => encodeURIComponent(safeFileName(`a${LONE}b`))).not.toThrow();
    expect(hasLoneSurrogate(safeFileName(`${LONE.repeat(80)}tail`, 120))).toBe(false);
  });
});

describe('wave25 a lone-surrogate reference is reserved, dot segments stay refused', () => {
  it('refuses references no scanned path can ever match', () => {
    expect(isReservedRef(`attachments/a${LONE}.png`)).toBe(true);
    expect(isReservedRef(`attachments/\uDC00.png`)).toBe(true);
    expect(isReservedRef('attachments/😀.png')).toBe(false);
    expect(isReservedRef('attachments/ok.png')).toBe(false);
  });

  it('dot and empty segments are refused through the one strip rule', () => {
    for (const ref of ['.', '..', './x.png', 'a/./b.png', 'a/../b.png', '...', 'a/.../b.png', '. .', 'a/ /b.png', 'a//b.png', '.morrow/x', 'a/.hidden/b.png'])
      expect(isReservedRef(ref), ref).toBe(true);
    expect(isReservedRef('.morrow-move-1-abcd1234/pic.png')).toBe(false);
    expect(isReservedRef('a/b.png')).toBe(false);
  });

  it('drive-letter refs are not refused here; bridges contain them', () => {
    // 'C:' is a legal folder name in a Unix vault, so the JS layer
    // must not refuse it; containment is the bridge's job (Rust
    // resolve_in rejects absolute/has_root and re-checks the
    // normalised join under the root; Node path.join never escapes,
    // unlike resolve). Windows drive-relative实机 remains unverified.
    expect(isReservedRef('C:/x.png')).toBe(false);
    expect(isReservedRef('C:x.png')).toBe(false);
    expect(path.win32.join('C:\\vault', 'D:\\x.png')).toBe('C:\\vault\\D:\\x.png');
    expect(path.win32.join('C:\\vault', 'C:/../x.png')).toBe('C:\\vault\\x.png');
    expect(path.posix.join('/vault', 'C:/x.png')).toBe('/vault/C:/x.png');
    expect(encodePathForUrl('C:/x.png')).toBe('C%3A/x.png');
  });
});

describe('wave25 pathKey is one key for canonically equivalent spellings', () => {
  it('İ plus a below-mark does not split from its reordered spelling', () => {
    // İ lowercases to i + U+0307; a following below-mark (ccc < 230)
    // must reorder before it under NFC, or the two spellings of the
    // same name key differently and load/layout fight over one file
    expect(pathKey('İ\u0316')).toBe(pathKey('i\u0316\u0307'));
    expect(pathKey('İ\u0327')).toBe(pathKey('i\u0327\u0307'));
    expect(pathKey('İ')).toBe(pathKey('i\u0307'));
    expect(pathKey(pathKey('İ\u0316'))).toBe(pathKey('İ\u0316'));
  });

  it('case-folding口径 is unchanged: ß/SS and ς/σ stay distinct', () => {
    expect(pathKey('ß')).not.toBe(pathKey('SS'));
    expect(pathKey('ς')).not.toBe(pathKey('σ'));
    expect(pathKey('ΟΣ')).toBe('ος');
    expect(pathKey('K')).toBe(pathKey('k'));
    expect(pathKey('Café')).toBe(pathKey('cafe\u0301'));
  });
});

describe('wave25 lone surrogates cannot crash site export or fileUrl', () => {
  it('a lone-surrogate asset reference is not registered and does not throw', () => {
    const page = newPageMeta({ id: 'home', parentId: null, title: `Home${LONE}`, order: 0 });
    const state: WorkspaceState = {
      pages: { home: page },
      docs: {
        home: {
          type: 'doc',
          content: [
            { type: 'image', attrs: { fileId: `attachments/a${LONE}.png`, alt: 'x' } },
            { type: 'image', attrs: { fileId: 'attachments/ok.png', alt: 'y' } },
          ],
        },
      },
    };
    const site = buildSite(state, { rootId: null, title: 'Site' });
    expect([...site.assets.keys()]).toEqual(['attachments/ok.png']);
    for (const file of site.files) expect(hasLoneSurrogate(file.path)).toBe(false);
  });

  it('repository fileUrl/getFile/deleteFiles refuse a lone-surrogate id', async () => {
    const vault = new MemoryVault({ 'Note.md': 'hi\n' });
    const repo = new VaultRepository(vault, () => 'id1');
    await repo.load();
    expect(repo.fileUrl(`attachments/a${LONE}.png`)).toBeNull();
    expect(await repo.getFile(`attachments/a${LONE}.png`)).toBeNull();
    await repo.deleteFiles([`attachments/a${LONE}.png`]);
    expect(vault.paths()).toContain('Note.md');
  });
});

describe('wave25 re-attack from other angles', () => {
  it('export uniquifying uses the same key: İ spellings do not both ship', () => {
    const used = new Set<string>();
    expect(uniqueName(safeFileName('İ\u0316'), used)).toBe(safeFileName('İ\u0316'));
    expect(uniqueName(safeFileName('i\u0316\u0307'), used)).toContain('2');
    const pages = {
      a: newPageMeta({ id: 'a', parentId: null, title: 'İ\u0316', order: 0 }),
      b: newPageMeta({ id: 'b', parentId: null, title: 'i\u0316\u0307', order: 1 }),
    };
    const { files } = workspaceMarkdownFiles({ pages, docs: {} });
    const keys = files.map((f) => pathKey(f.path));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('reserved stems and stranded names cannot hide behind a surrogate', () => {
    expect(safeFileName(`CON${LONE}`)).toBe('Untitled');
    expect(safeFileName(`C${LONE}ON`)).toBe('C ON');
    expect(isReservedRef(`.morrow-move-1-${LONE}/x.png`)).toBe(true);
    expect(isReservedRef('C:/.morrow/x.png')).toBe(true);
    expect(isReservedRef('\\\\\\\\srv\\\\share\\\\x.png')).toBe(true);
    expect(isReservedRef('//srv/share/x.png')).toBe(true);
  });

  it('pathKey stays idempotent and spelling-insensitive for other expansions', () => {
    for (const s of ['ᾈ\u0301', 'ǅ\u0327', 'K\u0327', 'İ\u0327\u0301', 'ι\u0301', 'ΐ\u0327', 'ﬀ\u0327']) {
      expect(pathKey(s), s).toBe(pathKey(s.normalize('NFD')));
      expect(pathKey(pathKey(s))).toBe(pathKey(s));
    }
  });
});
