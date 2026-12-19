// wave45 (kimi26): export paths read a page the session cannot
// read. Single-page md/html/docx guarded only `encrypted`, so a
// page corrupted in-session (doc retained, unreadable) exported its
// stale plaintext, while the same page locked at load (no doc)
// silently exported nothing. Bulk paths were worse: export-all
// wrote an empty/stale file for it and publish put its title, tags,
// stale doc and database row values on a website. Encrypted pages
// are excluded from all of these; unreadable ones now are too.
import { describe, expect, it, vi } from 'vitest';
import { exportPageMarkdown } from '../app/operations';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, PropDef, WorkspaceState } from '../core/model';
import { workspaceMarkdownFiles } from '../core/portability';
import { ok } from '../core/result';
import { buildSite } from '../core/site';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const body = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, parentId: PageId | null, extra: Record<string, unknown> = {}) =>
  newPageMeta({ id, parentId, title: id, extra });

const metaWrites: string[] = [];
async function open(pages: PageMeta[], unreadable: PageId[] = [], retainedDocs = false) {
  metaWrites.length = 0;
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          // locked at load: no doc. Corrupted in-session: the stale
          // doc is retained beside the unreadable mark.
          docs: Object.fromEntries(
            pages
              .filter((entry) => retainedDocs || !unreadable.includes(entry.id))
              .map((entry) => [entry.id, body(`secret-${entry.id}`)]),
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
    writeMeta: (name: string) => {
      metaWrites.push(name);
      return Promise.resolve();
    },
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}

const stateOf = (pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((entry) => [entry.id, entry])),
  docs: Object.fromEntries(pages.map((entry) => [entry.id, body(`secret-${entry.id}`)])),
});

describe('wave45 exports refuse/exclude an unreadable page instead of shipping its retained content', () => {
  it('single-page markdown export of a corrupted-in-session page writes nothing', async () => {
    await open([{ ...page('acme', null), tags: ['secret-tag'] }], ['acme'], true);
    await exportPageMarkdown('acme');
    // no disclosure intent line: nothing left the vault
    expect(metaWrites).toEqual([]);

    // guard: a readable page still exports (intent is recorded)
    await open([page('acme', null)]);
    await exportPageMarkdown('acme');
    // recordedSaveFile is fire-and-forget in the export path
    await vi.waitFor(() => expect(metaWrites.length).toBeGreaterThan(0));
    expect(getState().pages.acme).toBeDefined();
  });

  it('export-all markdown excludes the unreadable page, keeps readable ones', () => {
    const state = stateOf([page('open', null), { ...page('acme', null), tags: ['secret-tag'] }]);
    const { files } = workspaceMarkdownFiles(state, {}, new Set(['acme']));
    expect(files.map((file) => file.path)).toEqual(['open.md']);
    expect(files[0]!.content).toContain('secret-open');
    expect(JSON.stringify(files)).not.toContain('secret-acme');
  });

  it('publish excludes the unreadable page and its database row values', () => {
    const status: PropDef = {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [{ id: 'o1', name: 'SecretStage', color: 'gray' }],
    };
    const clients = newPageMeta({
      id: 'clients',
      parentId: null,
      title: 'clients',
      kind: 'database',
      database: { properties: [status], views: [] },
    });
    const row = { ...page('acme', 'clients'), properties: { status: 'o1' }, tags: ['secret-tag'] };
    const state = stateOf([clients, row, page('open', null)]);
    const site = buildSite(state, { rootId: null, title: 'Site', unreadable: new Set(['acme']) });
    const all = site.files.map((file) => file.content).join('\n');
    expect(all).not.toContain('secret-acme');
    expect(all).not.toContain('SecretStage');
    expect(all).not.toContain('secret-tag');
    expect(all).toContain('secret-open');
    expect(site.files.map((file) => file.path)).not.toContain('acme.html');
  });
});
