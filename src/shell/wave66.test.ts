import { describe, expect, it } from 'vitest';

import { parseRoute, routeHash } from '../app/router';
import type { Route } from '../app/router';

// wave66: router (never attacked before; zero mentions in the wave ledgers).
// A hash is untrusted input: it arrives from a pasted/shared link, a hand
// edit, or a tab restored from localStorage, and parseRoute runs on render
// paths (App, TabBar, operations) with no catch. The query side already
// never throws (URLSearchParams leaves a bad % alone and turns a lone
// surrogate into U+FFFD); the path side must not throw either. Tags are
// legal with empty segments (normalizeTag's TAG allows a//b, /a, a/), so a
// tag route must round-trip them, not silently land on a different tag.

describe('wave66 router malformed hashes', () => {
  it('a bad percent in a page/tag/review/graph hash does not throw', () => {
    expect(parseRoute('#/page/100%')).toEqual({
      name: 'page',
      id: '100%',
      find: null,
      anchor: null,
    });
    expect(parseRoute('#/tags/100%')).toEqual({ name: 'tag', tag: '100%' });
    expect(parseRoute('#/review/%zz')).toEqual({ name: 'review', deck: '%zz' });
    expect(parseRoute('#/graph/%')).toEqual({ name: 'graph', focus: '%' });
  });

  it('a truncated utf8 escape does not throw, the raw segment stands', () => {
    expect(parseRoute('#/page/%E0%A4%A')).toMatchObject({ name: 'page', id: '%E0%A4%A' });
    expect(parseRoute('#/tags/a/%E0%A4%A')).toEqual({ name: 'tag', tag: 'a/%E0%A4%A' });
  });

  it('a lone surrogate in a route does not throw on the way to a hash', () => {
    // find/anchor already degrade to U+FFFD via URLSearchParams; the
    // encodeURIComponent fields must degrade the same way, not crash navigate
    expect(parseRoute(routeHash({ name: 'search', query: 'a\uD800b' }))).toEqual({
      name: 'search',
      query: 'a\uFFFDb',
    });
    expect(parseRoute(routeHash({ name: 'page', id: '\uDC00x', find: null }))).toMatchObject({
      id: '\uFFFDx',
    });
    expect(parseRoute(routeHash({ name: 'tag', tag: 'a/\uD800' }))).toEqual({
      name: 'tag',
      tag: 'a/\uFFFD',
    });
    expect(parseRoute(routeHash({ name: 'review', deck: '\uD800' }))).toEqual({
      name: 'review',
      deck: '\uFFFD',
    });
    expect(parseRoute(routeHash({ name: 'graph', focus: '\uD800' }))).toEqual({
      name: 'graph',
      focus: '\uFFFD',
    });
  });
});

describe('wave66 router tag round-trip', () => {
  it('legal tags with empty segments survive the round trip', () => {
    for (const tag of ['a//b', '/a', 'a/', 'a/b', 'project/garden']) {
      expect(parseRoute(routeHash({ name: 'tag', tag }))).toEqual({ name: 'tag', tag });
    }
  });

  it('the tag list itself still parses as the list', () => {
    expect(parseRoute('#/tags')).toEqual({ name: 'tags' });
    expect(parseRoute('#/tags/')).toEqual({ name: 'tags' });
    expect(routeHash({ name: 'tags' })).toBe('#/tags');
  });
});

describe('wave66 router query handling', () => {
  it('a second ? in the query is part of the value, not a truncation', () => {
    expect(parseRoute('#/search?q=what?really')).toEqual({ name: 'search', query: 'what?really' });
    expect(parseRoute('#/page/x?find=a?b&anchor=h')).toEqual({
      name: 'page',
      id: 'x',
      find: 'a?b',
      anchor: 'h',
    });
  });
});

describe('wave66 router excluded pins', () => {
  it('every ordinary route round-trips', () => {
    const routes: Route[] = [
      { name: 'home' },
      { name: 'tasks' },
      { name: 'templates' },
      { name: 'journal' },
      { name: 'trash' },
      { name: 'archive' },
      { name: 'files' },
      { name: 'tags' },
      { name: 'tag', tag: 'café/100% ?#' },
      { name: 'review', deck: null },
      { name: 'review', deck: 'deck/1' },
      { name: 'graph', focus: null },
      { name: 'graph', focus: 'p 1' },
      { name: 'search', query: '' },
      { name: 'search', query: 'a+b & c?' },
      { name: 'page', id: 'a/b%c', find: 'x+y z', anchor: '^block-1' },
      { name: 'page', id: 'plain', find: null, anchor: null },
    ];
    for (const route of routes) {
      const back = parseRoute(routeHash(route));
      if (route.name === 'page') expect(back).toMatchObject(route);
      else expect(back).toEqual(route);
    }
  });

  it('a real surrogate pair is preserved, only lone halves degrade', () => {
    expect(parseRoute(routeHash({ name: 'search', query: 'a\u{1F600}b' }))).toEqual({
      name: 'search',
      query: 'a\u{1F600}b',
    });
    expect(parseRoute(routeHash({ name: 'search', query: '\uD800\uD800\uDC00' }))).toEqual({
      name: 'search',
      query: '\uFFFD\u{10000}',
    });
  });

  it('a segment mixing a good escape with a bad one stands as written', () => {
    expect(parseRoute('#/page/%41%zz')).toMatchObject({ id: '%41%zz' });
    expect(parseRoute('#/page/%2F?find=%zz')).toEqual({
      name: 'page',
      id: '/',
      find: '%zz',
      anchor: null,
    });
  });

  it('slash-only and raw-newline tags still land on themselves', () => {
    expect(parseRoute(routeHash({ name: 'tag', tag: '/' }))).toEqual({ name: 'tag', tag: '/' });
    expect(parseRoute('#/tags/a%2Fb')).toEqual({ name: 'tag', tag: 'a/b' });
    expect(parseRoute('#/tags/a\nb')).toEqual({ name: 'tag', tag: 'a\nb' });
  });

  it('unknown and empty hashes land home, empty find/anchor mean none', () => {
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('#/')).toEqual({ name: 'home' });
    expect(parseRoute('#/nope')).toEqual({ name: 'home' });
    expect(parseRoute('#/page/x?find=&anchor=')).toEqual({
      name: 'page',
      id: 'x',
      find: null,
      anchor: null,
    });
    expect(parseRoute('#/search')).toEqual({ name: 'search', query: '' });
  });
});
