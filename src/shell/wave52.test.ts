// wave52 (kimi26): Home recent kind filter vs CommandPalette recent
// no-filter — the surface wave51's coverage statement left unexamined.
// Attack first: if Home's journal/templates exclusion were a global
// "containers stay out of recent" policy, palette recent would drop
// both containers. It drops neither (attack run: palette returned
// [journal, templates, plain]). Adjudicated by the wave49 definite
// criterion this is not a definite leak: palette encodes no container
// exclusion to leak from, and both container classes pass, not one
// class slipping an encoded policy. Container exclusion is encoded
// only as presentation on specific surfaces (Home "jump back in"
// cards at any depth, Sidebar tree at root only — containers have
// their own nav views, daily pagesMadeOn content list), while every
// navigation/search surface (palette recent+search, SearchView via
// searchWorkspace, findPagesByTitle, GraphView labels) carries no
// kind filter at all, so an opened container stays findable and
// re-openable. The fork is therefore registered, not fixed: whether
// palette recent should also drop containers (freeing slice(0, 6)
// slots) is an owner UX call, merged into the wave50①/wave51
// owner-visibility registration. Encrypted/unreadable title
// visibility does not fork by kind policy either: neither derivation
// reads a doc or references encrypted/unreadable; Home hides
// journal/templates titles by kind alone (encrypted or not) and
// shows page/database/canvas titles with a PageIcon lock, palette
// shows every kind's title with kind-only pageIcon and no lock
// (wave51). Only kind 'page' can be encrypted through the command
// layer, so an encrypted container/database/canvas exists only via
// migrated/imported meta, which migrations preserve as-is.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_KINDS, displayTitle, newPageMeta } from '../core/model';
import type { PageMeta } from '../core/model';
import { ancestorsOf, livePages } from '../core/tree';

const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

const fixture = () =>
  Object.fromEntries(
    [
      page('journal', { kind: 'journal', title: 'Journal', lastOpenedAt: 90, updatedAt: 90 }),
      page('nested-journal', {
        kind: 'journal',
        title: 'Nested journal',
        parentId: 'plain',
        lastOpenedAt: 85,
        updatedAt: 85,
      }),
      page('templates', { kind: 'templates', title: 'Templates', lastOpenedAt: 80, updatedAt: 80 }),
      // children of containers are kind 'page': both surfaces keep them
      page('daily', {
        title: '2026-12-19',
        parentId: 'journal',
        dailyDate: '2026-12-19',
        lastOpenedAt: 70,
        updatedAt: 70,
      }),
      page('archived', { title: 'Archived', lastOpenedAt: 65, updatedAt: 65, archivedAt: 66 }),
      page('template-child', {
        title: 'Weekly review',
        parentId: 'templates',
        lastOpenedAt: 60,
        updatedAt: 60,
      }),
      // encrypted non-'page' meta: reachable only via migration/import
      page('db', { kind: 'database', title: 'Cases db', encrypted: true, lastOpenedAt: 50, updatedAt: 50 }),
      page('canvas', { kind: 'canvas', title: 'Map canvas', lastOpenedAt: 40, updatedAt: 40 }),
      page('locked', { title: 'Locked page', encrypted: true, lastOpenedAt: 30, updatedAt: 30 }),
      page('plain', { title: 'Plain', lastOpenedAt: 20, updatedAt: 20 }),
      // never opened but just edited: Home keeps it, palette cannot
      page('fresh', { title: 'Fresh edit', updatedAt: 95 }),
      page('trashed-journal', {
        kind: 'journal',
        title: 'Trashed journal',
        lastOpenedAt: 99,
        updatedAt: 99,
        trashedAt: 100,
      }),
    ].map((p) => [p.id, p]),
  );

// the exact Home.tsx recent derivation
const homeRecent = (pages: Record<string, PageMeta>) =>
  [...livePages(pages)]
    .filter((p) => p.kind !== 'journal' && p.kind !== 'templates')
    .sort((a, b) => Math.max(b.lastOpenedAt ?? 0, b.updatedAt) - Math.max(a.lastOpenedAt ?? 0, a.updatedAt))
    .slice(0, 6);

// the exact CommandPalette.tsx empty-query recent derivation
const paletteRecent = (pages: Record<string, PageMeta>) =>
  livePages(pages)
    .filter((p) => p.lastOpenedAt !== null)
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    .slice(0, 6);

