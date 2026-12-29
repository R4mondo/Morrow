// wave83 (kimi26): an embedded database finds its view by name —
// ![[Database#View]] stores the view name as the pageLink anchor and
// mountEmbed resolves it case-insensitively against the view's name
// and its localized default label, returning null (the embed silently
// vanishes) when nothing matches. Renaming the view through
// updateView, the one rename channel, rewrote none of those anchors:
// the wave30/31 page-rename and wave82 property-rename hole on the
// view-name side. A linked view's name is hidden in the UI for
// exactly this reason, which proves the name anchoring is by design
// and the ordinary rename simply never followed it.
import { describe, expect, it } from 'vitest';
import { updateView } from '../app/components/database/data';
import { viewName } from '../app/i18n/labels';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, ViewDef } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const view = (id: string, name: string, extra: Partial<ViewDef> = {}): ViewDef => ({
  id,
  name,
  type: 'board',
  filters: [],
  sorts: [],
  groupBy: null,
  dateProp: null,
  hidden: [],
  ...extra,
});
const dbPage = (id: string, views: ViewDef[], extra: Partial<PageMeta> = {}) =>
  newPageMeta({
    id,
    parentId: null,
    title: id,
    kind: 'database',
    database: { properties: [], views },
    ...extra,
  });
const page = (id: string, extra: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: null, title: id, ...extra });
const link = (attrs: Record<string, unknown>): DocNode => ({ type: 'pageLink', attrs });
const docOf = (...nodes: DocNode[]): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: nodes }],
});

async function open(pages: PageMeta[], docs: Record<string, DocNode> = {}, unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((entry) => [entry.id, docs[entry.id] ?? emptyDoc()])),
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

const anchorsIn = (hostId: string): unknown[] => {
  const found: unknown[] = [];
  const visit = (node: DocNode) => {
    if (node.type === 'pageLink') found.push(node.attrs?.anchor ?? null);
    for (const child of node.content ?? []) visit(child);
  };
  visit(getState().docs[hostId]!);
  return found;
};
// mountEmbed's resolution, verbatim in shape: first view whose name
// or localized default label matches the anchor case-insensitively
const resolvesTo = (dbId: string, anchor: string): string | null =>
  getState().pages[dbId]!.database!.views.find((item) =>
    [item.name, viewName(item)].some((name) => name.toLowerCase() === anchor.toLowerCase()),
  )?.id ?? null;
const rename = (dbId: string, viewId: string, name: string) =>
  updateView(dbId, viewId, (current) => ({ ...current, name }));

