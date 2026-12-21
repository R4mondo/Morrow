// 2026-12-21 (kimi26) P1-1/P1-2 attack regressions, written red:
// P1-1 quoteLevel did not check encrypted, so a locked page's quote
// travelled at its explicit low level. P1-2 askAi never received the
// session's unreadable set, so a corrupted page's retained doc was
// retrieved and sent at its explicit level.
import { describe, expect, it } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { askAi, quoteLevel, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
  return {
    id,
    parentId: null,
    title,
    icon: null,
    kind: 'page',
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
    extra,
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({
    read: async () => text,
    write: async (t) => {
      text = t;
    },
  });
}

describe('P1-1 quoteLevel encrypted gate', () => {
  it('a quote from an encrypted page is L3 whatever its label says', () => {
    const locked = { ...page('locked', 'Locked Note', { classification: 'L0' }), encrypted: true };
    const state: WorkspaceState = { pages: { locked }, docs: { locked: doc('lockedfact') } };
    expect(quoteLevel(state, { text: 'lockedfact', pageId: 'locked' })).toBe('L3');
  });

  it('a quote from an unreadable page is L3 whatever its label says', () => {
    const broken = page('broken', 'Broken Note', { classification: 'L0' });
    const state: WorkspaceState = { pages: { broken }, docs: { broken: doc('brokenfact') } };
    expect(quoteLevel(state, { text: 'brokenfact', pageId: 'broken' }, new Set(['broken']))).toBe('L3');
  });
});

describe('P1-2 askAi unreadable gate', () => {
  it('an unreadable page retained in state is never retrieved or sent', async () => {
    const broken = page('broken', 'Broken Note', { classification: 'L0' });
    const pub = page('pub', 'Procedural Order', { classification: 'L1' });
    const state: WorkspaceState = {
      pages: { broken, pub },
      docs: {
        broken: doc('The brokenfact reserve figure is 410000.'),
        pub: doc('The hearing is listed in London.'),
      },
    };
    const bodies: string[] = [];
    const result = await askAi({
      state,
      question: 'What is the brokenfact reserve figure?',
      mode: 'demo',
      log: memoryLog(),
      unreadable: new Set(['broken']), history: [],
      config: { ...readAiConfig({}), cloudEndpoint: 'https://example.invalid/v1' },
      fetchImpl: async (_u, init) => {
        bodies.push(String(init.body));
        return new Response(JSON.stringify({ choices: [{ message: { content: 'answer [1].' } }] }), {
          status: 200,
        });
      },
    });
    expect(bodies.join('')).not.toContain('brokenfact');
    expect(bodies.join('')).not.toContain('410000');
    expect(result.sources.map((s) => s.pageId)).not.toContain('broken');
  });
});
