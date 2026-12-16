import { describe, expect, it } from 'vitest';
import type { PageMeta } from '../core/model';
import {
  SESSION_KEY,
  clearSession,
  decideRestore,
  parseSession,
  readSession,
  writeSession,
} from './session';
import type { SessionState, SessionStorage } from './session';

const page = (
  id: string,
  title: string,
  extra: Partial<PageMeta> = {},
): PageMeta =>
  ({
    id,
    parentId: null,
    title,
    kind: 'page',
    trashedAt: null,
    archivedAt: null,
    properties: {},
    ...extra,
  }) as PageMeta;

// seed-like vault: evidence + boards, no award document
const seedPages = [
  page('home', 'Home'),
  page('c1', 'C-1 Framework Supply Agreement'),
  page('chron', 'Chronology', { kind: 'database' }),
  page('row1', '2025-04-08 Impersonation email', { parentId: 'chron' }),
];

const session = (extra: Partial<SessionState> = {}): SessionState => ({
  version: 1,
  lastDocId: null,
  screen: null,
  scrollTop: 0,
  updatedAt: 1,
  ...extra,
});

function fakeStorage(): SessionStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe('parseSession', () => {
  it('rejects absent, corrupt, non-object and future-version values', () => {
    expect(parseSession(null)).toBeNull();
    expect(parseSession('')).toBeNull();
    expect(parseSession('{nope')).toBeNull();
    expect(parseSession('[1,2]')).toBeNull();
    expect(parseSession(JSON.stringify({ version: 2, lastDocId: 'c1' }))).toBeNull();
  });

  it('migrates legacy insight/settings landings to the last document', () => {
    for (const screen of ['insight', 'settings', 'bogus']) {
      const parsed = parseSession(
        JSON.stringify({ version: 1, lastDocId: 'c1', screen, scrollTop: 420 }),
      );
      // settings is storable; insight/bogus normalise away, doc survives
      expect(parsed?.lastDocId).toBe('c1');
      expect(parsed?.scrollTop).toBe(420);
      expect(decideRestore(parsed, seedPages)).toMatchObject({
        screen: 'doc',
        openId: 'c1',
        scrollTop: 420,
        restored: true,
        reason: 'last-doc',
      });
    }
  });

  it('sanitises scroll and blank doc ids without dropping the snapshot', () => {
    expect(
      parseSession(JSON.stringify({ version: 1, lastDocId: '  ', screen: 'doc', scrollTop: -5 })),
    ).toMatchObject({ lastDocId: null, screen: 'doc', scrollTop: 0 });
    expect(
      parseSession(JSON.stringify({ version: 1, lastDocId: 'c1', scrollTop: 'far' })),
    ).toMatchObject({ lastDocId: 'c1', scrollTop: 0 });
  });
});

describe('writeSession / readSession / clearSession', () => {
  it('merges patches so a scroll-only write keeps doc and screen', () => {
    const storage = fakeStorage();
    writeSession({ screen: 'doc', lastDocId: 'c1', scrollTop: 0 }, storage, 100);
    const merged = writeSession({ scrollTop: 640 }, storage, 200);
    expect(merged).toMatchObject({ screen: 'doc', lastDocId: 'c1', scrollTop: 640, updatedAt: 200 });
    expect(readSession(storage)).toEqual(merged);
    expect(storage.map.has(SESSION_KEY)).toBe(true);

    clearSession(storage);
    expect(readSession(storage)).toBeNull();
  });

  it('degrades to null when storage is unavailable or throws', () => {
    expect(readSession(null)).toBeNull();
    expect(writeSession({ screen: 'doc', lastDocId: 'c1' }, null)).toBeNull();
    const throwing: SessionStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(readSession(throwing)).toBeNull();
    expect(writeSession({ scrollTop: 10 }, throwing)).toBeNull();
    expect(() => clearSession(throwing)).not.toThrow();
  });
});

describe('decideRestore', () => {
  it('reopens the last document at its scroll position', () => {
    expect(
      decideRestore(session({ screen: 'doc', lastDocId: 'c1', scrollTop: 640 }), seedPages),
    ).toEqual({ screen: 'doc', openId: 'c1', scrollTop: 640, restored: true, reason: 'last-doc' });
  });

  it('restores a board screen with the open-document context kept', () => {
    expect(
      decideRestore(session({ screen: 'chronology', lastDocId: 'c1', scrollTop: 300 }), seedPages),
    ).toEqual({
      screen: 'chronology',
      openId: 'c1',
      scrollTop: 300,
      restored: true,
      reason: 'last-screen',
    });
    // board survives even if the remembered document is gone
    expect(
      decideRestore(session({ screen: 'timetable', lastDocId: 'gone', scrollTop: 300 }), seedPages),
    ).toMatchObject({ screen: 'timetable', openId: null, scrollTop: 300, restored: true });
  });

  it('first visit with no award document lands on Chronology', () => {
    expect(decideRestore(null, seedPages)).toEqual({
      screen: 'chronology',
      openId: null,
      scrollTop: 0,
      restored: false,
      reason: 'default-chronology',
    });
  });

  it('first visit lands on the draft award when the vault has one', () => {
    const pages = [
      ...seedPages,
      page('award', 'Award — Costs'),
      page('draft', 'Draft Award — Findings of Fact'),
    ];
    expect(decideRestore(null, pages)).toMatchObject({
      screen: 'doc',
      openId: 'draft',
      scrollTop: 0,
      restored: false,
      reason: 'default-award-doc',
    });
  });

  it('a deleted/trashed/row document falls back without replaying its scroll', () => {
    const pages = [...seedPages, page('dead', 'Old Draft Award', { trashedAt: 123 })];
    for (const lastDocId of ['gone', 'dead', 'row1', 'chron']) {
      expect(
        decideRestore(session({ screen: 'doc', lastDocId, scrollTop: 900 }), pages),
      ).toMatchObject({ screen: 'chronology', openId: null, scrollTop: 0, restored: false });
    }
    // doc screen with no document at all is not a landing either
    expect(decideRestore(session({ screen: 'doc' }), seedPages)).toMatchObject({
      screen: 'chronology',
      restored: false,
    });
  });

  it('reports an unloaded vault instead of inventing a landing', () => {
    expect(decideRestore(session({ screen: 'doc', lastDocId: 'c1', scrollTop: 10 }), [])).toEqual({
      screen: 'chronology',
      openId: null,
      scrollTop: 0,
      restored: false,
      reason: 'empty-vault',
    });
  });
});
