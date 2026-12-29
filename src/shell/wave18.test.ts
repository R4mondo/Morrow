// Wave 18 (kimi26): the view-config caps wave17 left for recon.
// Creation is uncapped everywhere below (dashboard add-widget, column
// drag order, per-column widths/totals, group order/hide/fold over
// uncapped select options, notifyWhen text, prop/view/option rename),
// but normalizeDatabase sliced on every database.set and every reload,
// so the overflow was silently dropped and the next save persisted
// the loss. Name truncation at 200 is worse than cosmetic: a prop
// name is the row frontmatter key, so a truncated name no longer
// matches the key in the file (value stranded in extra, a second
// truncated key written beside it), and two props differing only
// past char 200 collide onto one key. Each test was red before its
// fix (guards marked).
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { normalizeDatabase } from '../core/migrations';
import { emptyWorkspace } from '../core/model';
import type { PageMeta, PropDef, WorkspaceState } from '../core/model';
import { adoptRows } from '../core/properties';
import { readProperty, takeProperties, writeProperty } from '../core/vault/pageFile';

const ids = (count: number, prefix = 'p') => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

const rawDb = (view: Record<string, unknown>, properties: unknown[] = []) => ({
  properties,
  views: [{ id: 'v1', name: 'Table', type: 'table', filters: [], sorts: [], hidden: [], ...view }],
});

describe('view config past the old caps survives normalize', () => {
  it('the 41st dashboard widget (add is uncapped) is not sliced away', () => {
    const widgets = ids(45, 'w').map((id) => ({ id, kind: 'count', prop: null }));
    const db = normalizeDatabase(rawDb({ type: 'dashboard', widgets }));
    expect(db?.views[0]?.widgets).toHaveLength(45);
    expect(db?.views[0]?.widgets?.[44]?.id).toBe('w44');
  });

  it('a widget title past 80 chars is kept whole', () => {
    const title = 't'.repeat(120);
    const db = normalizeDatabase(
      rawDb({ type: 'dashboard', widgets: [{ id: 'w1', kind: 'count', prop: null, title }] }),
    );
    expect(db?.views[0]?.widgets?.[0]?.title).toBe(title);
  });

  it('column order past 200 columns is kept', () => {
    const columns = ids(250);
    const db = normalizeDatabase(rawDb({ columns }));
    expect(db?.views[0]?.columns).toEqual(columns);
  });

  it('group order, hidden and collapsed past 200 groups are kept', () => {
    const keys = ids(250, 'g');
    const db = normalizeDatabase(rawDb({ groupOrder: keys, hiddenGroups: keys, collapsedGroups: keys }));
    expect(db?.views[0]?.groupOrder).toEqual(keys);
    expect(db?.views[0]?.hiddenGroups).toEqual(keys);
    expect(db?.views[0]?.collapsedGroups).toEqual(keys);
  });

  it('totals and widths past 200 columns are kept', () => {
    const totals = Object.fromEntries(ids(250).map((id) => [id, 'count']));
    const widths = Object.fromEntries(ids(250).map((id, i) => [id, 100 + i]));
    const db = normalizeDatabase(rawDb({ totals, widths }));
    expect(Object.keys(db?.views[0]?.totals ?? {})).toHaveLength(250);
    expect(db?.views[0]?.totals?.p249).toBe('count');
    expect(Object.keys(db?.views[0]?.widths ?? {})).toHaveLength(250);
    expect(db?.views[0]?.widths?.p249).toBe(349);
  });

  it('notifyWhen past 100 chars is kept, so the alert can still match', () => {
    const notifyWhen = 'Overdue '.repeat(20).trim();
    const db = normalizeDatabase(
      rawDb({}, [{ id: 'f1', name: 'Due', type: 'formula', options: [], notify: true, notifyWhen }]),
    );
    expect(db?.properties[0]?.notifyWhen).toBe(notifyWhen);
  });

  it('guard: invalid widgets, unknown totals and width clamps still apply', () => {
    const db = normalizeDatabase(
      rawDb({
        type: 'dashboard',
        widgets: [
          { id: 'w1', kind: 'count', prop: null },
          { id: 'bad id!', kind: 'count', prop: null },
          { id: 'w2', kind: 'nope', prop: null },
        ],
        totals: { p1: 'count', p2: 'bogus' },
        widths: { p1: 10, p2: 99_999 },
      }),
    );
    expect(db?.views[0]?.widgets?.map((w) => w.id)).toEqual(['w1']);
    expect(db?.views[0]?.totals).toEqual({ p1: 'count' });
    expect(db?.views[0]?.widths).toEqual({ p1: 80, p2: 1200 });
  });
});