describe('wave83 view rename follows name-anchored embeds and links', () => {
  it('A1 renaming the only view of that name rewrites the embed anchor', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', label: 'db', anchor: 'Board', embed: true })),
    });
    expect(resolvesTo('db', 'Board')).toBe('v1');
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Roadmap']);
    expect(resolvesTo('db', 'Roadmap')).toBe('v1');
  });

  it('A2 case variants and the default-label form follow', async () => {
    const blank = view('v2', '', { type: 'table' });
    await open([dbPage('db', [view('v1', 'Board'), blank]), page('host')], {
      host: docOf(
        link({ id: 'db', label: 'db', anchor: 'board', embed: true }),
        link({ id: 'db', label: 'db', anchor: 'BOARD', embed: true }),
        link({ id: 'db', label: 'db', anchor: viewName(blank), embed: true }),
      ),
    });
    rename('db', 'v1', 'Roadmap');
    rename('db', 'v2', 'Grid');
    expect(anchorsIn('host')).toEqual(['Roadmap', 'Roadmap', 'Grid']);
  });

  it('A3 a plain link anchor follows too, alias untouched', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', label: 'db', anchor: 'Board', alias: 'the board' })),
    });
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Roadmap']);
    const node = getState().docs['host']!.content![0]!.content![0]!;
    expect(node.attrs).toMatchObject({ alias: 'the board', label: 'db' });
  });

  it('A4 every host follows, nested nodes included', async () => {
    const nested: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'callout',
          content: [{ type: 'paragraph', content: [link({ id: 'db', anchor: 'Board', embed: true })] }],
        },
      ],
    };
    await open([dbPage('db', [view('v1', 'Board')]), page('h1'), page('h2')], {
      h1: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
      h2: nested,
    });
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('h1')).toEqual(['Roadmap']);
    expect(anchorsIn('h2')).toEqual(['Roadmap']);
  });

  it('B5 a linked view renamed through updateView keeps its host anchor', async () => {
    await open([dbPage('db', [view('v1', 'Host page', { linked: true })]), page('host')], {
      host: docOf(link({ id: 'db', label: 'db', anchor: 'Host page', embed: true })),
    });
    rename('db', 'v1', 'Renamed linked');
    expect(anchorsIn('host')).toEqual(['Renamed linked']);
    expect(resolvesTo('db', 'Renamed linked')).toBe('v1');
  });

  it('B1 a non-rename update and a same-name commit write no host doc', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
    });
    const before = getState().docs['host'];
    updateView('db', 'v1', (current) => ({ ...current, groupBy: 'status' }));
    rename('db', 'v1', 'Board');
    expect(getState().docs['host']).toBe(before);
    expect(anchorsIn('host')).toEqual(['Board']);
  });

  it('B2 another database, heading/block anchors and anchorless embeds stay', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), dbPage('other', [view('w1', 'Board')]), page('host')], {
      host: docOf(
        link({ id: 'other', anchor: 'Board', embed: true }),
        link({ id: 'db', anchor: '^block1', embed: true }),
        link({ id: 'db', anchor: 'Some heading' }),
        link({ id: 'db', embed: true }),
        link({ id: null, target: 'db', anchor: 'Board', embed: true }),
      ),
    });
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Board', '^block1', 'Some heading', null, 'Board']);
  });

  it('B3 a same-named twin keeps the anchor ambiguous and untouched', async () => {
    await open([dbPage('db', [view('v1', 'Board'), view('v2', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
    });
    // renaming the later twin: the anchor never resolved to it
    rename('db', 'v2', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Board']);
    expect(resolvesTo('db', 'Board')).toBe('v1');
  });

  it('B4 encrypted and unreadable hosts are skipped, trashed hosts follow', async () => {
    await open(
      [
        dbPage('db', [view('v1', 'Board')]),
        page('sealed', { encrypted: true }),
        page('locked'),
        page('gone', { trashedAt: 1 }),
        page('host'),
      ],
      {
        sealed: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
        locked: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
        gone: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
        host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
      },
      ['locked'],
    );
    rename('db', 'v1', 'Roadmap');
    expect(getState().pages['db']!.database!.views[0]!.name).toBe('Roadmap');
    expect(anchorsIn('sealed')).toEqual(['Board']);
    expect(anchorsIn('locked')).toEqual(['Board']);
    expect(anchorsIn('gone')).toEqual(['Roadmap']);
    expect(anchorsIn('host')).toEqual(['Roadmap']);
  });

  it('C1 a rename chain and a case-only rename keep following', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
    });
    rename('db', 'v1', 'Roadmap');
    rename('db', 'v1', 'Plan');
    expect(anchorsIn('host')).toEqual(['Plan']);
    rename('db', 'v1', 'PLAN');
    expect(anchorsIn('host')).toEqual(['PLAN']);
    expect(resolvesTo('db', 'PLAN')).toBe('v1');
  });

  it('C2 renaming onto an existing view name follows the text; order decides the rest', async () => {
    await open([dbPage('db', [view('v1', 'Board'), view('v2', 'Roadmap')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
    });
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Roadmap']);
    // the renamed view is first, so the anchor still lands on it
    expect(resolvesTo('db', 'Roadmap')).toBe('v1');
  });

  it('C3 an emptied name falls back to the default label and the anchor follows', async () => {
    await open([dbPage('db', [view('v1', 'Roadmap')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Roadmap', embed: true })),
    });
    // the settings commit stores the english default for an empty name
    rename('db', 'v1', 'Board');
    expect(anchorsIn('host')).toEqual(['Board']);
    expect(resolvesTo('db', 'Board')).toBe('v1');
    // a direct empty name anchors on the localized label instead
    rename('db', 'v1', '');
    const label = viewName(getState().pages['db']!.database!.views[0]!);
    expect(anchorsIn('host')).toEqual([label]);
    expect(resolvesTo('db', label)).toBe('v1');
  });

  it('C4 an anchor in another language label form never resolved here and stays', async () => {
    await open([dbPage('db', [view('v1', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Tablero', embed: true })),
    });
    // mountEmbed matches the current language's label only, so this
    // anchor was already dangling before the rename
    expect(resolvesTo('db', 'Tablero')).toBeNull();
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Tablero']);
  });

  it('C5 a layout change on a default-named view follows its label; a custom name writes nothing', async () => {
    await open([dbPage('db', [view('v1', ''), view('v2', 'Roadmap')]), page('host')], {
      host: docOf(
        link({ id: 'db', anchor: viewName(view('v1', '')), embed: true }),
        link({ id: 'db', anchor: 'Roadmap', embed: true }),
      ),
    });
    updateView('db', 'v1', (current) => ({ ...current, type: 'table' }));
    const label = viewName(getState().pages['db']!.database!.views[0]!);
    expect(anchorsIn('host')).toEqual([label, 'Roadmap']);
    const before = getState().docs['host'];
    updateView('db', 'v2', (current) => ({ ...current, type: 'list' }));
    expect(getState().docs['host']).toBe(before);
  });

  it('C6 renaming the first twin leaves the anchor to the twin (undecided, pinned)', async () => {
    await open([dbPage('db', [view('v1', 'Board'), view('v2', 'Board')]), page('host')], {
      host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
    });
    rename('db', 'v1', 'Roadmap');
    expect(anchorsIn('host')).toEqual(['Board']);
    expect(resolvesTo('db', 'Board')).toBe('v2');
  });

  it('C7 an unreadable database refuses the whole batch, anchors included', async () => {
    await open(
      [dbPage('db', [view('v1', 'Board')]), page('host')],
      {
        host: docOf(link({ id: 'db', anchor: 'Board', embed: true })),
      },
      ['db'],
    );
    rename('db', 'v1', 'Roadmap');
    expect(getState().pages['db']!.database!.views[0]!.name).toBe('Board');
    expect(anchorsIn('host')).toEqual(['Board']);
  });
});
