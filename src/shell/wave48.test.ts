// wave48 (kimi26): wave47 uncertain② — collectCards/collectTags/search
// aggregation over a retained unreadable doc, plus the encrypted
// counterparts registered 2026-12-19 12:22. collectCards skipped
// encrypted but not unreadable, so a page corrupted in-session kept
// feeding its stale card front/back into Review/Sidebar/pageMenu
// while the same page at load contributed nothing. collectTags/
// pagesWithTag skipped neither, so inline tags of an unreadable
// retained doc and of an unlocked encrypted page aggregated into
// Tags/Sidebar and out over MCP list_tags. MCP search_pages had no
// exclude at all (assistant search_pages has had one since wave22),
// so locked/unreadable titles and tags answered an external caller
// that read_page refuses. Database .ics had no encrypted gate: an
// encrypted database/row exported title+date as plain text although
// encrypted pages are "not exported as plain text", and the
// unreadable refusal was a silent return with no feedback.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectCards } from '../core/flashcards';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { collectTags, pagesWithTag } from '../core/tags';

const read = (path: string) => readFileSync(path, 'utf8');
const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave48 aggregation excludes unreadable and encrypted pages', () => {
  const acme = page('acme', { title: 'SecretAcme' });
  const vault = page('vault', { title: 'SecretVault', encrypted: true });
  const open = page('open');
  const state: WorkspaceState = {
    pages: Object.fromEntries([acme, vault, open].map((p) => [p.id, p])),
    docs: {
      acme: doc('secret-acme-q :: secret-acme-a #acmesecret'),
      vault: doc('secret-vault-q :: secret-vault-a #vaultsecret'),
      open: doc('open-q :: open-a #opensecret'),
    },
  };

  it('collectCards skips the unreadable retained doc (encrypted already skipped)', () => {
    const cards = collectCards(state, new Set(['acme']));
    expect(cards.map((card) => card.front)).toEqual(['open-q']);
  });

  it('collectTags/pagesWithTag skip unreadable and encrypted pages', () => {
    expect(collectTags(state, new Set(['acme'])).map((entry) => entry.tag)).toEqual(['opensecret']);
    expect(pagesWithTag(state, 'vaultsecret', new Set(['acme']))).toEqual([]);
    expect(pagesWithTag(state, 'acmesecret', new Set(['acme']))).toEqual([]);
    expect(pagesWithTag(state, 'opensecret', new Set(['acme'])).map((p) => p.id)).toEqual(['open']);
  });

  it('every collectCards/collectTags/pagesWithTag caller passes the unreadable set', () => {
    expect(read('src/app/components/ReviewView.tsx')).toMatch(
      /collectCards\(state, getSession\(\)\.unreadable\)/,
    );
    expect(read('src/app/components/Sidebar.tsx')).toMatch(
      /collectCards\(state, getSession\(\)\.unreadable\)/,
    );
    expect(read('src/app/components/Sidebar.tsx')).toMatch(
      /collectTags\(state, getSession\(\)\.unreadable\)/,
    );
    expect(read('src/app/components/pageMenu.ts')).toMatch(
      /collectCards\(getState\(\), getSession\(\)\.unreadable\)/,
    );
    const tagsView = read('src/app/components/TagsView.tsx');
    expect(tagsView).toMatch(/collectTags\(state, getSession\(\)\.unreadable\)/);
    expect(tagsView).toMatch(/pagesWithTag\(state, tag, getSession\(\)\.unreadable\)/);
    expect(tagsView).not.toMatch(/collectTags\(state\)/);
    // S1: MCP listTags passes the hidden set (encrypted/unreadable/above-level)
    expect(read('src/mcp/vault.ts')).toMatch(/collectTags\(this\.state, hidden\)/);
  });

  it('MCP search_pages excludes encrypted and unreadable pages like the assistant', () => {
    // S1: exclusion is the visibility verdict (encrypted/unreadable
    // plus classification), defined once in isVisible; patrol 1152
    // B1 widened it to the whole ancestor chain (current, not page)
    const vault = read('src/mcp/vault.ts');
    expect(vault).toMatch(/current\.encrypted \|\|\s+this\.unreadable\.has\(current\.id\)/);
    expect(vault).toMatch(/exclude: \(page\) => !this\.isVisible\(page\)/);
  });

  it('database .ics refuses an encrypted database with feedback and drops encrypted rows', () => {
    const source = read('src/app/components/database/DatabaseView.tsx');
    expect(source).toMatch(/page\?\.encrypted/);
    expect(source).toMatch(/encryptedNotExported/);
    expect(source).toMatch(/!row\.encrypted/);
  });
});
