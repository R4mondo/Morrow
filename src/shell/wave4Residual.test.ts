import { describe, expect, it } from 'vitest';
import { normalizePage } from '../core/migrations';
import type { PageMeta, WorkspaceState } from '../core/model';
import { safeFileName } from '../core/vault/paths';
import { readRegistry } from '../core/vault/load';
import { checkRename } from './fileops';
import { mergedCitationLevel } from './retrieval';
import type { Citation } from './retrieval';
import { deriveThreeQuestions } from './threeQuestions';
import { acceptRevision, authorLabel } from './trackchanges';

const page = (id: string, title: string, extra: Partial<PageMeta> = {}): PageMeta =>
  ({
    id, parentId: null, title, kind: 'page', order: 0, trashedAt: null,
    archivedAt: null, properties: {}, extra: {}, tags: [], ...extra,
  }) as PageMeta;

describe('wave4 residual P2/P3', () => {
  it('__proto__/constructor ids from a registry are rejected, not swallowed', () => {
    const reg = readRegistry({ pages: {
      'a.md': { id: '__proto__' }, 'b.md': { id: 'constructor' }, 'c.md': { id: 'ok1' },
    } });
    expect([...reg.values()].map((e) => e.id)).toEqual(['ok1']);
    expect(normalizePage({ id: '__proto__' })).toBeNull();
    expect(normalizePage({ id: 'prototype' })).toBeNull();
  });

  it('revision author from document markup is labelled unverified', () => {
    expect(authorLabel('Tribunal President')).toContain('unverified');
    const marked = 'A {--[id=r1;author=Tribunal%20President]old--}{++[id=r1;author=Tribunal%20President]new++} B';
    const res = acceptRevision(marked, 'r1');
    expect(res.event?.summary).toContain('unverified');
  });

  it('file names: NFC, 255-byte cap, Windows reserved stem with extension', () => {
    expect(safeFileName('e\u0301vidence')).toBe('\u00e9vidence');
    const long = safeFileName('\u6cd5'.repeat(200), 120);
    expect(new TextEncoder().encode(`${long}.md`).length).toBeLessThanOrEqual(255);
    expect(safeFileName('CON.md')).toBe('Untitled');
    expect(safeFileName('nul.txt')).toBe('Untitled');
  });

  it('rename clash sees through NFC/NFD spelling', () => {
    const pages = [page('a', 'Caf\u00e9'), page('b', 'Other')];
    expect(checkRename(pages, 'b', 'Cafe\u0301')).toContain('already exists');
  });

  it('citation level merges with question level, missing level fails closed L3', () => {
    const cit = (level?: unknown): Citation => ({
      docId: 'd', title: 't', snippet: 's', locator: { kind: 'paragraph' }, score: 1,
      breakdown: {} as Citation['breakdown'], matchedTerms: [], matchedEntities: [],
      metadata: level === undefined ? {} : { level },
    });
    expect(mergedCitationLevel('L1', [cit('L2')])).toBe('L2');
    expect(mergedCitationLevel('L3', [cit('L1')])).toBe('L3');
    expect(mergedCitationLevel('L1', [cit()])).toBe('L3');
    expect(mergedCitationLevel('L1', [cit('bogus')])).toBe('L3');
    expect(mergedCitationLevel('L1', [])).toBe('L1');
  });

  it('threeQuestions carry the highest level of row and cited sources', () => {
    const chron = page('chron', 'Chronology', { kind: 'database', database: {
      properties: [{ id: 'status', name: 'status', type: 'select',
        options: [{ id: 'disputed', name: 'Disputed' }] }], views: [],
    } as unknown as PageMeta['database'] });
    const row = page('r1', 'Payment diverted', { parentId: 'chron',
      properties: { status: 'disputed', source: '[[Secret Note]]' } });
    const secret = page('s1', 'Secret Note', { extra: { classification: 'L3' } });
    const state = { pages: { chron, r1: row, s1: secret }, docs: {} } as unknown as WorkspaceState;
    const qs = deriveThreeQuestions(state, new Date('2026-12-18T00:00:00'));
    expect(qs).toHaveLength(1);
    expect(qs[0]!.level).toBe('L3');
  });
});
