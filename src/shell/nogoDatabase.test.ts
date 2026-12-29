// NO-GO 回收 0612 P0-1/P0-2 (kimi26): database reserved-name stamp
// overwrite + rollup cross-page leak. Attack first: a synced/handwritten
// database schema carrying `classification`/`synthetic` columns rewrote
// the row's own stamp on save (managed wins extra), and rollup() pulled
// values out of encrypted/trashed/unreadable rows into live pages and
// published HTML.
import { describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { formulaResult, setRelatedLookup, tableIntoDatabase } from '../core/database';
import { normalizeDatabase } from '../core/migrations';
import { newPageMeta } from '../core/model';
import type { DatabaseDef, PageMeta, PropDef, WorkspaceState } from '../core/model';
import { adoptRows, releaseRow } from '../core/properties';
import { composeFrontmatter, managedFrontmatter, reservedPropertyName } from '../core/vault/pageFile';
import type { WorkspaceSession } from '../storage/session';

const prop = (id: string, name: string): PropDef => ({ id, name, type: 'text', options: [] });
let seq = 0;
const newId = () => `id-${++seq}`;

describe('0612 P0-1 reserved property names cannot enter or write back', () => {
  it('normalizeDatabase renames reserved columns, keeping their values addressable', () => {
    const db = normalizeDatabase({
      properties: [
        { id: 'p1', name: 'classification', type: 'text', options: [] },
        { id: 'p2', name: 'Synthetic', type: 'text', options: [] },
        { id: 'p3', name: 'Tags', type: 'text', options: [] },
        { id: 'p4', name: 'Status', type: 'text', options: [] },
        { id: 'p5', name: 'classification 2', type: 'text', options: [] },
      ],
      views: [],
    });
    expect(db).not.toBeNull();
    for (const p of db!.properties) expect(reservedPropertyName(p.name)).toBe(false);
    expect(db!.properties.map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(new Set(db!.properties.map((p) => p.name.toLowerCase())).size).toBe(5);
  });

  it('managedFrontmatter never writes a reserved column over the row stamp', () => {
    const schema: DatabaseDef = {
      properties: [prop('p1', 'classification'), prop('p2', 'synthetic'), prop('p3', 'Status')],
      views: [],
    };
    const row = newPageMeta({
      id: 'r1',
      parentId: 'db',
      title: 'Row',
      properties: { p1: 'L0', p2: 'true', p3: 'open' },
      extra: { classification: 'L3' },
    });
    const front = composeFrontmatter(managedFrontmatter(row, 'Row', schema), row.extra, null);
    expect(front.classification).toBe('L3');
    expect(front.synthetic).toBeUndefined();
    expect(front.Status).toBe('open');
  });

  it('adoptRows refuses reserved addKeys and releaseRow does not materialise stamps', () => {
    const schema: DatabaseDef = { properties: [prop('p1', 'classification')], views: [] };
    const adopted = adoptRows(
      { properties: [], views: [] },
      [{ id: 'r1', properties: {}, extra: { classification: 'L0', Status: 'open' } }],
      newId,
      ['classification', 'Status'],
    );
    expect(adopted.database.properties.map((p) => p.name)).toEqual(['Status']);
    const released = releaseRow({ properties: { p1: 'L0' }, extra: {} }, schema);
    expect(released.classification).toBeUndefined();
  });

  it('tableIntoDatabase does not fill an existing reserved column from CSV', () => {
    const schema: DatabaseDef = { properties: [prop('p1', 'classification')], views: [] };
    const out = tableIntoDatabase(schema, ['Name', 'classification'], [['Row', 'L0']], newId);
    expect(out.rows[0]!.values.p1).toBeUndefined();
  });
});

describe('0612 P0-2 rollup lookup excludes concealed rows', () => {
  const secretDb = newPageMeta({
    id: 'secrets',
    parentId: null,
    title: 'Secrets',
    kind: 'database',
    database: { properties: [prop('secret', 'Secret')], views: [] },
  });
  const liveDb = newPageMeta({
    id: 'live',
    parentId: null,
    title: 'Live',
    kind: 'database',
    database: {
      properties: [
        { id: 'links', name: 'Links', type: 'relation', options: [], relation: 'secrets' },
        { id: 'roll', name: 'Roll', type: 'formula', options: [], formula: 'rollup("Links","Secret","list")' },
      ],
      views: [],
    },
  });
  const target = (id: string, fields: Partial<PageMeta>): PageMeta =>
    newPageMeta({
      id,
      parentId: 'secrets',
      title: 'Target',
      properties: { secret: 'SECRET-VALUE' },
      ...fields,
    });
  const live = newPageMeta({
    id: 'live-row',
    parentId: 'live',
    title: 'Live row',
    properties: { links: ['Target'] },
  });

  const roll = (pages: PageMeta[], unreadable: string[] = []): unknown => {
    const state: WorkspaceState = {
      pages: Object.fromEntries(pages.map((p) => [p.id, p])),
      docs: {},
    };
    setSession({
      getState: () => state,
      unreadable: new Set(unreadable),
    } as unknown as WorkspaceSession);
    try {
      return formulaResult(live, liveDb.database!.properties[1]!, liveDb.database!).value;
    } finally {
      setRelatedLookup(null);
    }
  };

  it('open target still rolls up (control)', () => {
    expect(roll([secretDb, liveDb, live, target('t1', {})])).toContain('SECRET-VALUE');
  });
  it('encrypted target does not roll up', () => {
    expect(roll([secretDb, liveDb, live, target('t1', { encrypted: true })])).not.toContain(
      'SECRET-VALUE',
    );
  });
  it('unreadable target does not roll up', () => {
    expect(roll([secretDb, liveDb, live, target('t1', {})], ['t1'])).not.toContain('SECRET-VALUE');
  });
  it('target under a trashed database does not roll up', () => {
    const trashedDb = { ...secretDb, trashedAt: 1 };
    expect(roll([trashedDb, liveDb, live, target('t1', {})])).not.toContain('SECRET-VALUE');
  });
  it('trashed target does not roll up', () => {
    expect(roll([secretDb, liveDb, live, target('t1', { trashedAt: 1 })])).not.toContain(
      'SECRET-VALUE',
    );
  });
});
