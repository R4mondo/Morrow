// Patrol 1332 (kimi26): G1 kept unknown canvas cards carried wording
// in arbitrary fields the carrier never scanned (five-key whitelist),
// so verbatim quoting classified L1; G2 the Whoop shell canvas
// screen opened a locked canvas full-display editable and the canvas
// PagePicker listed/searched locked titles; G3 opening the Custom
// CSS editor permanently trusted the vault before review, with no
// revoke, and the first keystroke previewed foreign CSS live.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { customCssTrusted, trustCustomCss, untrustCustomCss } from '../app/customCss';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { questionLevel } from './ai';
import { docAttrText } from './data';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

function page(id: string, title: string): PageMeta {
  return {
    id,
    parentId: null,
    title,
    icon: null,
    kind: 'canvas',
    order: 0,
    createdAt: 0,
    updatedAt: 0,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags: [],
    properties: {},
    extra: {},
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

const SECRET = 'settlement reserve figure is GBP 410000 exactly';

describe('G1 kept unknown card fields are carrier-scanned deep', () => {
  const boardDoc = (kept: Record<string, unknown>): DocNode => ({
    type: 'doc',
    content: [
      {
        type: 'canvas',
        attrs: { nodes: [], edges: [], keptNodes: [kept], keptEdges: [] },
      } as DocNode,
    ],
  });
  const stateWith = (doc: DocNode): WorkspaceState => ({
    pages: { board: page('board', 'Issue Map') },
    docs: { board: doc },
  });

  it('content/title/nested meta wording quotes at L3, not L1', () => {
    for (const kept of [
      { id: 'k1', type: 'sticky', content: SECRET },
      { id: 'k2', type: 'sticky', title: SECRET },
      { id: 'k3', type: 'sticky', meta: { note: SECRET } },
      { id: 'k4', type: 'sticky', items: [{ caption: SECRET }] },
    ]) {
      const doc = boardDoc(kept);
      expect(docAttrText(doc)).toContain(SECRET);
      expect(questionLevel(stateWith(doc), `quote: ${SECRET}`)).toBe('L3');
    }
  });
});

describe('G2 locked canvas concealed at the CanvasView出口', () => {
  it('CanvasView self-guards unreadable and PagePicker filters locked titles', () => {
    const view = read('../app/components/CanvasView.tsx');
    expect(view).toMatch(/getSession\(\)\.unreadable\.has\(pageId\)/);
    expect(view).toMatch(/findPagesByTitle\(getState\(\), query, 10\)\.filter\(\s*\(page\) => page\.id !== exclude && !getSession\(\)\.unreadable\.has\(page\.id\)/);
  });
});

describe('G3 CSS trust is explicit, revocable, preview gated', () => {
  it('untrust removes the scope', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    trustCustomCss(storage, '/vaults/a');
    expect(customCssTrusted(storage, '/vaults/a')).toBe(true);
    untrustCustomCss(storage, '/vaults/a');
    expect(customCssTrusted(storage, '/vaults/a')).toBe(false);
  });

  it('opening the editor does not trust; trust/untrust are explicit actions', () => {
    const settings = read('../app/components/Settings.tsx');
    const customCss = settings.slice(settings.indexOf('function CustomCss()'));
    // the open/close toggle carries no trust write
    const toggle = customCss.slice(0, customCss.indexOf('</SettingRow>'));
    expect(toggle).not.toMatch(/trustCustomCss/);
    expect(customCss).toMatch(/untrustCustomCss/);
    // preview applies only for a trusted vault
    expect(customCss).toMatch(/if \(trusted\) previewCustomCss/);
  });
});
