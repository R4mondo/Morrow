// wave49 (kimi26): wave48 uncertain① bases runBase — runBase already
// skips encrypted pages (an encoded exclusion policy, as in tasks/
// cards/tags) but not unreadable ones, so a page corrupted in-session
// kept its retained doc's properties/tags aggregating into base rows
// while the same page at load showed an empty shell. Same aggregation
// + path-fork criterion as wave48 definite; the owner-self-check
// exception does not hold where the surface already excludes the
// unlocked-encrypted counterpart. Graph/Journal encode no such
// exclusion (encrypted pages appear there by design), so they stay
// registered uncertain, not fixed here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runBase } from '../core/bases';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave49 runBase excludes unreadable pages like encrypted ones', () => {
  const acme = page('acme', { title: 'SecretAcme', extra: { deal: 'acme-secret-value' } });
  const vault = page('vault', { title: 'SecretVault', encrypted: true, extra: { deal: 'vault-secret' } });
  const open = page('open', { extra: { deal: 'open-value' } });
  const state: WorkspaceState = {
    pages: Object.fromEntries([acme, vault, open].map((p) => [p.id, p])),
    docs: {
      acme: doc('retained #acmesecret'),
      vault: doc('unlocked #vaultsecret'),
      open: doc('open #opensecret'),
    },
  };
  const source = `views:\n  - type: table\n    name: Deals\n    order: [file.name, deal]\n`;

  it('unreadable retained doc contributes no row (encrypted already skipped)', () => {
    const [view] = runBase(source, state, {
      pathOf: () => null,
      unreadable: new Set(['acme']),
    });
    expect(view!.error).toBeNull();
    expect(view!.rows.map((row) => row.pageId)).toEqual(['open']);
    expect(JSON.stringify(view!.rows)).not.toContain('acme-secret-value');
  });

  it('the sole production caller passes the session unreadable set', () => {
    expect(readFileSync('src/app/editor/bases.ts', 'utf8')).toMatch(
      /runBase\(source, getState\(\), \{[^}]*unreadable: session\.unreadable/,
    );
  });
});
