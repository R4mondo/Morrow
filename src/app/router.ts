import { useMemo, useSyncExternalStore } from 'react';
import type { PageId } from '../core/model';
import { activeHash, getTabs, showInMain, showInSide, subscribeTabs, targetPane } from './tabs';
import type { PaneId } from './tabs';

export type Route =
  | { name: 'home' }
  // anchor is a heading or ^block id to scroll to once the page opens
  | { name: 'page'; id: PageId; find: string | null; anchor?: string | null }
  | { name: 'tasks' }
  | { name: 'templates' }
  | { name: 'journal' }
  | { name: 'trash' }
  | { name: 'archive' }
  | { name: 'files' }
  | { name: 'tags' }
  | { name: 'tag'; tag: string }
  | { name: 'graph'; focus: PageId | null }
  // deck is a page whose cards, with those of the pages inside it, are studied on their own
  | { name: 'review'; deck?: PageId | null }
  | { name: 'search'; query: string };

// a hash is untrusted input (a pasted link, a hand edit, a restored tab) and
// parseRoute runs on render paths, so a segment that is not valid percent
// encoding stands as written instead of throwing the whole view away, the
// way URLSearchParams already treats the query side
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// encodeURIComponent throws on a lone surrogate; degrade it to U+FFFD, as
// URLSearchParams already does for find/anchor, instead of crashing navigate
function encodeSegment(segment: string): string {
  let wellFormed = '';
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    const next = segment.charCodeAt(i + 1);
    if (code >= 0xd800 && code <= 0xdbff && !(next >= 0xdc00 && next <= 0xdfff)) {
      wellFormed += '\uFFFD';
    } else if (
      code >= 0xdc00 &&
      code <= 0xdfff &&
      !(segment.charCodeAt(i - 1) >= 0xd800 && segment.charCodeAt(i - 1) <= 0xdbff)
    ) {
      wellFormed += '\uFFFD';
    } else {
      wellFormed += segment[i];
    }
  }
  return encodeURIComponent(wellFormed);
}

export function parseRoute(hash: string): Route {
  const rest = hash.replace(/^#/, '');
  const mark = rest.indexOf('?');
  const path = mark === -1 ? rest : rest.slice(0, mark);
  const query = mark === -1 ? '' : rest.slice(mark + 1);
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'page' && parts[1]) {
    const params = new URLSearchParams(query);
    const find = params.get('find');
    const anchor = params.get('anchor');
    return { name: 'page', id: decodeSegment(parts[1]), find: find || null, anchor: anchor || null };
  }
  if (parts[0] === 'tasks') return { name: 'tasks' };
  if (parts[0] === 'templates') return { name: 'templates' };
  if (parts[0] === 'journal') return { name: 'journal' };
  if (parts[0] === 'trash') return { name: 'trash' };
  if (parts[0] === 'archive') return { name: 'archive' };
  if (parts[0] === 'files') return { name: 'files' };
  if (parts[0] === 'tags') {
    // a tag may hold empty segments (a//b, /a, a/ are legal tags), so the
    // remainder after tags/ is taken as written, empty segments and all;
    // only a bare tags or tags/ is the list itself
    const remainder = /^\/*tags\/(.*)$/s.exec(path)?.[1];
    if (remainder) return { name: 'tag', tag: remainder.split('/').map(decodeSegment).join('/') };
    return { name: 'tags' };
  }
  if (parts[0] === 'review') return { name: 'review', deck: parts[1] ? decodeSegment(parts[1]) : null };
  if (parts[0] === 'search') return { name: 'search', query: new URLSearchParams(query).get('q') ?? '' };
  if (parts[0] === 'graph') return { name: 'graph', focus: parts[1] ? decodeSegment(parts[1]) : null };
  return { name: 'home' };
}

export function routeHash(route: Route): string {
  switch (route.name) {
    case 'page': {
      const params = new URLSearchParams();
      if (route.find) params.set('find', route.find);
      if (route.anchor) params.set('anchor', route.anchor);
      const query = params.toString();
      return `#/page/${encodeSegment(route.id)}${query ? `?${query}` : ''}`;
    }
    case 'tasks':
      return '#/tasks';
    case 'templates':
      return '#/templates';
    case 'journal':
      return '#/journal';
    case 'trash':
      return '#/trash';
    case 'archive':
      return '#/archive';
    case 'files':
      return '#/files';
    case 'tags':
      return '#/tags';
    case 'tag':
      return `#/tags/${route.tag.split('/').map(encodeSegment).join('/')}`;
    case 'review':
      return route.deck ? `#/review/${encodeSegment(route.deck)}` : '#/review';
    case 'search':
      return route.query ? `#/search?q=${encodeSegment(route.query)}` : '#/search';
    case 'graph':
      return route.focus ? `#/graph/${encodeSegment(route.focus)}` : '#/graph';
    default:
      return '#/';
  }
}

// goes to the side of a split tab that was used last, or the one named
export function navigate(route: Route, options: { replace?: boolean; pane?: PaneId } = {}): void {
  const hash = routeHash(route);
  const pane = options.pane ?? targetPane();
  if (pane === 'side' && getTabs().tabs.find((tab) => tab.id === getTabs().active)?.side) {
    showInSide(hash, options.replace);
    return;
  }
  showInMain(hash, options.replace);
}

export function openPage(id: PageId, find: string | null = null, anchor: string | null = null): void {
  navigate({ name: 'page', id, find, anchor });
}

let cachedHash = '';
let cachedRoute: Route = { name: 'home' };

function snapshot(): Route {
  const hash = window.location.hash;
  if (hash !== cachedHash) {
    cachedHash = hash;
    cachedRoute = parseRoute(hash);
  }
  return cachedRoute;
}

export function useRoute(): Route {
  return useSyncExternalStore((listener) => {
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, snapshot);
}

// the place shown where navigation goes, the side of a split tab when that side is in use
export function useActiveRoute(): Route {
  const hash = useSyncExternalStore((listener) => {
    window.addEventListener('hashchange', listener);
    const stop = subscribeTabs(listener);
    return () => {
      window.removeEventListener('hashchange', listener);
      stop();
    };
  }, activeHash);
  return useMemo(() => parseRoute(hash), [hash]);
}

export function activeRoute(): Route {
  return parseRoute(activeHash());
}
