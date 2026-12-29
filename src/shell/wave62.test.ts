import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CustomEmojiModule from '../app/customEmoji';

// wave62: customEmoji same-name file collisions (candidate left by wave61, never attacked).
// Encoded promises in customEmoji.ts: one file each in .morrow/emoji named by the short
// name that calls it up; addCustomEmoji gives "a number after it when that name is taken".
// createFile is exists-fail-closed in Rust and memoryVault, so collisions cannot overwrite
// through that path — the attacks below aim at numbering/identity, not overwrite.

const store = vi.hoisted(() => new Map<string, Uint8Array | null>());

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async (folder: string) =>
        [...store.keys()]
          .filter((path) => path.startsWith(`${folder}/`))
          .map((path) => ({ path, size: store.get(path)?.length ?? 0, mtime: 1 })),
      readBytes: async (path: string) => store.get(path) ?? null,
      createFile: async (path: string, data: ArrayBuffer) => {
        if (store.has(path)) throw new Error('A file with that name already exists.');
        store.set(path, new Uint8Array(data));
      },
      apply: async (ops: Array<{ op: string; path: string }>) => {
        for (const op of ops) if (op.op === 'delete') store.delete(op.path);
      },
    },
  },
}));

(globalThis as { window?: unknown }).window ??= { dispatchEvent: () => true };

let mod: typeof CustomEmojiModule;

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (path: string) => new TextDecoder().decode(store.get(path) ?? new Uint8Array());
const png = (name: string, body = 'new') => new File([body], name, { type: 'image/png' });

beforeEach(async () => {
  store.clear();
  vi.resetModules();
  mod = await import('../app/customEmoji');
});