describe('wave52 Home vs palette recent kind fork (registered, not fixed)', () => {
  it('Home drops containers at any depth and backfills; palette keeps them and they eat slots', () => {
    const pages = fixture();
    expect(homeRecent(pages).map((p) => p.id)).toEqual([
      'fresh',
      'daily',
      'archived',
      'template-child',
      'db',
      'canvas',
    ]);
    expect(paletteRecent(pages).map((p) => p.id)).toEqual([
      'journal',
      'nested-journal',
      'templates',
      'daily',
      'archived',
      'template-child',
    ]);
    // container titles still surface on Home as the ancestor path of
    // their children, exactly as palette detail shows them
    const dailyPath = ancestorsOf(pages, 'daily').reverse().map(displayTitle).join(' / ');
    expect(dailyPath).toBe('Journal');
    expect(ancestorsOf(pages, 'template-child').reverse().map(displayTitle).join(' / ')).toBe(
      'Templates',
    );
  });

  it('encrypted titles fork by kind filter only, never by an encrypted/unreadable policy', () => {
    const pages = Object.fromEntries(
      PAGE_KINDS.map((kind, index) =>
        page(`enc-${kind}`, {
          kind,
          title: `Encrypted ${kind}`,
          encrypted: true,
          lastOpenedAt: 50 - index,
          updatedAt: 50 - index,
        }),
      ).map((p) => [p.id, p]),
    );
    // palette: every kind's encrypted title enters, unmarked
    expect(paletteRecent(pages).map((p) => displayTitle(p))).toEqual([
      'Encrypted page',
      'Encrypted journal',
      'Encrypted templates',
      'Encrypted database',
      'Encrypted canvas',
    ]);
    // Home: journal/templates hidden by kind alone; the rest shown
    expect(homeRecent(pages).map((p) => displayTitle(p))).toEqual([
      'Encrypted page',
      'Encrypted database',
      'Encrypted canvas',
    ]);
    // the recent derivation still forks by kind only (behavioral
    // asserts above); since the 2026-12-21 attachment gate Home also
    // references encrypted/unreadable for exactly one purpose —
    // concealing a locked/unreadable page's cover image — plus the
    // tasks module. Palette still has none at all.
    const home = readFileSync('src/app/components/Home.tsx', 'utf8');
    expect(home).toMatch(/page\.kind !== 'journal' && page\.kind !== 'templates'/);
    expect(home.match(/encrypted/g)).toHaveLength(1);
    expect(home).toMatch(
      /const concealed = getSession\(\)\.unreadable\.has\(page\.id\) \|\| \(page\.encrypted && !state\.docs\[page\.id\]\);/,
    );
    expect(home.match(/unreadable/g)).toHaveLength(2);
    expect(home).toMatch(/collectTasks\(state, getSession\(\)\.unreadable\)/);
    const palette = readFileSync('src/app/components/CommandPalette.tsx', 'utf8');
    // S7: palette search excludes unreadable; recent titles unchanged
    expect(palette).not.toMatch(/kind|encrypted/);
    expect(palette).toMatch(/getSession\(\)\.unreadable\.has\(page\.id\)/);
    expect(palette).toMatch(/icon: pageIcon\(page\)/);
    // marking fork (wave51): Home cards lock-mark via PageIcon
    expect(home).toMatch(/<PageIcon page=\{page\} \/>/);
    expect(readFileSync('src/app/components/Sidebar.tsx', 'utf8')).toMatch(
      /if \(page\.encrypted\) return <Lock/,
    );
  });

  it('kind full set is five; only page encrypts via commands, migrated meta preserves the flag', () => {
    expect(PAGE_KINDS).toEqual(['page', 'journal', 'templates', 'database', 'canvas']);
    expect(readFileSync('src/core/commands.ts', 'utf8')).toMatch(
      /page\.value\.kind !== 'page'\) return fail\('Only ordinary pages can be encrypted\.'\)/,
    );
    // an encrypted page cannot change kind, and only page<->database
    // conversions are supported, so no UI path mints an encrypted
    // container; migrations keep whatever flag the stored meta had
    const session = readFileSync('src/storage/session.ts', 'utf8');
    expect(session).toMatch(/if \(page\.encrypted\) return fail\('An encrypted page cannot change kind\.'\)/);
    expect(readFileSync('src/core/migrations.ts', 'utf8')).toMatch(/encrypted: raw\.encrypted === true/);
  });

  it('container exclusion is presentation-local; navigation surfaces encode no kind filter', () => {
    // Sidebar tree drops containers at root only (nested ones stay),
    // daily pagesMadeOn drops them from a content list
    expect(readFileSync('src/app/components/Sidebar.tsx', 'utf8')).toMatch(
      /parentId !== null \|\| \(page\.kind !== 'journal' && page\.kind !== 'templates'\)/,
    );
    expect(readFileSync('src/core/daily.ts', 'utf8')).toMatch(
      /page\.kind !== 'journal' &&\s+page\.kind !== 'templates'/,
    );
    // search (palette + SearchView + title pickers) never reads kind;
    // graph labels every active page including containers
    expect(readFileSync('src/core/search.ts', 'utf8')).not.toMatch(/\.kind/);
    const graph = readFileSync('src/core/graph.ts', 'utf8');
    expect(graph).toMatch(/activePages\(state\.pages\)/);
    expect(graph).toMatch(/label: displayTitle\(page\)/);
  });
});
