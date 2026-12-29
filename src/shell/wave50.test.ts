// wave50 (kimi26): wave49 uncertain① SearchView/CommandPalette snippet
// surface, adjudicated by the wave48/49 aggregation + path-fork
// criterion. Unlike bases (wave49: encrypted exclusion already encoded,
// only unreadable leaked — definite), the owner-UI search calls encode
// NO exclusion policy: neither caller passes searchWorkspace's opt-in
// exclude, and neither file references encrypted/unreadable at all.
// Unlocked-encrypted and unreadable-retained docs both answer with
// snippets, exactly as plain pages do; a locked encrypted page (no doc
// in memory) answers by title only. Withholding either class is
// therefore an owner-visibility UX decision (searching one's own
// unlocked vault / retained-but-corrupted page), not a policy leak to
// patch unilaterally — registered uncertain in the wave50 ledger, not
// fixed here. The external/model callers are the opposite: assistant
// search_pages (wave22) and MCP searchPages (wave48) both encode
// exclude: encrypted || unreadable. These pins keep that boundary
// explicit: if the UI policy is ever decided, this file must change
// with it, for both classes together.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { searchWorkspace } from '../core/search';

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave50 owner-UI search (unreadable excluded since S7; unlocked-encrypted still answers)', () => {
  const state: WorkspaceState = {
    pages: Object.fromEntries(
      [
        // unreadable in-session: page corrupted externally, last doc retained
        page('acme', { title: 'Acme retained' }),
        page('vault', { title: 'Vault unlocked', encrypted: true }),
        page('locked', { title: 'Locked nightingale', encrypted: true }),
        page('open', { title: 'Open page' }),
      ].map((p) => [p.id, p]),
    ),
    docs: {
      acme: doc('nightingale acme-secret-snippet #acmesecret'),
      vault: doc('nightingale vault-secret-snippet #vaultsecret'),
      open: doc('nightingale open-snippet'),
    },
  };
  const snippetText = (id: string, results: ReturnType<typeof searchWorkspace>) =>
    results
      .find((r) => r.page.id === id)!
      .snippets.map((s) => `${s.before}${s.match}${s.after}`)
      .join(' ');

  it('UI-shaped calls answer unlocked-encrypted and unreadable-retained alike, locked by title only', () => {
    // SearchView shape: (state, query, 200, 3, { matchCase }); palette: (state, query, 30)
    for (const results of [
      searchWorkspace(state, 'nightingale', 200, 3, { matchCase: false }),
      searchWorkspace(state, 'nightingale', 30),
    ]) {
      expect(results.map((r) => r.page.id).sort()).toEqual(['acme', 'locked', 'open', 'vault']);
      expect(snippetText('acme', results)).toContain('acme-secret-snippet');
      expect(snippetText('vault', results)).toContain('vault-secret-snippet');
      // locked encrypted has no doc in memory: title match, no snippet
      expect(results.find((r) => r.page.id === 'locked')!.snippets).toEqual([]);
    }
    // #tag filtering reads the same retained/unlocked docs (tagsOf)
    expect(searchWorkspace(state, '#acmesecret').map((r) => r.page.id)).toEqual(['acme']);
    expect(searchWorkspace(state, '#vaultsecret').map((r) => r.page.id)).toEqual(['vault']);
  });

  it('both UI callers exclude unreadable retained docs (S7, 0432 D1)', () => {
    for (const file of ['src/app/components/SearchView.tsx', 'src/app/components/CommandPalette.tsx']) {
      const source = readFileSync(file, 'utf8');
      expect(source).toMatch(/exclude: \(page\) => getSession\(\)\.unreadable\.has\(page\.id\)/);
      // unlocked-encrypted owner search is still undecided (0912 U4):
      // no encrypted exclusion is encoded in either caller
      expect(source).not.toMatch(/page\.encrypted/);
    }
  });

  it('the external/model callers do encode the exclusion (contrast)', () => {
    // P0-1 (2026-12-21 kimi26): the assistant exclusion is now the
    // egress verdict (encrypted/unreadable always, above-level remotely)
    expect(readFileSync('src/app/assistant/tools.ts', 'utf8')).toMatch(
      /exclude: \(page\) => !pageVisibleToModel\(page, state, unreadable, ctx\.remote\)/,
    );
    // S1: MCP exclusion is the same visibility verdict
    expect(readFileSync('src/mcp/vault.ts', 'utf8')).toMatch(
      /exclude: \(page\) => !this\.isVisible\(page\)/,
    );
  });
});
