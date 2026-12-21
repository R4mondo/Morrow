// Patrol 1312/1332 P1/P2 residual (kimi26): rollup ceiling rose
// with the requester's container stamp (L1 row in an L3 container
// pulled L3 values); MCP main checked the switch against an
// unresolved vaultPath and opened (writing the registry) before
// the veto; TAG extra resurrected a deleted l3 tag; graph group
// named a concealed root ancestor; the unlocated scope shared
// demo mode / CSS trust / chat across vaults and the chat key
// carried the raw path; aiMode/demoClock read once at mount;
// CUSTOM_CSS_KEY copy outlived its vault; S8 partial decisions
// dropped revisions outside pendingIds into a self-destructing
// sidecar and resolve flushed keystrokes into a false conflict;
// picker listed conceal-masked Untitled rows, formula sample
// previewed a masked row, dueAlerts defaulted unreadable empty.
// Registered, not changed: prop("Links") titles (own-wording
//口径待裁), short-quote carrier threshold, canvas node-id wording.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { customCssTrusted, readCustomCssCopy, trustCustomCss } from '../app/customCss';
import { formulaResult, setRelatedLookup } from '../core/database';
import { buildGraph, DEFAULT_GRAPH_OPTIONS } from '../core/graph';
import { newPageMeta } from '../core/model';
import type { WorkspaceState } from '../core/model';
import { readPageText } from '../core/vault/pageFile';
import type { WorkspaceSession } from '../storage/session';
import { hashText, parseRevisionStore, serializeRevisionStore } from './revisionStore';
import type { DocRevisionState } from './revisionStore';
import { acceptRevision, parseRevisions, plainText } from './trackchanges';
import { applyRevisionDecision } from './typingRevision';
import { readAiModeFor, readDemoClockFor, vaultScope } from './vaultSettings';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

describe('E2 requester ceiling does not rise with its container', () => {
  it('L1 row in an L3 container cannot pull an L3 target value', () => {
    const prop = (id: string, name: string) => ({ id, name, type: 'text' as const, options: [] });
    const secretDb = newPageMeta({
      id: 'secrets',
      parentId: null,
      title: 'Secrets',
      kind: 'database',
      database: { properties: [prop('secret', 'Secret')], views: [] },
    });
    const liveDb = newPageMeta({
      id: 'live',
      parentId: null,
      title: 'Live',
      kind: 'database',
      extra: { classification: 'L3' },
      database: {
        properties: [
          { id: 'links', name: 'Links', type: 'relation' as const, options: [], relation: 'secrets' },
          {
            id: 'roll',
            name: 'Roll',
            type: 'formula' as const,
            options: [],
            formula: 'rollup("Links","Secret","list")',
          },
        ],
        views: [],
      },
    });
    const live = newPageMeta({
      id: 'live-row',
      parentId: 'live',
      title: 'Live row',
      properties: { links: ['Target'] },
      extra: { classification: 'L1' },
    });
    const target = newPageMeta({
      id: 't1',
      parentId: 'secrets',
      title: 'Target',
      properties: { secret: 'SECRET-VALUE' },
      extra: { classification: 'L3' },
    });
    const state: WorkspaceState = {
      pages: Object.fromEntries([secretDb, liveDb, live, target].map((p) => [p.id, p])),
      docs: {},
    };
    setSession({ getState: () => state, unreadable: new Set() } as unknown as WorkspaceSession);
    try {
      const value = formulaResult(live, liveDb.database!.properties[1]!, liveDb.database!).value;
      expect(value).not.toContain('SECRET-VALUE');
    } finally {
      setRelatedLookup(null);
    }
  });
});

describe('TAG extra does not resurrect', () => {
  it('tag/tags case variants union into tags and leave extra clean', () => {
    const page = readPageText('---\nTAG: [l3]\ntags: [l0]\n---\nbody\n');
    expect(page.tags).toContain('l3');
    expect(page.tags).toContain('l0');
    expect(Object.keys(page.extra).map((k) => k.toLowerCase())).not.toContain('tag');
    expect(Object.keys(page.extra).map((k) => k.toLowerCase())).not.toContain('tags');
  });
});

describe('graph group does not name a concealed root', () => {
  it('concealed and concealed-rooted nodes group under themselves', () => {
    const root = newPageMeta({ id: 'root', parentId: null, title: 'Root', encrypted: true });
    const child = newPageMeta({ id: 'child', parentId: 'root', title: 'Child' });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const openChild = newPageMeta({ id: 'open-child', parentId: 'open', title: 'Open Child' });
    const state: WorkspaceState = {
      pages: Object.fromEntries([root, child, open, openChild].map((p) => [p.id, p])),
      docs: {},
    };
    const { nodes } = buildGraph(state, DEFAULT_GRAPH_OPTIONS, new Set(['root']));
    const groupOf = (id: string) => nodes.find((n) => n.id === id)?.group;
    expect(groupOf('root')).toBe('root');
    expect(groupOf('child')).toBe('child');
    expect(groupOf('open-child')).toBe('open');
  });
});

