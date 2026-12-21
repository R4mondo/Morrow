// S6 (kimi26): template paths and database row rendering must not
// turn an encrypted page into plaintext. Wave44 refused an
// unreadable (locked) source; an unlocked encrypted page still
// saved as a plaintext template, and an encrypted template still
// copied into plain pages/rows/daily notes. A locked row's
// retained title/values also rendered in every database view
// (embedded included), and view filters could oracle its values.
import { describe, expect, it } from 'vitest';
import {
  applyTemplateTo,
  createFromTemplate,
  createRowFromTemplate,
  ensureToday,
  saveAsTemplate,
} from '../app/operations';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { concealLockedRows, visibleRows } from '../core/database';
import { newPageMeta } from '../core/model';
import type { DatabaseDef, DocNode, PageId, PageMeta, PropDef, ViewDef } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const body = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, parentId: PageId | null, extra: Record<string, unknown> = {}) =>
  newPageMeta({ id, parentId, title: id, extra });
const container = () =>
  newPageMeta({ id: 'templates', parentId: null, title: 'Templates', kind: 'templates' });
const encrypted = (meta: PageMeta): PageMeta => ({ ...meta, encrypted: true });

async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(
            pages
              .filter((entry) => !unreadable.includes(entry.id))
              .map((entry) => [entry.id, body(entry.id)]),
          ),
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

describe('S6 template paths refuse an encrypted source, unlocked or not', () => {
  it('saveAsTemplate on an unlocked encrypted page makes no plaintext copy', async () => {
    await open([
      container(),
      { ...encrypted(page('acme', null, { Stage: 'SecretStage' })), tags: ['secret-tag'] },
    ]);
    saveAsTemplate('acme');
    expect(Object.keys(getState().pages)).toEqual(['templates', 'acme']);
  });

  it('apply/create/row from an unlocked encrypted template refuse', async () => {
    const status: PropDef = { id: 'status', name: 'Status', type: 'select', options: [] };
    const clients = newPageMeta({
      id: 'clients',
      parentId: null,
      title: 'clients',
      kind: 'database',
      database: { properties: [status], views: [] },
    });
    await open([
      container(),
      clients,
      page('target', null),
      { ...encrypted(page('tpl', 'templates', { Stage: 'SecretStage' })), tags: ['x'] },
    ]);
    expect(applyTemplateTo('target', 'tpl')).toBe(false);
    expect(getState().docs.target).toEqual(body('target'));
    expect(getState().pages.target!.extra).toEqual({});
    expect(createFromTemplate('tpl', null)).toBeNull();
    expect(createRowFromTemplate('clients', 'tpl')).toBeNull();
    expect(Object.keys(getState().pages).sort()).toEqual(['clients', 'target', 'templates', 'tpl']);
  });

  it('an encrypted daily template yields a plain daily note', async () => {
    await open([
      container(),
      {
        ...encrypted(page('tpl', 'templates', { Mood: 'SecretMood' })),
        title: 'Daily note',
        tags: ['x'],
      },
    ]);
    const id = ensureToday(new Date());
    expect(id).not.toBeNull();
    const note = getState().pages[id!]!;
    expect(note.extra).toEqual({});
    expect(note.tags).toEqual([]);
    expect(JSON.stringify(getState().docs[id!] ?? {})).not.toContain('tpl');
  });
});

describe('S6 locked rows render concealed in database views', () => {
  const status: PropDef = { id: 'status', name: 'Status', type: 'text', options: [] };
  const database: DatabaseDef = { properties: [status], views: [] };
  const lockedRow = (): PageMeta => ({
    ...encrypted(page('row', 'db', { Note: 'SecretNote' })),
    title: 'Secret Client',
    tags: ['secret-tag'],
    icon: '🔒',
    cover: 'attachments/secret.png',
    properties: { status: 'SecretStage' },
  });

  it('masks title, values, extra, tags, icon and cover; identity and order stay', () => {
    const openRow = { ...page('open', 'db'), properties: { status: 'Open' } };
    const [masked, untouched] = concealLockedRows([lockedRow(), openRow], new Set(['row']));
    expect(masked!.id).toBe('row');
    expect(masked!.title).toBe('');
    expect(masked!.properties).toEqual({});
    expect(masked!.extra).toEqual({});
    expect(masked!.tags).toEqual([]);
    expect(masked!.icon).toBeNull();
    expect(masked!.cover).toBeNull();
    expect(untouched).toBe(openRow);
  });

  it('an unlocked encrypted row (not in the unreadable set) renders normally', () => {
    const row = lockedRow();
    expect(concealLockedRows([row], new Set())[0]).toBe(row);
  });

  it('view filters cannot oracle a locked row value', () => {
    const view = {
      id: 'v',
      name: 'Table',
      type: 'table',
      filters: [{ prop: 'status', op: 'is', value: 'SecretStage' }],
      sorts: [],
      hidden: [],
    } as unknown as ViewDef;
    const rows = concealLockedRows([lockedRow()], new Set(['row']));
    expect(visibleRows(rows, view, database)).toEqual([]);
  });
});
