// wave58 (kimi26): assistant/MCP property-write trigger surface (the
// face wave57 left). Attack first, strong policy — no retained class
// leaks values, bypasses a guard, or writes properties through either
// tool surface: 4 red, 1 green. Adjudicated by the wave49 definite
// criterion, three reds are encoded policies leaking one class and
// are fixed; the rest is pinned as registered.
//
// Definite, fixed: (1) MCP create/edit content was written verbatim,
// so under an empty managed frontmatter block a leading --- block
// became the file's real frontmatter on reload — Status landed as a
// database property (materialised, no automation: arrival, wave57),
// kind/tags/classification as managed fields, a non-map block would
// brick the page unreadable. The assistant has stripped whole-body
// frontmatter all along; MCP now does the same. (2) Assistant
// proposals guarded at propose time only: a parent/target locking
// before approval was created into / edited anyway (the session
// guard never checks a create's parent, and encrypted-but-unlocked
// passes setDoc/trash). Apply now re-guards. (3) MCP listPages fell
// back to the root for an unknown/trashed parent, listing the top
// level where every other tool refuses; it now refuses.
//
// Green already (encoded): neither surface has a property tool;
// assistant create-in-database strips frontmatter so no status and
// no automation; trashed rows refuse on both; encrypted-but-unlocked
// refuses the assistant (stricter than the UI, wave42 parity is for
// deliberate UI edits); append content lands mid-body, never as
// frontmatter; locked row values/extra never print.
//
// Red but unencoded (registered, not fixed): locked/unreadable rows
// are named with a locked marker in read_page row lists and
// list_pages (sidebar-style existence, no values), including listing
// into a locked parent; a readable row in an unreadable database
// still reads its own values under the retained schema (wave57
// retained-definition family); archived rows/pages stay addressable
// and editable on both surfaces with no automation firing (archived
// is not trashed); MCP content may still plant tracked-revision
// markup the assistant refuses (wave9) — whether the external MCP
// client gets the same refusal is the owner's call.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TODAY } from '../core/automations';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DatabaseDef, PageMeta } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { runTool, TOOL_SPECS } from '../app/assistant/tools';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { McpVaultManager } from '../mcp/vault';

const database: DatabaseDef = {
  properties: [
    {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'open', name: 'Open', color: 'gray' },
        { id: 'done', name: 'Done', color: 'green' },
      ],
    },
    { id: 'finished', name: 'Finished on', type: 'date', options: [] },
  ],
  views: [],
  automations: [
    { id: 'a', when: { prop: 'status', value: 'done' }, then: { prop: 'finished', value: TODAY } },
  ],
};
const db = (fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id: 'tasks', parentId: null, title: 'Tasks', kind: 'database', database, ...fields });
const row = (id: string, fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: 'tasks', title: id, ...fields });

