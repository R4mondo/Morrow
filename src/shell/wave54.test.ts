// wave54 (kimi26): GraphView/JournalView encrypted/unreadable
// presentation surface (wave49 registered, wave53 left as next
// candidate), adjudicated by the wave49 definite criterion. Attack
// first: asserting graph/journal show plain pages only was red on
// both — buildGraph nodes included vault/locked/acme plus their
// #vaultsecret/#acmesecret tag nodes, and the journal derivation
// returned [d-acme, d-archived, d-open, d-vault]. That is not a
// definite leak: neither surface encodes any exclusion policy.
// buildGraph takes only WorkspaceState (the unreadable set is
// session state it never receives), derives nodes from activePages
// (trashed chain + archived out, encrypted in), and edges/tags from
// whatever doc is in memory; JournalView derives notes from
// livePages + dailyDate (trashed out, archived AND encrypted daily
// notes in — a daily page is kind=page, so the pageMenu encrypt
// entry reaches it) and renders opening line + tagsOf chips.
// GraphView.tsx / JournalView.tsx / core/graph.ts reference neither
// encrypted nor unreadable. The exclusion that does exist is
// encoded on content-aggregation surfaces (collectTags/pagesWithTag
// skip encrypted + unreadable, wave48) and external/model surfaces
// (MCP searchPages/listTags, assistant search_pages). MCP getGraph
// is the same buildGraph unfiltered, but that title surface was
// already adjudicated existing design in wave21/48 (listPages
// pinned containing the locked title; at load encrypted/unreadable
// pages have no doc, so no tag/link edges arise over MCP) — not
// re-litigated here. Both UI surfaces are owner navigation: node /
// row click opens the page (unlock/repair). Markers diverge:
// Journal rows carry PageIcon (lock for encrypted, nothing for
// unreadable), Graph canvas nodes are label-only with no lock.
// Whether graph/journal should hide, dim, or mark unlocked-
// encrypted / unreadable-retained content (edges, tag nodes,
// opening lines, #tag search hits) is the wave49① owner UX call:
// registered, not fixed. If policy is decided, these pins change
// with it, for both classes together.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildGraph, DEFAULT_GRAPH_OPTIONS } from '../core/graph';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { collectTags, pagesWithTag, tagsOf } from '../core/tags';
import { livePages } from '../core/tree';

const doc = (text: string, linkTo?: string): DocNode => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text },
        ...(linkTo ? [{ type: 'pageLink' as const, attrs: { id: linkTo, label: linkTo } }] : []),
      ],
    },
  ],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const read = (path: string) => readFileSync(path, 'utf8');

const state: WorkspaceState = {
  pages: Object.fromEntries(
    [
      page('open'),
      // unlocked encrypted: doc in memory
      page('vault', { encrypted: true }),
      // locked encrypted: no doc in memory
      page('locked', { encrypted: true }),
      // unreadable in-session: corrupted externally, last doc retained
      page('acme'),
      page('archived', { archivedAt: 10 }),
      page('trashed', { trashedAt: 10 }),
      page('d-open', { dailyDate: '2026-12-19' }),
      page('d-vault', { dailyDate: '2026-12-18', encrypted: true }),
      page('d-acme', { dailyDate: '2026-12-17' }),
      page('d-archived', { dailyDate: '2026-12-16', archivedAt: 10 }),
      page('d-trashed', { dailyDate: '2026-12-15', trashedAt: 10 }),
      page('child-vault', { parentId: 'd-open', encrypted: true }),
      page('child-archived', { parentId: 'd-open', archivedAt: 10 }),
    ].map((p) => [p.id, p]),
  ),
  docs: {
    open: doc('open page', 'vault'),
    vault: doc('vault-secret #vaultsecret', 'open'),
    acme: doc('acme-secret #acmesecret', 'open'),
    'd-open': doc('daily open line'),
    'd-vault': doc('daily vault-secret #dvault'),
    'd-acme': doc('daily acme-secret #dacme'),
  },
};
const unreadable = new Set(['acme', 'd-acme']);

