// wave51 (kimi26): CommandPalette empty-query recent title surface —
// the surface wave50's coverage statement explicitly left unexamined.
// Attack first: if recent encoded the content-aggregation exclusion
// (tasks/cards/tags/bases/MCP/assistant all skip encrypted+unreadable),
// only the plain page would appear. It does not: the derivation is
// livePages -> lastOpenedAt -> sort -> slice(0, 6) -> displayTitle,
// with no encrypted/unreadable reference anywhere in the file (wave50
// pin), and it reads no doc at all, so locked-encrypted, unlocked-
// encrypted and unreadable-retained titles all enter, plus encrypted/
// unreadable ancestor titles via the detail path. Adjudicated by the
// wave48/49 aggregation + path-fork criterion this is not a policy
// leak: no exclusion policy is encoded here to leak from, and title-
// only owner navigation is the encoded norm on every sibling surface
// (Sidebar tree, SearchView title hits — wave50 excluded locked title-
// only hits — GraphView labels, JournalView rows, Home recent cards,
// TabBar). Hiding recent titles alone would create the fork, not fix
// one. The one real fork is marking, not visibility: the palette is
// the only title surface using kind-only pageIcon instead of PageIcon
// (which renders a lock for encrypted pages in SearchView/Home/
// Journal/Sidebar/TabBar), so its recent (and search) entries do not
// distinguish encrypted pages at all. Whether to mark and/or withhold
// is the same owner-visibility UX decision registered as wave50
// uncertain① — merged there, not decided here. These pins keep the
// boundary explicit: if that policy is ever decided, this file must
// change with it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { displayTitle, newPageMeta } from '../core/model';
import type { PageMeta } from '../core/model';
import { ancestorsOf, livePages } from '../core/tree';

const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave51 palette recent titles encode no encrypted/unreadable exclusion (registered, not fixed)', () => {
  const pages = Object.fromEntries(
    [
      page('vault-parent', { title: 'Vault parent', encrypted: true, lastOpenedAt: 10 }),
      // locked encrypted: no doc in memory, meta title only; opening the
      // page marks it opened (PageView mount) even without unlocking
      page('locked', { title: 'Locked nightingale', encrypted: true, lastOpenedAt: 60 }),
      page('vault', { title: 'Vault unlocked', encrypted: true, lastOpenedAt: 50 }),
      // unreadable in-session: meta retained, doc retained but unread here
      page('acme', { title: 'Acme retained', lastOpenedAt: 40 }),
      page('open', {
        title: 'Open child',
        parentId: 'vault-parent',
        lastOpenedAt: 30,
      }),
      // the only encoded exclusions: trashed (livePages) and never opened
      page('trashed-vault', {
        title: 'Trashed vault',
        encrypted: true,
        lastOpenedAt: 70,
        trashedAt: 71,
      }),
      page('never-opened', { title: 'Never opened vault', encrypted: true }),
    ].map((p) => [p.id, p]),
  );
  // the exact CommandPalette.tsx empty-query derivation, minus actions
  const recent = livePages(pages)
    .filter((p) => p.lastOpenedAt !== null)
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    .slice(0, 6)
    .map((p) => ({
      title: displayTitle(p),
      detail: ancestorsOf(pages, p.id).reverse().map(displayTitle).join(' / '),
    }));

  it('locked/unlocked encrypted and unreadable titles all enter recent, title-only', () => {
    expect(recent.map((r) => r.title)).toEqual([
      'Locked nightingale',
      'Vault unlocked',
      'Acme retained',
      'Open child',
      'Vault parent',
    ]);
    // an encrypted ancestor's title surfaces as the detail path too
    expect(recent.find((r) => r.title === 'Open child')!.detail).toBe('Vault parent');
  });

  it('the palette derivation filters only trashed/never-opened and marks nothing', () => {
    const source = readFileSync('src/app/components/CommandPalette.tsx', 'utf8');
    expect(source).toMatch(/livePages\(state\.pages\)\s*\.filter\(\(page\) => page\.lastOpenedAt !== null\)/);
    // S7: palette search excludes unreadable retained docs; the
    // recent list itself still shows titles (sidebar-visible)
    expect(source).toMatch(/exclude: \(page\) => getSession\(\)\.unreadable\.has\(page\.id\)/);
    // kind-only icon: no lock marking, unlike PageIcon everywhere else
    expect(source).toMatch(/icon: pageIcon\(page\)/);
    expect(source).not.toMatch(/PageIcon/);
  });

  it('sibling title surfaces show the same titles, with lock marking (contrast)', () => {
    // PageIcon is where the encrypted lock marking is encoded
    expect(readFileSync('src/app/components/Sidebar.tsx', 'utf8')).toMatch(
      /if \(page\.encrypted\) return <Lock/,
    );
    for (const file of [
      'src/app/components/SearchView.tsx',
      'src/app/components/Home.tsx',
      'src/app/components/JournalView.tsx',
      'src/app/components/TabBar.tsx',
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source).toMatch(/<PageIcon/);
      expect(source).toMatch(/displayTitle/);
    }
    // graph node labels are displayTitle over activePages, no class filter
    const graph = readFileSync('src/core/graph.ts', 'utf8');
    expect(graph).toMatch(/label: displayTitle\(page\)/);
    // S7: graph sources are gated — encrypted/unreadable pages keep
    // their node but contribute no edges or tag nodes
    expect(graph).toMatch(/concealed\(page\)/);
  });
});