describe('wave62 customEmoji same-name collisions', () => {
  it('numbering a 32-char name stays reachable under its own name', async () => {
    const base = 'a'.repeat(32);
    store.set(`.morrow/emoji/${base}.png`, bytes('old'));
    const added = await mod.addCustomEmoji(png(`${base}.png`, 'second'));
    expect(added).not.toBeNull();
    expect(added!.name).not.toBe(base);
    expect(added!.name.length).toBeLessThanOrEqual(32);
    expect(mod.customEmoji(added!.name)?.path).toBe(added!.path);
    expect(text(`.morrow/emoji/${base}.png`)).toBe('old');
    // and a third one numbers again instead of colliding with the second
    const third = await mod.addCustomEmoji(png(`${base}.png`, 'third'));
    expect(third).not.toBeNull();
    expect(third!.name).not.toBe(added!.name);
    expect(mod.customEmoji(third!.name)?.path).toBe(third!.path);
  });

  it('a name taken on disk but unreadable still gets a number, original intact', async () => {
    store.set('.morrow/emoji/cat.png', null); // listed, readBytes fails: invisible to byName
    const added = await mod.addCustomEmoji(png('cat.png'));
    expect(added?.name).toBe('cat_2');
    expect(store.has('.morrow/emoji/cat.png')).toBe(true);
    expect(store.get('.morrow/emoji/cat.png')).toBeNull();
  });

  it('a name taken past the 500-file load cap still gets a number', async () => {
    for (let i = 0; i < 500; i++) store.set(`.morrow/emoji/filler${i}.png`, bytes('x'));
    store.set('.morrow/emoji/cat.png', bytes('old'));
    const added = await mod.addCustomEmoji(png('cat.png'));
    expect(added?.name).toBe('cat_2');
    expect(text('.morrow/emoji/cat.png')).toBe('old');
  });

  it('case/normalisation variants on disk count as taken even when unreadable', async () => {
    store.set('.morrow/emoji/My Cat.PNG', null);
    const added = await mod.addCustomEmoji(png('my_cat.png'));
    expect(added?.name).toBe('my_cat_2');
  });

  it('concurrent adds of one name both land, numbered, neither throws', async () => {
    const [one, two] = await Promise.all([
      mod.addCustomEmoji(png('cat.png', 'one')),
      mod.addCustomEmoji(png('cat.png', 'two')),
    ]);
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(one!.name).not.toBe(two!.name);
    expect([text(one!.path), text(two!.path)].sort()).toEqual(['one', 'two']);
  });

  it('removing one of two same-name files deletes the file picked, not the other', async () => {
    store.set('.morrow/emoji/cat.jpg', bytes('jpg'));
    store.set('.morrow/emoji/cat.png', bytes('png'));
    await mod.loadCustomEmoji(true);
    await mod.removeCustomEmoji('cat', '.morrow/emoji/cat.jpg');
    expect(store.has('.morrow/emoji/cat.jpg')).toBe(false);
    expect(text('.morrow/emoji/cat.png')).toBe('png');
  });

  it('re-attack: 31-char base, pre-taken truncated candidate, and the _10 width step', async () => {
    const base31 = 'c'.repeat(31);
    store.set(`.morrow/emoji/${base31}.png`, bytes('old'));
    store.set(`.morrow/emoji/${'c'.repeat(30)}_2.png`, bytes('squatter'));
    const added = await mod.addCustomEmoji(png(`${base31}.png`));
    expect(added?.name).toBe(`${'c'.repeat(30)}_3`);
    expect(mod.customEmoji(added!.name)?.path).toBe(added!.path);

    const base30 = 'd'.repeat(30);
    store.set(`.morrow/emoji/${base30}.png`, bytes('old'));
    for (let n = 2; n <= 9; n++) store.set(`.morrow/emoji/${base30}_${n}.png`, bytes('old'));
    const tenth = await mod.addCustomEmoji(png(`${base30}.png`));
    expect(tenth!.name.length).toBeLessThanOrEqual(32);
    expect(mod.customEmoji(tenth!.name)?.path).toBe(tenth!.path);
  });

  it('re-attack: triple concurrent add, normalisation-duplicate removal, non-picture files', async () => {
    const added = await Promise.all([
      mod.addCustomEmoji(png('cat.png', '1')),
      mod.addCustomEmoji(png('cat.png', '2')),
      mod.addCustomEmoji(png('cat.png', '3')),
    ]);
    expect(new Set(added.map((item) => item!.name)).size).toBe(3);

    store.set('.morrow/emoji/my cat.png', bytes('space'));
    store.set('.morrow/emoji/my_cat.jpg', bytes('underscore'));
    await mod.loadCustomEmoji(true);
    await mod.removeCustomEmoji('my_cat', '.morrow/emoji/my_cat.jpg');
    expect(store.has('.morrow/emoji/my_cat.jpg')).toBe(false);
    expect(text('.morrow/emoji/my cat.png')).toBe('space');

    store.set('.morrow/emoji/dog.bmp', bytes('bmp'));
    store.set('.morrow/emoji/notes.txt', bytes('txt'));
    expect((await mod.addCustomEmoji(png('dog.png')))?.name).toBe('dog');
    expect((await mod.addCustomEmoji(png('notes.png')))?.name).toBe('notes');
  });

  it('pins: visible same-name different extension / case variant already number away', async () => {
    store.set('.morrow/emoji/cat.jpg', bytes('old'));
    store.set('.morrow/emoji/My Dog.JPG', bytes('old'));
    expect((await mod.addCustomEmoji(png('cat.png')))?.name).toBe('cat_2');
    expect((await mod.addCustomEmoji(png('my_dog.png')))?.name).toBe('my_dog_2');
    expect(text('.morrow/emoji/cat.jpg')).toBe('old');
  });

  it('pins: wanted names cannot escape the emoji folder; 30-char numbering round-trips', async () => {
    const evil = await mod.addCustomEmoji(png('x.png'), '../../evil');
    expect(evil?.path).toBe('.morrow/emoji/evil.png');
    const base = 'b'.repeat(30);
    store.set(`.morrow/emoji/${base}.png`, bytes('old'));
    await mod.loadCustomEmoji(true);
    const added = await mod.addCustomEmoji(png(`${base}.png`));
    expect(added?.name).toBe(`${base}_2`);
    expect(mod.customEmoji(added!.name)?.path).toBe(added!.path);
  });
});
