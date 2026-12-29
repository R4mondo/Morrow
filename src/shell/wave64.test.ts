import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReadingPlaceModule from '../app/readingPlace';

// wave64: readingPlace (never attacked before; only named as a candidate in
// the wave63 ledger). Encoded promises: reopening a page carries on where it
// was left (scroll + cursor), "a broken entry only means pages open at the
// top", the most recent page goes last and the oldest are forgotten first
// past MAX_PAGES=300, flushPlaces writes what is still waiting. Load already
// validates every field as a finite number >= 0, so a stored place is meant
// to always be usable by restorePlace (doc.resolve(place.from) etc.).

const KEY = 'morrow.readingPlaces';
const store = new Map<string, string>();

let rp: typeof ReadingPlaceModule;

async function fresh(stored?: string) {
  store.clear();
  if (stored !== undefined) store.set(KEY, stored);
  vi.resetModules();
  rp = await import('../app/readingPlace');
}

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

describe('wave64 readingPlace', () => {
  it('one broken entry does not drag down the entries after it', async () => {
    await fresh(
      JSON.stringify({
        good1: { scroll: 10, from: 1, to: 2 },
        broken: null,
        good2: { scroll: 20, from: 3, to: 4 },
      }),
    );
    expect(rp.readingPlace('good1')).toEqual({ scroll: 10, from: 1, to: 2 });
    expect(rp.readingPlace('broken')).toBeNull();
    expect(rp.readingPlace('good2')).toEqual({ scroll: 20, from: 3, to: 4 });
  });

  it('a non-object stored value means every page opens at the top, nothing throws', async () => {
    for (const stored of ['null', '"text"', '42', '[1,2]']) {
      await fresh(stored);
      expect(rp.readingPlace('any')).toBeNull();
    }
  });

  it('load enforces the 300 cap, forgetting the oldest first', async () => {
    const raw: Record<string, { scroll: number; from: number; to: number }> = {};
    for (let i = 0; i < 305; i++) raw[`p${i}`] = { scroll: i, from: 0, to: 0 };
    await fresh(JSON.stringify(raw));
    expect(rp.readingPlace('p0')).toBeNull();
    expect(rp.readingPlace('p4')).toBeNull();
    expect(rp.readingPlace('p5')).toEqual({ scroll: 5, from: 0, to: 0 });
    expect(rp.readingPlace('p304')).toEqual({ scroll: 304, from: 0, to: 0 });
  });

  it('rememberPlace cannot poison a good place with NaN/negative/infinite fields', async () => {
    await fresh();
    rp.rememberPlace('a', { scroll: 100, from: 5, to: 9 });
    rp.rememberPlace('a', { scroll: Number.NaN });
    rp.rememberPlace('a', { from: -3 });
    rp.rememberPlace('a', { to: Number.POSITIVE_INFINITY });
    expect(rp.readingPlace('a')).toEqual({ scroll: 100, from: 5, to: 9 });
    rp.flushPlaces();
    const saved = JSON.parse(store.get(KEY)!) as Record<string, unknown>;
    expect(saved.a).toEqual({ scroll: 100, from: 5, to: 9 });
  });

  it('an all-invalid rememberPlace creates no entry and evicts nobody', async () => {
    const raw: Record<string, { scroll: number; from: number; to: number }> = {};
    for (let i = 0; i < 300; i++) raw[`p${i}`] = { scroll: i, from: 0, to: 0 };
    await fresh(JSON.stringify(raw));
    rp.rememberPlace('new', { scroll: Number.NaN, from: -1 });
    expect(rp.readingPlace('new')).toBeNull();
    expect(rp.readingPlace('p0')).toEqual({ scroll: 0, from: 0, to: 0 });
  });

  it('cursor positions are whole: fractional from/to never reach doc.resolve', async () => {
    await fresh(JSON.stringify({ a: { scroll: 12.5, from: 3.7, to: 8.2 } }));
    // scrollTop is legitimately fractional and stays; cursor positions floor
    expect(rp.readingPlace('a')).toEqual({ scroll: 12.5, from: 3, to: 8 });
    rp.rememberPlace('b', { scroll: 1, from: 2.9, to: 4.1 });
    expect(rp.readingPlace('b')).toEqual({ scroll: 1, from: 2, to: 4 });
  });

  // second angle, after the fix: identity, ordering, persistence round-trip
  it('__proto__/constructor ids round-trip without polluting anything', async () => {
    await fresh();
    rp.rememberPlace('__proto__', { scroll: 7, from: 1, to: 1 });
    rp.rememberPlace('constructor', { scroll: 8, from: 2, to: 2 });
    rp.flushPlaces();
    const savedText = store.get(KEY)!;
    await fresh(savedText);
    expect(rp.readingPlace('__proto__')).toEqual({ scroll: 7, from: 1, to: 1 });
    expect(rp.readingPlace('constructor')).toEqual({ scroll: 8, from: 2, to: 2 });
    expect(({} as Record<string, unknown>).scroll).toBeUndefined();
  });

  it('re-remembering moves a page to newest, so eviction forgets others first', async () => {
    await fresh();
    for (let i = 0; i < 300; i++) rp.rememberPlace(`p${i}`, { scroll: i });
    rp.rememberPlace('p0', { scroll: 999 });
    rp.rememberPlace('new', { scroll: 1 });
    expect(rp.readingPlace('p0')).toEqual({ scroll: 999, from: 0, to: 0 });
    expect(rp.readingPlace('p1')).toBeNull();
    expect(rp.readingPlace('new')).toEqual({ scroll: 1, from: 0, to: 0 });
  });

  it('partial updates merge, and undefined fields do not erase a good place', async () => {
    await fresh();
    rp.rememberPlace('a', { scroll: 50, from: 4, to: 6 });
    rp.rememberPlace('a', { scroll: 60 });
    expect(rp.readingPlace('a')).toEqual({ scroll: 60, from: 4, to: 6 });
    rp.rememberPlace('a', { scroll: undefined, from: 5 });
    expect(rp.readingPlace('a')).toEqual({ scroll: 60, from: 5, to: 6 });
    rp.flushPlaces();
    await fresh(store.get(KEY)!);
    expect(rp.readingPlace('a')).toEqual({ scroll: 60, from: 5, to: 6 });
  });

  it('storage throwing on read or write keeps the session places, never throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    });
    vi.resetModules();
    rp = await import('../app/readingPlace');
    expect(rp.readingPlace('a')).toBeNull();
    rp.rememberPlace('a', { scroll: 3, from: 1, to: 2 });
    expect(() => rp.flushPlaces()).not.toThrow();
    expect(rp.readingPlace('a')).toEqual({ scroll: 3, from: 1, to: 2 });
  });

  it('the debounced save writes the latest place, flush with nothing waiting writes nothing', async () => {
    vi.useFakeTimers();
    try {
      await fresh();
      rp.flushPlaces();
      expect(store.has(KEY)).toBe(false);
      rp.rememberPlace('a', { scroll: 1 });
      rp.rememberPlace('a', { scroll: 2 });
      expect(store.has(KEY)).toBe(false);
      vi.advanceTimersByTime(400);
      expect(JSON.parse(store.get(KEY)!).a.scroll).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reversed and huge-but-finite places survive as stored; restore clamps to the doc', async () => {
    await fresh(JSON.stringify({ a: { scroll: 1e9, from: 90, to: 10 } }));
    expect(rp.readingPlace('a')).toEqual({ scroll: 1e9, from: 90, to: 10 });
  });
});
