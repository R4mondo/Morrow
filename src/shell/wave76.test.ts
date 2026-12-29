// wave76 (kimi26): PropertySettings changeType built its own runAll
// batch from every row, bypassing updateDatabase's wave42 choke
// point — a locked-in-session row's retained value taught the
// shared schema new select options, and its page.setProperties
// poisoned the batch so the schema change and every readable row's
// conversion were refused whole, even on paths that teach nothing
// (text to number, select to multiSelect). The delegate now filters
// unreadable rows once and shares that set between the options
// source and the command targets; the locked row keeps its old
// value in place, the wave42 rule.
import { describe, expect, it } from 'vitest';
import { changePropType } from '../app/components/database/data';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropDef, PropValue } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const clients = (properties: PropDef[] = []) =>
  newPageMeta({
    id: 'clients',
    parentId: null,
    title: 'Clients',
    kind: 'database',
    database: { properties, views: [] },
  });
const row = (id: string, title: string, properties: Record<string, PropValue> = {}) =>
  newPageMeta({ id, parentId: 'clients', title, properties });

async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((page) => [page.id, emptyDoc()])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: () => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}

const prop = () => getState().pages.clients!.database!.properties[0]!;
const value = (id: string) => getState().pages[id]!.properties.status;
const text: PropDef = { id: 'status', name: 'Status', type: 'text', options: [] };

describe('wave76 changePropType skips unreadable rows for options and commands alike', () => {
  it('A1: a locked row retained value does not teach the schema options', async () => {
    await open(
      [
        clients([text]),
        row('acme', 'Acme', { status: 'SecretStage' }),
        row('globex', 'Globex', { status: 'Open' }),
      ],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'select')).toBe(true);
    expect(prop().type).toBe('select');
    expect(prop().options.map((option) => option.name)).toEqual(['Open']);
    expect(value('globex')).toBe(prop().options[0]!.id);
    expect(value('acme')).toBe('SecretStage');
  });

  it('A2: a locked row does not poison a non-teaching conversion', async () => {
    await open(
      [clients([text]), row('acme', 'Acme', { status: '99' }), row('globex', 'Globex', { status: '42' })],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'number')).toBe(true);
    expect(prop().type).toBe('number');
    expect(value('globex')).toBe(42);
    expect(value('acme')).toBe('99');
  });

  it('A3: select to multiSelect keeps options and is not poisoned', async () => {
    const select: PropDef = {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'o1', name: 'Open', color: 'gray' },
        { id: 'o2', name: 'SecretStage', color: 'gray' },
      ],
    };
    await open(
      [clients([select]), row('acme', 'Acme', { status: 'o2' }), row('globex', 'Globex', { status: 'o1' })],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'multiSelect')).toBe(true);
    expect(prop().type).toBe('multiSelect');
    expect(prop().options.map((option) => option.id)).toEqual(['o1', 'o2']);
    expect(value('globex')).toEqual(['o1']);
    expect(value('acme')).toBe('o2');
  });

  it('A4: every row locked, the schema change still lands with no options learned', async () => {
    await open([clients([text]), row('acme', 'Acme', { status: 'SecretStage' })], ['acme']);
    expect(changePropType('clients', 'status', 'select')).toBe(true);
    expect(prop().type).toBe('select');
    expect(prop().options).toEqual([]);
    expect(value('acme')).toBe('SecretStage');
  });

  it('A5: an unlocked encrypted row teaches and converts like any other', async () => {
    await open([clients([text]), { ...row('acme', 'Acme', { status: 'Open' }), encrypted: true }]);
    expect(changePropType('clients', 'status', 'select')).toBe(true);
    expect(prop().options.map((option) => option.name)).toEqual(['Open']);
    expect(value('acme')).toBe(prop().options[0]!.id);
  });

  it('A6: the database itself unreadable refuses the whole step', async () => {
    await open([clients([text]), row('acme', 'Acme', { status: 'Open' })], ['clients']);
    expect(changePropType('clients', 'status', 'select')).toBe(false);
    expect(prop().type).toBe('text');
    expect(prop().options).toEqual([]);
    expect(value('acme')).toBe('Open');
  });
});

describe('wave76 re-attack: same-value, multiSelect, clearing, no-op and empty rows', () => {
  it('B1: a value both rows hold is learned once, from the readable row', async () => {
    await open(
      [clients([text]), row('acme', 'Acme', { status: 'Open' }), row('globex', 'Globex', { status: 'Open' })],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'select')).toBe(true);
    expect(prop().options.map((option) => option.name)).toEqual(['Open']);
    expect(value('globex')).toBe(prop().options[0]!.id);
    expect(value('acme')).toBe('Open');
  });

  it('B2: text to multiSelect learns nothing from a locked row', async () => {
    await open(
      [
        clients([text]),
        row('acme', 'Acme', { status: 'SecretStage' }),
        row('globex', 'Globex', { status: 'Open' }),
      ],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'multiSelect')).toBe(true);
    expect(prop().options.map((option) => option.name)).toEqual(['Open']);
    expect(value('globex')).toEqual([prop().options[0]!.id]);
    expect(value('acme')).toBe('SecretStage');
  });

  it('B3: select to text clears options and is not poisoned', async () => {
    const select: PropDef = {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'o1', name: 'Open', color: 'gray' },
        { id: 'o2', name: 'SecretStage', color: 'gray' },
      ],
    };
    await open(
      [clients([select]), row('acme', 'Acme', { status: 'o2' }), row('globex', 'Globex', { status: 'o1' })],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'text')).toBe(true);
    expect(prop().type).toBe('text');
    expect(prop().options).toEqual([]);
    expect(value('globex')).toBe('Open');
    expect(value('acme')).toBe('o2');
  });

  it('B4: changing to the current type is a no-op even with a locked row present', async () => {
    await open(
      [
        clients([text]),
        row('acme', 'Acme', { status: 'SecretStage' }),
        row('globex', 'Globex', { status: 'Open' }),
      ],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'text')).toBe(true);
    expect(prop().type).toBe('text');
    expect(value('globex')).toBe('Open');
    expect(value('acme')).toBe('SecretStage');
  });

  it('B5: empty and missing values neither crash nor poison', async () => {
    await open(
      [
        clients([text]),
        row('acme', 'Acme'),
        row('globex', 'Globex', { status: null }),
        row('initech', 'Initech', { status: 'Open' }),
      ],
      ['acme'],
    );
    expect(changePropType('clients', 'status', 'select')).toBe(true);
    expect(prop().options.map((option) => option.name)).toEqual(['Open']);
    expect(value('globex') ?? null).toBeNull();
    expect(value('initech')).toBe(prop().options[0]!.id);
    expect(value('acme')).toBeUndefined();
  });
});
