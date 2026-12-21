// Demo registration items (storyboard §8, 2026-12-21): audit pins for
// the import-time Demo->Local flip, and the right-rail main tab name.
// The cancelled "AI Insight" navigation must not echo on camera: the
// main AI tab carries the same display name as every other AI tab.
import { describe, expect, it } from 'vitest';
import type { PageMeta, WorkspaceState } from '../core/model';
import { cloudBlocked, vaultIsSynthetic } from './ai';
import type { Passage } from './ai';
import { addTab, closeTab, defaultTabsState, parseTabsState, RP_MAIN_AI_TAB_ID, serializeTabsState } from './rightpanel';
import { aiModeKey, readAiModeFor, UNLOCATED_SCOPE, vaultScope } from './vaultSettings';

const page = (id: string, extra: Record<string, unknown> = {}): PageMeta =>
  ({
    id,
    parentId: null,
    title: id,
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 0,
    updatedAt: 0,
    extra,
  }) as PageMeta;

const stateOf = (pages: PageMeta[]): WorkspaceState =>
  ({ pages: Object.fromEntries(pages.map((p) => [p.id, p])) }) as WorkspaceState;

const storeOf = (entries: Record<string, string>) => ({
  getItem: (k: string) => entries[k] ?? null,
  setItem: () => {},
  removeItem: () => {},
});

describe('right-rail main tab display name', () => {
  it('defaults to AI (not Insight), matching extra AI tabs', () => {
    const s = defaultTabsState();
    expect(s.tabs[0]).toMatchObject({ id: RP_MAIN_AI_TAB_ID, kind: 'ai', title: 'AI' });
    const extra = addTab(s, 'ai');
    expect(extra.tabs.at(-1)).toMatchObject({ kind: 'ai', title: 'AI 2' });
  });

  it('recreating the main tab and restoring persisted tabs keep the AI name', () => {
    const closed = closeTab(defaultTabsState(), RP_MAIN_AI_TAB_ID);
    expect(addTab(closed, 'ai').tabs.at(-1)).toMatchObject({ id: RP_MAIN_AI_TAB_ID, title: 'AI' });
    const restored = parseTabsState(serializeTabsState(defaultTabsState()));
    expect(restored?.tabs[0]).toMatchObject({ id: RP_MAIN_AI_TAB_ID, title: 'AI' });
  });
});

describe('import-time Demo->Local flip audit', () => {
  it('one unstamped imported page ends the synthetic declaration (flip trigger)', () => {
    const demo = stateOf([page('a', { synthetic: true }), page('b', { synthetic: true })]);
    expect(vaultIsSynthetic(demo)).toBe(true);
    const afterImport = stateOf([
      page('a', { synthetic: true }),
      page('b', { synthetic: true }),
      page('exhibit-1'),
    ]);
    expect(vaultIsSynthetic(afterImport)).toBe(false);
  });

  it('stored Demo does not revive in a real unlocated vault; real vaults default Local', () => {
    const stored = storeOf({ [aiModeKey(UNLOCATED_SCOPE)]: 'demo' });
    expect(readAiModeFor(stored, UNLOCATED_SCOPE, false)).toBe('local');
    expect(readAiModeFor(storeOf({}), vaultScope('/cases/real'), false)).toBe('local');
    // a located vault's own stored Demo is the user's per-vault choice
    const located = vaultScope('/cases/real');
    expect(readAiModeFor(storeOf({ [aiModeKey(located)]: 'demo' }), located, false)).toBe('demo');
  });

  it('even if Demo is toggled back on real material, L3 passages stay cloud-blocked', () => {
    const passages = [
      { level: 'L3' },
      { level: 'L2' },
    ] as Passage[];
    expect(cloudBlocked('demo', passages)).toHaveLength(1);
    expect(cloudBlocked('local', passages)).toHaveLength(0);
  });
});