async function open(pages: PageMeta[], unreadable: string[] = []) {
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
const call = (name: string, input: Record<string, unknown>) =>
  runTool({ id: 't', name, input }, { remote: false, history: [] });
const content = (name: string, input: Record<string, unknown>) => {
  const outcome = call(name, input);
  return outcome.kind === 'result' ? outcome.content : JSON.stringify(outcome.proposal.after);
};

describe('wave58 assistant property-write attacks', () => {
  it('no property tool; locked rows leak no values via read/list; archived edit fires nothing', async () => {
    await open(
      [
        db(),
        row('locked', { encrypted: true, properties: { status: 'done' }, extra: { Secret: '888058' } }),
        row('arch', { archivedAt: 5, properties: { status: 'open' } }),
        row('trash', { trashedAt: 5, properties: { status: 'open' } }),
        row('vault', { encrypted: true, properties: { status: 'open' } }),
      ],
      ['locked'],
    );
    expect(TOOL_SPECS.map((tool) => tool.name)).not.toContain('set_properties');
    const readDb = content('read_page', { page: 'tasks' });
    expect(readDb).not.toContain('888058');
    // P0-1 (2026-12-21 kimi26) supersedes the old unencoded
    // presentation: locked rows are not named to the model at all
    // (title is withheld material), and listing into a locked parent
    // is refused rather than naming its children
    expect(readDb).not.toContain('locked (id:');
    expect(content('list_pages', { parent: 'tasks' })).not.toContain('locked (id:');
    expect(call('list_pages', { parent: 'locked' })).toMatchObject({ isError: true });
    // archived row: deliberate body edit, properties/automations untouched
    const edit = call('append_to_page', { page: 'arch', markdown: 'note' });
    expect(edit.kind).toBe('proposal');
    if (edit.kind === 'proposal') await edit.proposal.apply();
    expect(getState().pages['arch']!.properties).toEqual({ status: 'open' });
    // trashed and encrypted-but-unlocked rows refuse
    expect(call('append_to_page', { page: 'trash', markdown: 'x' })).toMatchObject({ isError: true });
    expect(call('append_to_page', { page: 'vault', markdown: 'x' })).toMatchObject({ isError: true });
    expect(call('read_page', { page: 'vault' })).toMatchObject({ isError: true });
  });

  it('unencoded: readable row in an unreadable database still reads its values', async () => {
    await open([db(), row('plain', { properties: { status: 'done' }, extra: { Note: 'kept' } })], ['tasks']);
    const read = content('read_page', { page: 'plain' });
    expect(read).toContain('Status: "done"');
    expect(read).toContain('Note: "kept"');
    expect(call('read_page', { page: 'tasks' })).toMatchObject({ isError: true });
  });

  it('create inside database: frontmatter status stripped, no automation', async () => {
    await open([db()]);
    const create = call('create_page', {
      title: 'NewRow',
      parent: 'tasks',
      markdown: '---\nStatus: Done\n---\nbody',
    });
    expect(create.kind).toBe('proposal');
    if (create.kind === 'proposal') {
      const applied = await create.proposal.apply();
      expect(getState().pages[applied.pageId]!.properties).toEqual({});
      expect(getState().pages[applied.pageId]!.extra).toEqual({});
    }
  });

  it('proposal TOCTOU: parent/target locking after proposal refuses apply', async () => {
    const session = await open([db(), row('plain', { properties: { status: 'open' } })]);
    const create = call('create_page', { title: 'Late', parent: 'tasks', markdown: 'body' });
    const edit = call('append_to_page', { page: 'plain', markdown: 'note' });
    const trash = call('trash_page', { page: 'plain' });
    expect(create.kind).toBe('proposal');
    expect(edit.kind).toBe('proposal');
    session.applyExternal({
      pages: [db({ encrypted: true }), row('plain', { encrypted: true, properties: { status: 'open' } })],
      docs: {},
      removed: [],
      unreadable: ['tasks'],
      readable: [],
    });
    if (create.kind === 'proposal') await expect(create.proposal.apply()).rejects.toThrow(/locked/i);
    expect(Object.values(getState().pages).some((page) => page.title === 'Late')).toBe(false);
    if (edit.kind === 'proposal') await expect(edit.proposal.apply()).rejects.toThrow(/locked/i);
    if (trash.kind === 'proposal') await expect(trash.proposal.apply()).rejects.toThrow(/locked/i);
    expect(getState().pages['plain']!.trashedAt).toBeNull();
  });
});

describe('wave58 MCP property-write attacks', () => {
  it('frontmatter in create/edit content is not a property/kind write', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave58-'));
    try {
      await writeFile(
        path.join(dir, 'Tasks.md'),
        '---\nkind: database\nclassification: L1\ndatabase:\n  properties:\n    - id: status\n      name: Status\n      type: select\n      options:\n        - id: open\n          name: Open\n          color: gray\n        - id: done\n          name: Done\n          color: green\n  views: []\n  automations:\n    - id: a\n      when: { prop: status, value: done }\n      then: { prop: finished, value: today }\n---\n',
        'utf8',
      );
      await mkdir(path.join(dir, 'Tasks'), { recursive: true });
      await writeFile(path.join(dir, 'Plain.md'), '---\nclassification: L1\n---\nplain body\n', 'utf8');
      const manager = await McpVaultManager.open(dir);
      const created = await manager.createPage({
        title: 'Injected',
        parent: 'Tasks',
        tags: ['l1'],
        content: '---\nStatus: Done\nclassification: L3\n---\nrow body',
      });
      await manager.editPage({
        page: 'Plain',
        content: '---\nkind: database\ntags: [pwned]\nStatus: Done\n---\nnew body',
      });
      const reopened = await McpVaultManager.open(dir);
      const injected = reopened.getState().pages[created.page.id]!;
      expect(injected.properties).toEqual({});
      expect(injected.extra).toEqual({});
      const plain = Object.values(reopened.getState().pages).find((page) => page.title === 'Plain')!;
      expect(plain.kind).toBe('page');
      expect(plain.tags).toEqual([]);
      // only the fixture's S1 classification stamp, nothing from content
      expect(plain.extra).toEqual({ classification: 'L1' });
      expect(await readFile(path.join(dir, created.path), 'utf8')).toContain('row body');
      // append puts content mid-body: a --- block there is body text,
      // never frontmatter, and the row's properties stay empty
      await reopened.appendToPage({ page: created.page.id, content: '---\nStatus: Done\n---\ntail' });
      const again = await McpVaultManager.open(dir);
      expect(again.getState().pages[created.page.id]!.properties).toEqual({});
      expect(again.readPage(created.page.id).markdown).toContain('tail');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('listPages with unknown/trashed parent does not fall back to root', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave58-'));
    try {
      await writeFile(path.join(dir, 'Note.md'), '---\nclassification: L1\n---\n# Note\n', 'utf8');
      const manager = await McpVaultManager.open(dir);
      expect(() => manager.listPages('no-such-page')).toThrow(/not found/i);
      const id = manager.listPages()[0]!.id;
      await manager.trashPage(id);
      expect(() => manager.listPages(id)).toThrow(/not found/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('unencoded: archived stays editable, locked child unlisted (S1), revision markup plants', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'morrow-wave58-'));
    try {
      await mkdir(path.join(dir, '.morrow'), { recursive: true });
      await writeFile(path.join(dir, 'Old.md'), '---\nclassification: L1\n---\nold body\n', 'utf8');
      await writeFile(
        path.join(dir, '.morrow', 'workspace.json'),
        JSON.stringify({
          version: 1,
          pages: { 'Old.md': { id: 'old1', created: 1, order: 0, archived: 5 } },
        }),
        'utf8',
      );
      await mkdir(path.join(dir, 'Parent'), { recursive: true });
      await writeFile(path.join(dir, 'Parent.md'), '---\nclassification: L1\n---\n# Parent\n', 'utf8');
      await writeFile(
        path.join(dir, 'Parent', 'Secret.md'),
        '---\nmorrow-encrypted: aes-256-gcm\nsalt: AA==\niv: AA==\n---\ncipher\n',
        'utf8',
      );
      const manager = await McpVaultManager.open(dir);
      expect(manager.getState().pages['old1']!.archivedAt).toBe(5);
      await manager.editPage({ page: 'Old', content: 'edited while archived' });
      expect(manager.readPage('Old').markdown).toContain('edited while archived');
      // S1 supersedes the old pin: locked children are not listed
      expect(manager.listPages('Parent').map((page) => page.title)).not.toContain('Secret');
      expect(() => manager.readPage('Secret')).toThrow(/locked/i);
      const planted = await manager.createPage({ title: 'Rev', content: 'keep {--gone--} this', tags: ['l1'] });
      expect(manager.readPage(planted.page.id).markdown).toContain('{--gone--}');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