describe('unlocated scope carries no consent across vaults', () => {
  const storageOf = (entries: Record<string, string>) => ({
    getItem: (key: string) => entries[key] ?? null,
    setItem: (key: string, value: string) => {
      entries[key] = value;
    },
    removeItem: (key: string) => {
      delete entries[key];
    },
  });
  it('stored demo does not enter a real unlocated vault; stored local stays', () => {
    const scope = vaultScope(null);
    const demo = storageOf({ [`whoop-ai-mode:${scope}`]: 'demo' });
    expect(readAiModeFor(demo, scope, false)).toBe('local');
    expect(readAiModeFor(demo, scope, true)).toBe('demo');
    const local = storageOf({ [`whoop-ai-mode:${scope}`]: 'local' });
    expect(readAiModeFor(local, scope, true)).toBe('local');
    const clock = storageOf({ [`whoop-demo-today:${scope}`]: '2026-01-01' });
    expect(readDemoClockFor(clock, scope, false)).toBe('');
    expect(readDemoClockFor(clock, scope, true)).toBe('2026-01-01');
  });
  it('CSS trust never persists for an unlocated vault', () => {
    const entries: Record<string, string> = {};
    const storage = storageOf(entries);
    trustCustomCss(storage, null);
    expect(customCssTrusted(storage, null)).toBe(false);
    expect(Object.values(entries).join(' ')).not.toContain(vaultScope(null));
  });
  it('chat save key is hashed and unlocated chats do not persist', () => {
    const chat = read('../app/assistant/chat.ts');
    expect(chat).toContain('vaultScope(location)');
    expect(chat).not.toContain('${SAVE_KEY}:${location');
    expect(chat).toMatch(/if \(!location\) return null/);
  });
});

describe('CUSTOM_CSS copy is scope-tagged', () => {
  it('a copy from another vault scope is not read back', () => {
    const entries: Record<string, string> = {
      'morrow.customCss': JSON.stringify({ scope: 'vOther', css: '.x{}' }),
      'morrow.customCssScope': 'vMine',
    };
    const storage = { getItem: (key: string) => entries[key] ?? null };
    expect(readCustomCssCopy(storage)).toBe('');
    entries['morrow.customCssScope'] = 'vOther';
    expect(readCustomCssCopy(storage)).toBe('.x{}');
    entries['morrow.customCss'] = '.legacy{}';
    expect(readCustomCssCopy(storage)).toBe('');
  });
  it('load clears the copy before the async read', () => {
    const css = read('../app/customCss.ts');
    expect(css).toMatch(/loadCustomCss[\s\S]{0,400}removeItem\(CUSTOM_CSS_KEY\)[\s\S]{0,200}readMeta/);
  });
});

describe('S8 partial decision keeps every remaining revision', () => {
  it('a revision outside pendingIds survives the sidecar round-trip', () => {
    const marked =
      'Alpha {--[id=r1]old1--}{++[id=r1]new1++} beta {--[id=r2]old2--}{++[id=r2]new2++} gamma.';
    const state: DocRevisionState = {
      marked,
      pending: {
        revisionIds: ['r1'],
        baseVersion: 1,
        baseHash: hashText(plainText(marked, 'original')),
        from: 'old1',
        to: 'new1',
        suggestedAt: '2026-12-21T00:00:00.000Z',
        origin: 'ai',
        vaultHash: hashText(plainText(marked, 'original')),
      },
      tracking: true,
    };
    const first = acceptRevision(marked, 'r1');
    const outcome = applyRevisionDecision(state, first.text, first.event!);
    expect(outcome.action).toBe('persist');
    if (outcome.action !== 'persist') return;
    expect(outcome.state.pending?.revisionIds).toEqual(['r2']);
    expect(parseRevisions(outcome.state.marked!).map((r) => r.id)).toEqual(['r2']);
    const reopened = parseRevisionStore(serializeRevisionStore({ doc: outcome.state }));
    expect(reopened.doc?.pending?.revisionIds).toEqual(['r2']);
    expect(reopened.doc?.marked).toContain('new2');
  });
});

describe('wiring pins', () => {
  it('MCP main resolves the vault before the switch check and open', () => {
    const index = read('../mcp/index.ts');
    expect(index).toMatch(/resolveVaultPath\(vaultPath\)[\s\S]*isMcpConfigEnabled\(resolved\)/);
    expect(index).toContain('McpVaultManager.open(resolved)');
  });
  it('aiMode falls back when the vault stops being synthetic', () => {
    const shell = read('./Shell.tsx');
    expect(shell).toMatch(/wasSynthetic[\s\S]{0,400}setAiMode\('local'\)/);
  });
  it('decide flushes and re-reads before judging', () => {
    const shell = read('./Shell.tsx');
    expect(shell).toMatch(/const decide = \(next: string, event: RevisionEvent \| null\) => \{[\s\S]{0,1400}commitEditors\(\)/);
    expect(shell).toMatch(/const decide[\s\S]{0,1600}stateRef\.current/);
  });
  it('picker/sample skip locked rows instead of masking them', () => {
    const picker = read('../app/components/database/PropertyValue.tsx');
    expect(picker).toMatch(/rowsOf\(state, prop\.relation\)\.filter\([\s\S]{0,120}unreadable/);
    const settings = read('../app/components/database/PropertySettings.tsx');
    expect(settings).toMatch(/rowsOf\(state, dbId\)\.find\([\s\S]{0,120}unreadable/);
  });
  it('dueAlerts unreadable is required', () => {
    const alerts = read('../app/formulaAlerts.ts');
    expect(alerts).toMatch(/unreadable: ReadonlySet<PageId>,/);
    expect(alerts).not.toContain('unreadable: ReadonlySet<PageId> = new Set()');
  });
});
