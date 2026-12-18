// Wave 19 (kimi26): tags 100 and PropValue caps, the candidates wave18
// left for recon, plus the same-pattern sweep.
// Recon: the read side is uncapped (readTags, migrations tags,
// normalizeValue, readProperty text/multiSelect), but the command side
// sliced tags to 100 silently and validValue rejected arrays past 200
// and strings past 10_000. So a file with 150 tags lost 50 on the
// first tag edit (even removing one), the 101st tag added in the UI
// vanished, and a long text / wide multiSelect read from a file could
// never be re-set — editing it, or undo replaying whole properties
// through page.setFields, failed outright. Relation/files were the
// mirror image: readProperty sliced targets to 500 and takeProperties
// deleted the extra key, so the next save persisted the loss.
// favoriteOrder was the same shape in the sweep: noteFavorite saves
// uncapped, load sliced to 1000. Each test was red before its fix
// (guards marked).
import { describe, expect, it, vi } from 'vitest';
import { applyCommand } from '../core/commands';
import { emptyWorkspace } from '../core/model';
import type { PageMeta, PropDef, WorkspaceState } from '../core/model';
import { readTags } from '../core/vault/frontmatter';
import { readProperty, takeProperties, writeProperty } from '../core/vault/pageFile';

const saved: Array<{ order: string[] }> = [];
vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      readText: async () =>
        JSON.stringify({ order: Array.from({ length: 1500 }, (_, i) => `fav${i}`) }),
      apply: async (ops: Array<{ text: string }>) => {
        saved.push(JSON.parse(ops[0]!.text) as { order: string[] });
      },
    },
  },
}));

const tags = (count: number) => Array.from({ length: count }, (_, i) => `tag${i}`);

function stateWith(page: Partial<PageMeta>): WorkspaceState {
  const full = {
    id: 'p1',
    parentId: null,
    title: 'Page',
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags: [],
    properties: {},
    extra: {},
    database: null,
    cover: null,
    encrypted: false,
    ...page,
  } as PageMeta;
  return {
    ...emptyWorkspace(),
    pages: { p1: full },
    docs: { p1: { type: 'doc', content: [{ type: 'paragraph' }] } },
  };
}

describe('tags past 100 are not silently dropped', () => {
  it('guard: readTags already keeps 150 tags from a file', () => {
    expect(readTags(tags(150))).toHaveLength(150);
  });

  it('removing one tag from a 150-tag page keeps the other 149', () => {
    const state = stateWith({ tags: tags(150) });
    const result = applyCommand(state, {
      type: 'page.setTags',
      id: 'p1',
      tags: tags(150).slice(1),
      now: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1?.tags).toEqual(tags(150).slice(1));
  });

  it('the 101st tag added is kept', () => {
    const state = stateWith({ tags: tags(100) });
    const result = applyCommand(state, {
      type: 'page.setTags',
      id: 'p1',
      tags: [...tags(100), 'one-more'],
      now: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1?.tags).toHaveLength(101);
    expect(result.value.state.pages.p1?.tags[100]).toBe('one-more');
  });

  it('page.create keeps 150 tags', () => {
    const result = applyCommand(stateWith({}), {
      type: 'page.create',
      id: 'p2',
      parentId: null,
      now: 2,
      title: 'New',
      tags: tags(150),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p2?.tags).toHaveLength(150);
  });

  it('guard: invalid and duplicate tags are still filtered', () => {
    const state = stateWith({});
    const result = applyCommand(state, {
      type: 'page.setTags',
      id: 'p1',
      tags: ['ok', 'ok', '#also-ok', '123', 'has space!', ''],
      now: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1?.tags).toEqual(['ok', 'also-ok']);
  });
});

describe('property values past the old caps round-trip', () => {
  it('a text value past 10_000 chars can be set', () => {
    const long = 'x'.repeat(10_001);
    const result = applyCommand(stateWith({}), {
      type: 'page.setProperties',
      id: 'p1',
      values: { note: long },
      now: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1?.properties.note).toBe(long);
  });

  it('an array value past 200 entries can be set', () => {
    const wide = Array.from({ length: 250 }, (_, i) => `opt${i}`);
    const result = applyCommand(stateWith({}), {
      type: 'page.setProperties',
      id: 'p1',
      values: { picks: wide },
      now: 2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1?.properties.picks).toEqual(wide);
  });

  it('undo replay (setFields with whole properties) accepts values read from a file', () => {
    const properties = { note: 'y'.repeat(20_000), picks: Array.from({ length: 300 }, (_, i) => `o${i}`) };
    const result = applyCommand(stateWith({ properties }), {
      type: 'page.setFields',
      id: 'p1',
      properties,
      extra: {},
      now: 2,
    });
    expect(result.ok).toBe(true);
  });

  it('a wide multiSelect read from a file can be written back', () => {
    const prop: PropDef = { id: 'm1', name: 'Picks', type: 'multiSelect', options: [] };
    const names = Array.from({ length: 250 }, (_, i) => `Option ${i}`);
    let n = 0;
    const read = readProperty(prop, names, () => `opt${n++}`);
    expect(read.value).toHaveLength(250);
    const result = applyCommand(stateWith({}), {
      type: 'page.setProperties',
      id: 'p1',
      values: { m1: read.value as string[] },
      now: 2,
    });
    expect(result.ok).toBe(true);
    const withOptions = { ...prop, options: read.added };
    expect(writeProperty(withOptions, read.value as string[])).toEqual(names);
  });

  it('guard: non-plain values are still rejected', () => {
    for (const bad of [{ nested: true }, ['ok', 42], Number.NaN] as unknown[]) {
      const result = applyCommand(stateWith({}), {
        type: 'page.setProperties',
        id: 'p1',
        values: { note: bad as never },
        now: 2,
      });
      expect(result.ok).toBe(false);
    }
  });
});

describe('relation and files targets past 500 are kept whole', () => {
  it('readProperty keeps 600 relation targets', () => {
    const prop: PropDef = { id: 'r1', name: 'Links', type: 'relation', options: [] };
    const targets = Array.from({ length: 600 }, (_, i) => `[[Page ${i}]]`);
    const read = readProperty(prop, targets, () => 'x');
    expect(read.value).toHaveLength(600);
    expect((read.value as string[])[599]).toBe('Page 599');
  });

  it('takeProperties moves all 600 file targets, so saving writes them all back', () => {
    const prop: PropDef = { id: 'f1', name: 'Files', type: 'files', options: [] };
    const extra: Record<string, unknown> = {
      Files: Array.from({ length: 600 }, (_, i) => `[[file${i}.pdf]]`),
    };
    const properties: Record<string, string[]> = {};
    takeProperties({ properties: [prop], views: [] }, extra, properties, () => 'x');
    expect(properties.f1).toHaveLength(600);
    expect(extra).toEqual({});
    expect(writeProperty(prop, properties.f1)).toHaveLength(600);
  });
});

describe('sweep: favourite order past 1000', () => {
  it('loading 1500 kept favourites then adding one saves all 1501', async () => {
    const { noteFavorite } = await import('../app/favoriteOrder');
    await noteFavorite('brand-new', true);
    expect(saved.at(-1)?.order).toHaveLength(1501);
    expect(saved.at(-1)?.order[0]).toBe('brand-new');
    expect(saved.at(-1)?.order.at(-1)).toBe('fav1499');
  });
});
