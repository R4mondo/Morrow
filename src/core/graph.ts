// the graph of pages joined by links, used by the graph view
import { pagesInCanvas, canvasFromDoc } from './canvas';
import { linksInDoc } from './links';
import { displayTitle } from './model';
import type { PageId, WorkspaceState } from './model';
import { tagsOf } from './tags';
import { activePages, ancestorsOf } from './tree';

export interface GraphNode {
  id: string;
  label: string;
  kind: 'page' | 'tag';
  pageId: PageId | null;
  degree: number;
  // the top level page this node sits under, the graph colours each section differently
  group: string;
}

export interface GraphLink {
  source: string;
  target: string;
  kind: 'link' | 'child' | 'tag';
}

export interface GraphOptions {
  tags: boolean;
  hierarchy: boolean;
  orphans: boolean;
  // only pages within depth links of this page
  focus: PageId | null;
  depth: number;
}

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = {
  tags: false,
  hierarchy: false,
  orphans: true,
  focus: null,
  depth: 1,
};

export function buildGraph(
  state: WorkspaceState,
  options: GraphOptions,
  unreadable: ReadonlySet<PageId> = new Set(),
): { nodes: GraphNode[]; links: GraphLink[] } {
  // S7 (0712 P0-1): encrypted/unreadable pages keep their node (the
  // title is sidebar-visible) but contribute no link/tag/hierarchy
  // edges — their retained doc's relationships and #tags stay inside
  const concealed = (page: { id: PageId; encrypted: boolean }): boolean =>
    page.encrypted || unreadable.has(page.id);
  const pages = activePages(state.pages);
  const live = new Set(pages.map((page) => page.id));
  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const addLink = (source: string, target: string, kind: GraphLink['kind']) => {
    if (source === target) return;
    const key = source < target ? `${source}|${target}` : `${target}|${source}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ source, target, kind });
  };
  const rootOf = (id: PageId) => {
    const chain = ancestorsOf(state.pages, id);
    return chain.length ? chain[chain.length - 1]!.id : id;
  };
  for (const page of pages) {
    // patrol 1312 P2: group named the root ancestor even when that
    // root (or the page itself) is concealed — hierarchy the edges
    // already withhold. Concealed-rooted nodes group under themselves.
    const root = rootOf(page.id);
    // patrol 1412 P1: a concealed mid-ancestor leaks the same
    // hierarchy through group=root; any concealed ancestor groups
    // the node under itself
    const concealedAncestor = ancestorsOf(state.pages, page.id).some((ancestor) =>
      concealed(ancestor),
    );
    nodes.set(page.id, {
      id: page.id,
      label: displayTitle(page),
      kind: 'page',
      pageId: page.id,
      degree: 0,
      group: concealed(page) || concealedAncestor ? page.id : root,
    });
  }
  for (const page of pages) {
    if (concealed(page)) continue;
    const doc = state.docs[page.id];
    if (!doc) continue;
    if (page.kind === 'canvas')
      for (const target of pagesInCanvas(canvasFromDoc(doc)))
        if (live.has(target)) addLink(page.id, target, 'link');
    for (const link of linksInDoc(doc)) if (live.has(link.targetId)) addLink(page.id, link.targetId, 'link');
    if (
      options.hierarchy &&
      page.parentId &&
      live.has(page.parentId) &&
      !concealed(state.pages[page.parentId]!)
    )
      addLink(page.parentId, page.id, 'child');
    if (options.tags) {
      for (const tag of tagsOf(page, doc)) {
        const id = `#${tag.toLowerCase()}`;
        if (!nodes.has(id))
          nodes.set(id, { id, label: `#${tag}`, kind: 'tag', pageId: null, degree: 0, group: id });
        addLink(page.id, id, 'tag');
      }
    }
  }
  for (const link of links) {
    nodes.get(link.source)!.degree++;
    nodes.get(link.target)!.degree++;
  }
  let kept = [...nodes.values()];
  if (options.focus && nodes.has(options.focus)) {
    const near = new Set([options.focus]);
    for (let step = 0; step < Math.max(1, options.depth); step++) {
      for (const link of links) {
        if (near.has(link.source)) near.add(link.target);
        else if (near.has(link.target)) near.add(link.source);
      }
    }
    kept = kept.filter((node) => near.has(node.id));
  } else if (!options.orphans) kept = kept.filter((node) => node.degree > 0);
  const ids = new Set(kept.map((node) => node.id));
  return { nodes: kept, links: links.filter((link) => ids.has(link.source) && ids.has(link.target)) };
}
