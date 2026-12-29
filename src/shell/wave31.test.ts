// wave31 (kimi26): title-keyed wiki references on rename, IndexedDB
// side. Attack first: a [[link]] written before its page existed stays
// stored as a bare target string; once the page exists it resolves
// dynamically, but renaming that page left the target dangling (click
// then creates a fresh page with the old name). The same title keying
// sits in extra: templateFor names its database by title and
// repeat-into names its page by title path — renaming the database,
// the page, or an ancestor silently unhooked both. Vault mode rewrites
// [[links]] in files on rename; the stored-doc/extra side rewrote
// nothing. Resolved doc links carry the page id and never dangled.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { databaseTemplates } from '../core/templates';
import { pageAtPath, recurrenceOf } from '../core/recurring';
import { resolveLinkTarget } from '../core/search';
import { wikiRenameUpdates } from '../core/renameLinks';

const page = (id: string, title: string, fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: null, title, ...fields });
const link = (attrs: Record<string, unknown>): DocNode => ({ type: 'pageLink', attrs });
const docOf = (...nodes: DocNode[]): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: nodes }],
});
const state = (pages: PageMeta[], docs: Record<string, DocNode> = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((entry) => [entry.id, entry])),
  docs,
});
const renamed = (prior: WorkspaceState, ...pairs: Array<[string, string]>): WorkspaceState => ({
  ...prior,
  pages: {
    ...prior.pages,
    ...Object.fromEntries(pairs.map(([id, title]) => [id, { ...prior.pages[id]!, title }])),
  },
});
const targetsIn = (doc: DocNode): unknown[] => {
  const found: unknown[] = [];
  const visit = (node: DocNode) => {
    if (node.type === 'pageLink') found.push(node.attrs?.target ?? node.attrs?.id);
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return found;
};

describe('wave31 unresolved doc links follow a rename', () => {
  it('rewrites a bare target that resolved to the renamed page, keeping alias/anchor/embed', () => {
    const prior = state([page('garden', 'Garden'), page('notes', 'Notes')], {
      notes: docOf(
        link({ id: null, label: 'Garden', target: 'Garden' }),
        link({ id: null, label: 'the beds', target: 'Garden', alias: 'the beds', anchor: 'Beds' }),
        link({ id: null, label: 'Garden', target: 'Garden', embed: true }),
        link({ id: 'garden', label: 'Garden' }),
        link({ id: null, label: 'Nowhere', target: 'Nowhere' }),
      ),
    });
    const next = renamed(prior, ['garden', 'Orchard']);
    const updates = wikiRenameUpdates(prior, next, ['garden']);
    expect(updates.docs).toHaveLength(1);
    expect(targetsIn(updates.docs[0]!.doc)).toEqual(['Orchard', 'Orchard', 'Orchard', 'garden', 'Nowhere']);
    const nodes = updates.docs[0]!.doc.content![0]!.content!;
    expect(nodes[0]!.attrs).toMatchObject({ label: 'Orchard' });
    expect(nodes[1]!.attrs).toMatchObject({ label: 'the beds', alias: 'the beds', anchor: 'Beds' });
    // and the rewritten target still lands on the same page
    expect(resolveLinkTarget(next, 'Orchard')).toBe('garden');
    expect(resolveLinkTarget(next, 'Garden')).toBeNull();
  });

  it('preserves path prefix and .md suffix, follows case/diacritic-folded targets', () => {
    const prior = state([page('garden', 'Gärden'), page('notes', 'Notes')], {
      notes: docOf(
        link({ id: null, label: 'Gärden', target: 'Work/Garden.md' }),
        link({ id: null, label: 'garden', target: 'garden' }),
      ),
    });
    const next = renamed(prior, ['garden', 'Orchard']);
    const updates = wikiRenameUpdates(prior, next, ['garden']);
    expect(targetsIn(updates.docs[0]!.doc)).toEqual(['Work/Orchard.md', 'Orchard']);
  });

  it('duplicate titles: only the page the link actually resolved to carries it', () => {
    const prior = state([page('first', 'Garden'), page('second', 'Garden'), page('notes', 'Notes')], {
      notes: docOf(link({ id: null, label: 'Garden', target: 'Garden' })),
    });
    expect(resolveLinkTarget(prior, 'Garden')).toBe('first');
    // renaming the other Garden: the link never pointed there
    expect(wikiRenameUpdates(prior, renamed(prior, ['second', 'Orchard']), ['second']).docs).toEqual([]);
    // renaming the resolved one: rewrite, or the link is stolen by the twin
    const updates = wikiRenameUpdates(prior, renamed(prior, ['first', 'Orchard']), ['first']);
    expect(targetsIn(updates.docs[0]!.doc)).toEqual(['Orchard']);
  });

  it('a title swap in one batch crosses both links, neither double-rewrites', () => {
    const prior = state([page('a', 'Alpha'), page('b', 'Beta'), page('notes', 'Notes')], {
      notes: docOf(
        link({ id: null, label: 'Alpha', target: 'Alpha' }),
        link({ id: null, label: 'Beta', target: 'Beta' }),
      ),
    });
    const next = renamed(prior, ['a', 'Beta'], ['b', 'Alpha']);
    const updates = wikiRenameUpdates(prior, next, ['a', 'b']);
    expect(targetsIn(updates.docs[0]!.doc)).toEqual(['Beta', 'Alpha']);
  });

  it('trashed holders follow; an unlocked encrypted holder (doc in memory) follows too (S7)', () => {
    const prior = state(
      [
        page('garden', 'Garden'),
        page('bin', 'Bin', { trashedAt: 5 }),
        page('vault', 'Vault', { encrypted: true }),
      ],
      {
        bin: docOf(link({ id: null, label: 'Garden', target: 'Garden' })),
        vault: docOf(link({ id: null, label: 'Garden', target: 'Garden' })),
      },
    );
    const updates = wikiRenameUpdates(prior, renamed(prior, ['garden', 'Orchard']), ['garden']);
    expect(updates.docs.map((entry) => entry.id).sort()).toEqual(['bin', 'vault']);
  });

  it('rename to and from Untitled follows the display title', () => {
    const prior = state([page('blank', ''), page('notes', 'Notes')], {
      notes: docOf(link({ id: null, label: 'Untitled', target: 'Untitled' })),
    });
    const next = renamed(prior, ['blank', 'Garden']);
    expect(targetsIn(wikiRenameUpdates(prior, next, ['blank']).docs[0]!.doc)).toEqual(['Garden']);
    const back = renamed(next, ['blank', '']);
    const doc = docOf(link({ id: null, label: 'Garden', target: 'Garden' }));
    const withDoc = { ...next, docs: { notes: doc } };
    expect(
      targetsIn(wikiRenameUpdates(withDoc, { ...back, docs: { notes: doc } }, ['blank']).docs[0]!.doc),
    ).toEqual(['Untitled']);
  });
});

describe('wave31 extra wiki references follow a rename', () => {
  it('templateFor follows its database rename, alias and array shape kept', () => {
    const prior = state([
      page('templates', 'Templates', { kind: 'templates' }),
      page('tpl', 'Row template', {
        parentId: 'templates',
        extra: { templateFor: '[[Shows|the shows]]' },
      }),
      page('tpl2', 'Other template', {
        parentId: 'templates',
        extra: { templateFor: ['[[Shows]]', '[[Keep]]'] },
      }),
      page('shows', 'Shows', { kind: 'database', database: { properties: [], views: [] } }),
    ]);
    const next = renamed(prior, ['shows', 'Gigs']);
    const updates = wikiRenameUpdates(prior, next, ['shows']);
    const byId = Object.fromEntries(updates.extras.map((entry) => [entry.id, entry.extra]));
    expect(byId.tpl).toEqual({ templateFor: '[[Gigs|the shows]]' });
    expect(byId.tpl2).toEqual({ templateFor: ['[[Gigs]]', '[[Keep]]'] });
    const applied: WorkspaceState = {
      ...next,
      pages: {
        ...next.pages,
        tpl: { ...next.pages.tpl!, extra: byId.tpl! },
        tpl2: { ...next.pages.tpl2!, extra: byId.tpl2! },
      },
    };
    expect(databaseTemplates(applied, 'shows').map((entry) => entry.id)).toEqual(['tpl', 'tpl2']);
    expect(databaseTemplates(next, 'shows')).toEqual([]);
  });

  it('templateFor does not move while another live database keeps the old name', () => {
    const prior = state([
      page('tpl', 'Row template', { extra: { templateFor: '[[Shows]]' } }),
      page('shows', 'Shows', { kind: 'database', database: { properties: [], views: [] } }),
      page('shows2', 'shows', { kind: 'database', database: { properties: [], views: [] } }),
    ]);
    expect(wikiRenameUpdates(prior, renamed(prior, ['shows', 'Gigs']), ['shows']).extras).toEqual([]);
  });

  it('repeat-into follows a rename of the page and of an ancestor', () => {
    const prior = state([
      page('templates', 'Templates', { kind: 'templates' }),
      page('review', 'Weekly review', {
        parentId: 'templates',
        extra: { repeat: 'weekly', 'repeat-into': '[[Work/Meetings]]' },
      }),
      page('other', 'Meetings'),
      page('work', 'Work'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    // the page itself
    let next = renamed(prior, ['meetings', 'Syncs']);
    let updates = wikiRenameUpdates(prior, next, ['meetings']);
    expect(updates.extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Work/Syncs]]' } },
    ]);
    expect(pageAtPath(next, '[[Work/Meetings]]')).toBe('other');
    // an ancestor: the exact path breaks and the basename fallback
    // would land on the same-named page at the top level
    next = renamed(prior, ['work', 'Home']);
    updates = wikiRenameUpdates(prior, next, ['work']);
    expect(updates.extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Home/Meetings]]' } },
    ]);
    const applied: WorkspaceState = {
      ...next,
      pages: { ...next.pages, review: { ...next.pages.review!, extra: updates.extras[0]!.extra } },
    };
    expect(recurrenceOf(applied, applied.pages.review!)?.into).toBe('meetings');
    expect(recurrenceOf(next, next.pages.review!)?.into).toBe('other');
  });

  it('repeat-into plain form stays plain unless the new title is taken', () => {
    const prior = state([
      page('review', 'Weekly review', { extra: { Repeat: 'Weekly', 'Repeat-Into': '[[Meetings]]' } }),
      page('meetings', 'Meetings'),
    ]);
    const next = renamed(prior, ['meetings', 'Syncs']);
    expect(wikiRenameUpdates(prior, next, ['meetings']).extras).toEqual([
      { id: 'review', extra: { Repeat: 'Weekly', 'Repeat-Into': '[[Syncs]]' } },
    ]);
    const taken = state([
      page('review', 'Weekly review', { extra: { 'repeat-into': '[[Meetings]]' } }),
      page('work', 'Work'),
      page('meetings', 'Meetings', { parentId: 'work' }),
      page('syncs', 'Syncs'),
    ]);
    const nextTaken = renamed(taken, ['meetings', 'Syncs']);
    expect(wikiRenameUpdates(taken, nextTaken, ['meetings']).extras).toEqual([
      { id: 'review', extra: { 'repeat-into': '[[Work/Syncs]]' } },
    ]);
  });

  it('unrelated extra wiki values and text lookalikes are not rewritten', () => {
    const prior = state([
      page('garden', 'Garden'),
      page('notes', 'Notes', { extra: { related: '[[Garden]]', note: 'Garden' } }),
    ]);
    expect(wikiRenameUpdates(prior, renamed(prior, ['garden', 'Orchard']), ['garden'])).toEqual({
      docs: [],
      extras: [],
    });
  });

  it('re-attack: a database title swap carries templateFor across, not to the twin', () => {
    const prior = state([
      page('tpl', 'Row template', { extra: { templateFor: '[[Shows]]' } }),
      page('shows', 'Shows', { kind: 'database', database: { properties: [], views: [] } }),
      page('gigs', 'Gigs', { kind: 'database', database: { properties: [], views: [] } }),
    ]);
    const next = renamed(prior, ['shows', 'Gigs'], ['gigs', 'Shows']);
    expect(wikiRenameUpdates(prior, next, ['shows', 'gigs']).extras).toEqual([
      { id: 'tpl', extra: { templateFor: '[[Gigs]]' } },
    ]);
  });

  it('re-attack: deeply nested and self links follow; ancestor+page batch path is whole', () => {
    const nested: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'callout',
          content: [
            {
              type: 'table',
              content: [
                {
                  type: 'tableRow',
                  content: [
                    {
                      type: 'tableCell',
                      content: [docOf(link({ id: null, label: 'Garden', target: 'Garden' })).content![0]!],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const prior = state(
      [
        page('garden', 'Garden'),
        page('review', 'Weekly review', { extra: { 'repeat-into': '[[Work/Meetings]]' } }),
        page('work', 'Work'),
        page('meetings', 'Meetings', { parentId: 'work' }),
      ],
      { garden: nested },
    );
    const next = renamed(prior, ['garden', 'Orchard'], ['work', 'Home'], ['meetings', 'Syncs']);
    const updates = wikiRenameUpdates(prior, next, ['garden', 'work', 'meetings']);
    expect(targetsIn(updates.docs[0]!.doc)).toEqual(['Orchard']);
    expect(updates.extras).toEqual([{ id: 'review', extra: { 'repeat-into': '[[Home/Syncs]]' } }]);
  });

  it('workspace wires rename commands through the rewrite', () => {
    const workspace = readFileSync('src/app/workspace.ts', 'utf8');
    expect(workspace).toMatch(/wikiRenameUpdates\(prior, getState\(\), ids\)/);
    expect(emptyDoc().type).toBe('doc');
  });
});
