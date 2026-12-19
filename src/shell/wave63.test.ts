import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COLORS } from '../core/model';
import type * as TagsModule from '../core/tags';
import type * as TagColorsModule from '../app/tagColors';

// wave63: tag/option colour names that collide with Object.prototype members
// (tagColors.ts + core/tags.ts, never attacked before; grep of wave ledgers
// shows no tagColors/readingPlace/mathExport target). Encoded promise: the
// same name has the same colour everywhere, picked colours are kept for the
// whole vault in .morrow/tag-colors.json, a name without one gets one from
// its name. #constructor / #toString / #__proto__ are all legal inline tags
// (INLINE_TAG allows letters and underscores) and legal select options.

const disk = vi.hoisted(() => ({ text: null as string | null, writes: [] as string[] }));

vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      readText: async () => disk.text,
      apply: async (ops: Array<{ op: string; path: string; text?: string }>) => {
        for (const op of ops)
          if (op.op === 'write' && op.path === '.morrow/tag-colors.json') {
            disk.text = op.text ?? null;
            disk.writes.push(op.text ?? '');
          }
      },
    },
  },
}));

(globalThis as { window?: unknown }).window ??= { dispatchEvent: () => true };

let tags: typeof TagsModule;
let colors: typeof TagColorsModule;

beforeEach(async () => {
  disk.text = null;
  disk.writes = [];
  vi.resetModules();
  tags = await import('../core/tags');
  colors = await import('../app/tagColors');
});

describe('wave63 tag colour prototype-key names', () => {
  it('a prototype-member name with no picked colour gets its automatic colour', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__']) {
      expect(COLORS).toContain(tags.tagColor(name));
      expect(tags.tagColor(name)).toBe(tags.autoTagColor(name));
      expect(tags.tagClass(name)).toBe(`tag-${tags.autoTagColor(name)}`);
    }
  });

  it('picking a colour for __proto__ persists it and reads it back', async () => {
    await colors.setTagColor('__proto__', 'red');
    expect(tags.tagColor('__proto__')).toBe('red');
    expect(tags.tagClass('__proto__')).toBe('tag-red tag-picked');
    expect(JSON.parse(disk.text!).colors).toEqual({ ['__proto__']: 'red' });
    // a fresh load from the written file keeps it
    vi.resetModules();
    tags = await import('../core/tags');
    colors = await import('../app/tagColors');
    await colors.loadTagColors();
    expect(tags.tagColor('__proto__')).toBe('red');
  });

  it('picking then clearing constructor returns to the automatic colour', async () => {
    await colors.setTagColor('Constructor', 'blue');
    expect(tags.tagColor('constructor')).toBe('blue');
    await colors.setTagColor('constructor', null);
    expect(tags.tagColor('constructor')).toBe(tags.autoTagColor('constructor'));
    expect(JSON.parse(disk.text!).colors).toEqual({});
  });

  it('a colours file carrying prototype-member keys loads them as data', async () => {
    disk.text = JSON.stringify({ colors: { ['__proto__']: 'pink', constructor: 'green', cat: 'red' } });
    await colors.loadTagColors();
    expect(tags.tagColor('__proto__')).toBe('pink');
    expect(tags.tagColor('constructor')).toBe('green');
    expect(tags.tagColor('cat')).toBe('red');
    // and picking another colour does not drop them from the file
    await colors.setTagColor('dog', 'yellow');
    expect(JSON.parse(disk.text!).colors).toEqual({
      ['__proto__']: 'pink',
      constructor: 'green',
      cat: 'red',
      dog: 'yellow',
    });
  });

  it('clearing __proto__ returns to automatic and pollutes nothing', async () => {
    await colors.setTagColor('__proto__', 'red');
    await colors.setTagColor('__proto__', null);
    expect(tags.tagColor('__proto__')).toBe(tags.autoTagColor('__proto__'));
    expect(JSON.parse(disk.text!).colors).toEqual({});
    expect(({} as Record<string, unknown>)['red']).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it('case-variant keys in the file collapse to one lowercase name, bad colours are dropped', async () => {
    disk.text = JSON.stringify({ colors: { Cat: 'red', CAT: 'blue', dog: 'not-a-colour', fish: 7 } });
    await colors.loadTagColors();
    expect(tags.tagColor('cat')).toBe('blue');
    expect(tags.tagColor('dog')).toBe(tags.autoTagColor('dog'));
    expect(tags.tagColor('fish')).toBe(tags.autoTagColor('fish'));
  });

  it('a picked colour does not flow down to sub-tags, spaces in option names work', async () => {
    await colors.setTagColor('constructor', 'blue');
    await colors.setTagColor('my option', 'pink');
    expect(tags.tagColor('constructor/sub')).toBe(tags.autoTagColor('constructor/sub'));
    expect(tags.tagColor('My Option')).toBe('pink');
  });

  it('setPickedTagColors treats a plain object as data, not as a prototype chain', () => {
    tags.setPickedTagColors({ cat: 'red' });
    expect(tags.tagColor('cat')).toBe('red');
    expect(tags.tagColor('toString')).toBe(tags.autoTagColor('toString'));
    expect(tags.tagClass('__proto__')).toBe(`tag-${tags.autoTagColor('__proto__')}`);
  });
});