describe('names past 200 chars do not misalign frontmatter keys', () => {
  const long = 'Clause '.repeat(40).trim(); // 279 chars

  it('prop, view and option names are kept whole', () => {
    const db = normalizeDatabase({
      properties: [
        {
          id: 'p1',
          name: long,
          type: 'select',
          options: [{ id: 'o1', name: long, color: 'gray' }],
        },
      ],
      views: [{ id: 'v1', name: long, type: 'table', filters: [], sorts: [], hidden: [] }],
    });
    expect(db?.properties[0]?.name).toBe(long);
    expect(db?.properties[0]?.options[0]?.name).toBe(long);
    expect(db?.views[0]?.name).toBe(long);
  });

  it('a row value under the full prop name is taken, not stranded in extra', () => {
    const db = normalizeDatabase(rawDb({}, [{ id: 'p1', name: long, type: 'text', options: [] }]))!;
    const extra: Record<string, unknown> = { [long]: 'kept' };
    const properties: Record<string, string> = {};
    takeProperties(db, extra, properties, () => 'o1');
    expect(properties.p1).toBe('kept');
    expect(extra).toEqual({});
  });

  it('two props differing only past char 200 keep separate keys', () => {
    const a = `${'x'.repeat(210)} alpha`;
    const b = `${'x'.repeat(210)} beta`;
    const db = normalizeDatabase(
      rawDb({}, [
        { id: 'p1', name: a, type: 'text', options: [] },
        { id: 'p2', name: b, type: 'text', options: [] },
      ]),
    )!;
    const extra: Record<string, unknown> = { [a]: 'A', [b]: 'B' };
    const properties: Record<string, string> = {};
    takeProperties(db, extra, properties, () => 'o1');
    expect(properties).toEqual({ p1: 'A', p2: 'B' });
    expect(extra).toEqual({});
  });

  it('adopting a long frontmatter key names the column with the whole key', () => {
    const adopted = adoptRows(
      { properties: [], views: [] },
      [{ id: 'r1', properties: {}, extra: { [long]: 'kept' } }],
      () => 'p1',
      [long],
    );
    expect(adopted.database.properties[0]?.name).toBe(long);
    expect(adopted.rows[0]?.properties.p1).toBe('kept');
    expect(adopted.rows[0]?.extra).toEqual({});
  });

  it('a long select value round-trips through its option name', () => {
    const prop: PropDef = { id: 'p1', name: 'Status', type: 'select', options: [] };
    const read = readProperty(prop, long, () => 'o1');
    expect(read.added[0]?.name).toBe(long);
    const withOption = { ...prop, options: read.added };
    expect(writeProperty(withOption, read.value)).toBe(long);
    // and reading the written value back finds the same option, no duplicate
    const again = readProperty(withOption, long, () => 'o2');
    expect(again.value).toBe('o1');
    expect(again.added).toEqual([]);
  });
});

describe('fresh angle: the title column name read from a file', () => {
  it('a titleName past 200 chars is kept whole on read', () => {
    const titleName = 'Matter '.repeat(40).trim();
    const db = normalizeDatabase({ ...rawDb({}), titleName });
    expect(db?.titleName).toBe(titleName);
  });
});

describe('database.set does not drop the overflow on an unrelated edit', () => {
  it('adding widget 41 then editing the view keeps all 41', () => {
    const widgets = ids(41, 'w').map((id) => ({ id, kind: 'count' as const, prop: null }));
    const page = {
      id: 'db1',
      parentId: null,
      title: 'DB',
      icon: null,
      kind: 'database',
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
      database: {
        properties: [],
        views: [
          {
            id: 'v1',
            name: 'Dash',
            type: 'dashboard',
            filters: [],
            sorts: [],
            groupBy: null,
            dateProp: null,
            hidden: [],
            widgets,
          },
        ],
      },
      cover: null,
      encrypted: false,
    } as unknown as PageMeta;
    const state: WorkspaceState = {
      ...emptyWorkspace(),
      pages: { db1: page },
      docs: { db1: { type: 'doc', content: [{ type: 'paragraph' }] } },
    };
    const result = applyCommand(state, {
      type: 'database.set',
      id: 'db1',
      now: 2,
      database: page.database!,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.db1?.database?.views[0]?.widgets).toHaveLength(41);
  });
});
