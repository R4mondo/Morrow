// wave44 (kimi26): template paths read a source page the session
// cannot read. duplicatePage is guarded (session guard refuses an
// unreadable source), but saveAsTemplate copied a locked-in-session
// page's retained extra/row values/tags into a new plaintext
// template with an empty body, and applyTemplateTo /
// createFromTemplate / createRowFromTemplate / the daily template
// did the same from an unreadable template — applyTemplateTo even
// overwrote the target's doc with the empty fallback. Locked at
// load the same actions produced empty copies, so the outcome (and
// the leak) depended on the path, the wave42/43 parity defect.
import { describe, expect, it } from 'vitest';
import {
  applyTemplateTo,
  createFromTemplate,
  createRowFromTemplate,
  ensureToday,
  movePage,
  saveAsTemplate,
} from '../app/operations';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, PropDef } from '../core/model';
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

async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          // an unreadable page has no doc in the session, locked at
          // load or locked in-session alike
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

const secrets = () =>
  Object.values(getState().pages).filter((entry) => JSON.stringify(entry.extra).includes('Secret'));

describe('wave44 template paths refuse an unreadable source instead of copying its retained fields', () => {
  it('saveAsTemplate on a locked page makes no plaintext copy', async () => {
    await open(
      [container(), { ...page('acme', null, { Stage: 'SecretStage' }), tags: ['secret-tag'] }],
      ['acme'],
    );
    saveAsTemplate('acme');
    expect(Object.keys(getState().pages)).toEqual(['templates', 'acme']);
    expect(secrets().map((entry) => entry.id)).toEqual(['acme']);

    // guard: a readable page still saves as a template with its fields
    await open([container(), page('acme', null, { Stage: 'Open' })]);
    saveAsTemplate('acme');
    const copy = Object.values(getState().pages).find((entry) => entry.parentId === 'templates');
    expect(copy?.extra).toEqual({ Stage: 'Open' });
  });

  it('applyTemplateTo / createFromTemplate / createRowFromTemplate refuse an unreadable template', async () => {
    const status: PropDef = { id: 'status', name: 'Status', type: 'select', options: [] };
    const clients = newPageMeta({
      id: 'clients',
      parentId: null,
      title: 'clients',
      kind: 'database',
      database: { properties: [status], views: [] },
    });
    await open(
      [
        container(),
        clients,
        page('target', null),
        { ...page('tpl', 'templates', { Stage: 'SecretStage' }), tags: ['x'] },
      ],
      ['tpl'],
    );
    expect(applyTemplateTo('target', 'tpl')).toBe(false);
    // the target keeps its own doc; the empty fallback must not land
    expect(getState().docs.target).toEqual(body('target'));
    expect(getState().pages.target!.extra).toEqual({});
    expect(createFromTemplate('tpl', null)).toBeNull();
    expect(createRowFromTemplate('clients', 'tpl')).toBeNull();
    expect(Object.keys(getState().pages).sort()).toEqual(['clients', 'target', 'templates', 'tpl']);
    expect(secrets().map((entry) => entry.id)).toEqual(['tpl']);

    // guard: a readable template still applies and creates
    await open([container(), page('target', null), page('tpl', 'templates', { Stage: 'Open' })]);
    expect(applyTemplateTo('target', 'tpl')).toBe(true);
    expect(getState().pages.target!.extra).toEqual({ Stage: 'Open' });

    // a row cannot be made in a database that cannot be read either:
    // options the template teaches it would dangle (wave43 (3) shape)
    await open([container(), clients, page('tpl', 'templates', { Status: 'NewStage' })], ['clients']);
    expect(createRowFromTemplate('clients', 'tpl')).toBeNull();
    expect(Object.keys(getState().pages).sort()).toEqual(['clients', 'templates', 'tpl']);
  });

  it('an unreadable daily template yields a plain daily note, no carried fields', async () => {
    await open(
      [
        container(),
        { ...page('tpl', 'templates', { Mood: 'SecretMood' }), title: 'Daily note', tags: ['x'] },
      ],
      ['tpl'],
    );
    const id = ensureToday(new Date(2026, 11, 19));
    expect(id).not.toBeNull();
    expect(getState().pages[id!]!.extra).toEqual({});
    expect(getState().pages[id!]!.tags).toEqual([]);
    expect(secrets().map((entry) => entry.id)).toEqual(['tpl']);
  });

  it('wave43 uncertain (2) pinned: a readable row leaving an unreadable source database keeps its values', async () => {
    // source unreadable at load: kind/database never parsed, the
    // row's values sit in extra and move out untouched
    await open([page('clients', null), page('acme', 'clients', { Stage: 'Open' })], ['clients']);
    expect(movePage('acme', null)).toBe(true);
    expect(getState().pages.acme!.extra).toEqual({ Stage: 'Open' });

    // source corrupted in-session: stale schema retained, releaseRow
    // writes the held values back under their names
    const status: PropDef = {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [{ id: 'o1', name: 'Open', color: 'gray' }],
    };
    const clients = newPageMeta({
      id: 'clients',
      parentId: null,
      title: 'clients',
      kind: 'database',
      database: { properties: [status], views: [] },
    });
    await open([clients, { ...page('acme', 'clients'), properties: { status: 'o1' } }], ['clients']);
    expect(movePage('acme', null)).toBe(true);
    expect(getState().pages.acme!.extra).toEqual({ Status: 'Open' });
    expect(getState().pages.acme!.properties).toEqual({});
  });
});