describe('wave54 graph/journal (graph gated in S7; journal still registered)', () => {
  it('graph: encrypted + unreadable-retained are nodes; concealed sources give no edges/tag nodes', () => {
    const graph = buildGraph(state, { ...DEFAULT_GRAPH_OPTIONS, tags: true, hierarchy: true });
    const ids = graph.nodes.map((node) => node.id).sort();
    expect(ids).toContain('vault');
    expect(ids).toContain('locked');
    expect(ids).toContain('acme');
    // S7: the encrypted page's #tag never becomes a graph node;
    // unreadable needs the set passed (GraphView/MCP pass it)
    expect(ids).not.toContain('#vaultsecret');
    expect(ids).toContain('#acmesecret');
    const gated = buildGraph(state, { ...DEFAULT_GRAPH_OPTIONS, tags: true, hierarchy: true }, unreadable);
    expect(gated.nodes.map((node) => node.id)).not.toContain('#acmesecret');
    expect(gated.links.some((link) => link.source === 'acme')).toBe(false);
    expect(gated.links.some((link) => link.source === 'vault')).toBe(false);
    // activePages derivation, not a policy: archived (and its daily
    // sibling d-archived) and trashed never become nodes
    expect(ids).not.toContain('archived');
    expect(ids).not.toContain('d-archived');
    expect(ids).not.toContain('trashed');
    // retained/unlocked docs produce link edges like plain docs;
    // locked has no doc, so no outbound edge, but stays a labelled node
    const pairs = graph.links.map((link) => [link.source, link.target].sort().join('|'));
    expect(pairs).toContain('acme|open');
    expect(pairs).toContain('open|vault');
    expect(graph.nodes.find((node) => node.id === 'locked')!.label).toBe('locked');
    expect(graph.links.some((link) => link.source === 'locked')).toBe(false);
  });

  it('journal: encrypted and archived daily notes list; opening line and tags come from the in-memory doc', () => {
    // JournalView derivation: livePages(state.pages).filter(dailyDate)
    const notes = livePages(state.pages)
      .filter((entry) => entry.dailyDate)
      .map((entry) => entry.id)
      .sort();
    expect(notes).toEqual(['d-acme', 'd-archived', 'd-open', 'd-vault']);
    // tagsOf (row chips + #tag search) reads retained/unlocked docs alike
    expect(tagsOf(state.pages['d-vault']!, state.docs['d-vault'])).toContain('dvault');
    expect(tagsOf(state.pages['d-acme']!, state.docs['d-acme'])).toContain('dacme');
    const journal = read('src/app/components/JournalView.tsx');
    // row opening line + search text both read the doc's first block;
    // subpages drop archived only, encrypted children still list
    expect(journal).toMatch(/function opening\(doc/);
    expect(journal).toMatch(/opening\(state\.docs\[page\.id\]\)/);
    expect(journal).toMatch(/childrenOf\(pages, id\)\.filter\(\(page\) => page\.archivedAt === null\)/);
  });

  it('graph consults encrypted/unreadable since S7; journal still does not', () => {
    expect(read('src/app/components/JournalView.tsx')).not.toMatch(/encrypted|unreadable/);
    expect(read('src/core/graph.ts')).toMatch(/concealed/);
    expect(read('src/app/components/GraphView.tsx')).toMatch(
      /buildGraph\(state, \{ \.\.\.options, focus \}, getSession\(\)\.unreadable\)/,
    );
    // journal rows carry PageIcon (lock when encrypted, wave53);
    // graph canvas draws label text only, no lock marker
    expect(read('src/app/components/JournalView.tsx')).toMatch(/<PageIcon page=\{page\} \/>/);
    expect(read('src/app/components/GraphView.tsx')).not.toMatch(/PageIcon|Lock/);
    // both are owner navigation: click opens the page
    expect(read('src/app/components/GraphView.tsx')).toMatch(/openPage\(node\.pageId\)/);
    expect(read('src/app/components/JournalView.tsx')).toMatch(/openPage\(page\.id\)/);
    // a daily page is kind=page: the pageMenu encrypt entry has no
    // dailyDate exemption, so an encrypted daily note is reachable
    expect(read('src/app/components/pageMenu.ts')).toMatch(
      /page\.kind === 'page' && getSession\(\)\.supportsEncryption/,
    );
  });

  it('the encoded exclusion lives on aggregation/external surfaces (contrast)', () => {
    // collectTags/pagesWithTag skip both classes (wave48)
    const tags = collectTags(state, unreadable).map((entry) => entry.tag);
    expect(tags).not.toContain('vaultsecret');
    expect(tags).not.toContain('acmesecret');
    expect(pagesWithTag(state, 'vaultsecret', unreadable)).toEqual([]);
    expect(pagesWithTag(state, 'acmesecret', unreadable)).toEqual([]);
    // S1 superseded the MCP half: search/listTags/graph/listPages
    // all encode the visibility verdict (encrypted/unreadable plus
    // classification); getGraph post-filters buildGraph to visible
    // nodes/links, and locked titles no longer list (wave21 pin
    // updated in s1Gate/wave21)
    const vault = read('src/mcp/vault.ts');
    expect(vault).toMatch(/exclude: \(page\) => !this\.isVisible\(page\)/);
    expect(vault).toMatch(/collectTags\(this\.state, hidden\)/);
    expect(vault).toMatch(/const visible = new Set\(this\.visiblePages\(\)/);
    expect(read('src/mcp/wave21.test.ts')).toMatch(/not\.toContain\('Secret'\)/);
  });
});
