// Bidirectional cross-reference index (Raymond 2026-12-22, kimi26).
//
// One derived, in-memory edge list over everything that already points
// at a page in the vault, so both directions are a lookup instead of a
// scan per question:
//   file -> who references it   (referencedBy)
//   reference -> source file ¶  (referencesFrom; the edge carries the
//                                locator back to the citing passage)
//
// Edge sources, all read from existing storage — nothing new is
// persisted:
//   body-link  pageLink nodes and #/page/ link marks in a document
//              (core/links linksInDoc finds these; here each keeps its
//              paragraph number, counted like retrieval docSections:
//              nth non-empty paragraph/listItem)
//   property   [[wikilink]] titles inside a page property — the
//              chronology/timetable `source` convention (data.ts
//              sourceLinks) generalised to every text property, plus
//              relation-property values, which store target titles
//              (core/backRelations). Title resolution is exact and
//              unique-only: a duplicated title is ambiguous and
//              resolves to neither page, never a first-match guess.
//   revision   a pending tracked change anchored in a document (the
//              whoop-revisions sidecar, keyed by page id): the
//              annotation references its own document at ¶, and any
//              [[wikilink]] in its note references that page too.
//              Deleted wording never becomes context (final view only,
//              the links.ts S7 rule).
//
// Concealment is inherited, never bypassed. Two scopes:
//   egress (default) — what may leave the vault (AI context, export,
//     disclosure log): the summaryForLog rule. L0/L1 pages only, plus
//     L2 inside a synthetic vault; L3 (every unmarked real page),
//     encrypted and unreadable pages appear in neither direction, and
//     their titles are scrubbed out of surviving contexts and never
//     echoed as unresolved. Archived subtrees are hidden, the shell
//     livePages口径 retrieval/export already use.
//   local — the owner's own workbench view, the backlinksTo口径:
//     L3 pages link normally and archived pages stay linkable, but an
//     encrypted or unreadable page still contributes nothing as a
//     source, and a locked/unreadable target shows nothing. An
//     unlocked encrypted page may be a target (its owner opened it),
//     matching backlinksTo's concealedTarget.
// Trashed subtrees contribute nothing in either scope.
import { inlineText } from '../core/doc';
import { pageIdFromHref } from '../core/links';
import { displayTitle } from '../core/model';
import type { DocNode, PageId, PageMeta, WorkspaceState } from '../core/model';
import { livePages as coreLivePages } from '../core/tree';
import { effectiveLevel, vaultIsSynthetic } from './ai';
import type { CitationLocator } from './retrieval';
import type { DocRevisionState } from './revisionStore';
import { parseRevisions, plainText } from './trackchanges';

export type CrossRefKind = 'body-link' | 'property' | 'revision';
export type CrossRefScope = 'egress' | 'local';

export interface CrossRefEdge {
  kind: CrossRefKind;
  sourceId: PageId;
  sourceTitle: string;
  targetId: PageId;
  targetTitle: string;
  /** where in the source the reference sits: ¶ / field / ¶ of the revision */
  locator: CitationLocator;
  /** final-view citing sentence or annotation note, scrubbed in egress */
  context: string;
  /** revision id, for kind === 'revision' */
  annotationId?: string;
}

export interface CrossRefUnresolved {
  sourceId: PageId;
  field: string;
  title: string;
  reason: 'missing' | 'ambiguous';
}

export interface CrossRefIndex {
  scope: CrossRefScope;
  edges: CrossRefEdge[];
  unresolved: CrossRefUnresolved[];
  bySource: Map<PageId, CrossRefEdge[]>;
  byTarget: Map<PageId, CrossRefEdge[]>;
}

export interface CrossRefOptions {
  scope?: CrossRefScope;
  unreadable?: ReadonlySet<PageId>;
  /** pending revisions by page id (revisionStore sidecar contents) */
  revisions?: Record<PageId, DocRevisionState>;
}

export const referencedBy = (index: CrossRefIndex, targetId: PageId): CrossRefEdge[] =>
  index.byTarget.get(targetId) ?? [];
export const referencesFrom = (index: CrossRefIndex, sourceId: PageId): CrossRefEdge[] =>
  index.bySource.get(sourceId) ?? [];

const WIKILINK = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const wikilinksIn = (value: string): string[] =>
  [...value.matchAll(WIKILINK)].map((m) => m[1]!.trim()).filter(Boolean);
const STAMP_KEY = /^(classification|synthetic)$/i;
const normTitle = (title: string) => title.trim().normalize('NFC').toLowerCase();

interface RawBodyLink {
  targetId: PageId;
  paragraph: number;
  anchor?: string;
  context: string;
}

// documents never change once made (links.ts linkCache口径): the body
// links of each doc, with ¶, are worked out once
const bodyCache = new WeakMap<DocNode, RawBodyLink[]>();

function bodyLinksInDoc(doc: DocNode): RawBodyLink[] {
  const cached = bodyCache.get(doc);
  if (cached) return cached;
  const result: RawBodyLink[] = [];
  let paragraph = 0;
  let heading = '';
  const visitBlock = (block: DocNode) => {
    const targets: PageId[] = [];
    const collect = (node: DocNode) => {
      if (node.type === 'pageLink' && typeof node.attrs?.id === 'string') targets.push(node.attrs.id);
      for (const mark of node.marks ?? []) {
        const id = mark.type === 'link' ? pageIdFromHref(mark.attrs?.href) : null;
        if (id) targets.push(id);
      }
      for (const child of node.content ?? []) collect(child);
    };
    collect(block);
    const context = plainText(inlineText(block)).replace(/\s+/g, ' ').trim();
    if (!context) return;
    paragraph += 1;
    for (const targetId of new Set(targets))
      result.push({ targetId, paragraph, anchor: heading || undefined, context });
  };
  const visit = (node: DocNode) => {
    if (node.type === 'heading') {
      heading = plainText(inlineText(node)).trim();
      return;
    }
    if (node.type === 'paragraph' || node.type === 'listItem') return visitBlock(node);
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  bodyCache.set(doc, result);
  return result;
}

export function buildCrossRefIndex(
  state: WorkspaceState,
  options: CrossRefOptions = {},
): CrossRefIndex {
  const scope = options.scope ?? 'egress';
  const unreadable = options.unreadable ?? new Set<PageId>();
  const syntheticVault = vaultIsSynthetic(state);
  const live = coreLivePages(state.pages); // trashed subtrees out, both scopes
  const byId = new Map(live.map((p) => [p.id, p]));

  const archivedHidden = (page: PageMeta): boolean => {
    let cur: PageMeta | undefined = page;
    const seen = new Set<PageId>();
    while (cur && !seen.has(cur.id)) {
      if (cur.archivedAt !== null) return true;
      seen.add(cur.id);
      cur = cur.parentId ? state.pages[cur.parentId] : undefined;
    }
    return false;
  };
  const levelVisible = (page: PageMeta): boolean => {
    if (scope === 'local') return true;
    const level = effectiveLevel(page, state);
    return level === 'L0' || level === 'L1' || (level === 'L2' && syntheticVault);
  };
  // a source contributes wording, so encrypted (even unlocked) and
  // unreadable sources are out in both scopes (links.ts S7)
  const sourceEligible = (page: PageMeta): boolean =>
    !page.encrypted &&
    !unreadable.has(page.id) &&
    levelVisible(page) &&
    (scope === 'local' || !archivedHidden(page));
  const targetEligible = (page: PageMeta): boolean => {
    if (unreadable.has(page.id)) return false;
    if (page.encrypted)
      // local only, and only while unlocked (doc in memory): the
      // backlinksTo concealedTarget rule; egress never
      return scope === 'local' && !!state.docs[page.id];
    return levelVisible(page) && (scope === 'local' || !archivedHidden(page));
  };

  // scrub: a page that may not be a target in this scope (egress: L3 /
  // locked / unreadable / archived; local: locked / unreadable) must
  // not ride along inside an eligible sentence's or property value's
  // context either — a chronology source field citing three documents
  // would otherwise echo the concealed two beside the visible one
  const concealedTitles = live
    .filter((p) => !targetEligible(p))
    .map((p) => displayTitle(p).trim())
    .filter((t) => t.length >= 3 && t !== 'Untitled')
    .sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => {
    let out = text;
    for (const title of concealedTitles)
      out = out.replace(new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '▮');
    return out;
  };

  // title -> live pages carrying it, for [[wikilink]] / relation values
  const byTitle = new Map<string, PageMeta[]>();
  for (const page of live) {
    const key = normTitle(displayTitle(page));
    const list = byTitle.get(key);
    if (list) list.push(page);
    else byTitle.set(key, [page]);
  }

  const edges: CrossRefEdge[] = [];
  const unresolved: CrossRefUnresolved[] = [];
  const seenEdge = new Set<string>();
  const push = (edge: CrossRefEdge) => {
    const key = [
      edge.kind, edge.sourceId, edge.targetId,
      edge.locator.kind, edge.locator.paragraph ?? '', edge.locator.field ?? '',
      edge.annotationId ?? '',
    ].join('\0');
    if (seenEdge.has(key)) return;
    seenEdge.add(key);
    edges.push({ ...edge, context: scrub(edge.context).slice(0, 300) });
  };
  const pushResolved = (
    source: PageMeta,
    target: PageMeta,
    kind: CrossRefKind,
    locator: CitationLocator,
    context: string,
    annotationId?: string,
  ) => {
    if (!targetEligible(target)) return; // dropped silently: no title echo
    push({
      kind,
      sourceId: source.id,
      sourceTitle: displayTitle(source),
      targetId: target.id,
      targetTitle: displayTitle(target),
      locator,
      context,
      ...(annotationId ? { annotationId } : {}),
    });
  };
  /** resolve a [[title]] / relation title from an eligible source */
  const pushByTitle = (
    source: PageMeta,
    title: string,
    kind: CrossRefKind,
    locator: CitationLocator,
    context: string,
    annotationId?: string,
  ) => {
    const matches = byTitle.get(normTitle(title)) ?? [];
    if (matches.length === 0) {
      // the title names no page in the vault; it is the eligible
      // source's own wording, safe to report as missing
      unresolved.push({ sourceId: source.id, field: locator.field ?? kind, title, reason: 'missing' });
      return;
    }
    if (matches.length > 1) {
      // ambiguous between live pages: resolve to neither. Reported
      // locally only — in egress even confirming the title exists in
      // the vault would leak a concealed page's name
      if (scope === 'local')
        unresolved.push({ sourceId: source.id, field: locator.field ?? kind, title, reason: 'ambiguous' });
      return;
    }
    const target = matches[0]!;
    if (target.id === source.id && kind !== 'revision') return;
    pushResolved(source, target, kind, locator, context, annotationId);
  };

  for (const page of live) {
    if (!sourceEligible(page)) continue;

    // body links, with ¶
    const doc = state.docs[page.id];
    if (doc)
      for (const raw of bodyLinksInDoc(doc)) {
        const target = byId.get(raw.targetId);
        if (!target || target.id === page.id) continue;
        pushResolved(page, target, 'body-link',
          { kind: 'paragraph', paragraph: raw.paragraph, ...(raw.anchor ? { anchor: raw.anchor } : {}) },
          raw.context);
      }

    // property [[wikilinks]] (chronology source etc.) + relation titles
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    for (const [key, value] of Object.entries(page.properties ?? {})) {
      if (STAMP_KEY.test(key) || value === null || value === '') continue;
      const def = parent?.database?.properties.find((d) => d.id === key);
      const strings = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
      for (const raw of strings) {
        const clean = plainText(raw);
        for (const title of wikilinksIn(clean))
          pushByTitle(page, title, 'property', { kind: 'field', field: key }, clean);
        if (def?.type === 'relation' && !clean.includes('[['))
          pushByTitle(page, clean.trim(), 'property', { kind: 'field', field: key }, clean);
      }
    }

    // pending revisions anchored in this page
    const marked = options.revisions?.[page.id]?.marked;
    if (marked)
      for (const rev of parseRevisions(marked)) {
        // ¶ of the annotation: paragraphs of final-view text before it
        const before = plainText(marked.slice(0, rev.start));
        const paragraph = before.split(/\n\s*\n/).filter((b) => b.trim()).length +
          (before.trim() && !/\n\s*\n\s*$/.test(before) ? 0 : 1);
        const locator: CitationLocator = { kind: 'paragraph', paragraph: Math.max(paragraph, 1) };
        const context = (rev.note ?? rev.inserted ?? '').replace(/\s+/g, ' ').trim();
        // the annotation references its own document
        pushResolved(page, page, 'revision', locator, context, rev.id);
        for (const title of wikilinksIn(rev.note ?? ''))
          pushByTitle(page, title, 'revision', locator, context, rev.id);
      }
  }

  const bySource = new Map<PageId, CrossRefEdge[]>();
  const byTarget = new Map<PageId, CrossRefEdge[]>();
  for (const edge of edges) {
    const out = bySource.get(edge.sourceId);
    if (out) out.push(edge);
    else bySource.set(edge.sourceId, [edge]);
    const into = byTarget.get(edge.targetId);
    if (into) into.push(edge);
    else byTarget.set(edge.targetId, [edge]);
  }
  return { scope, edges, unresolved, bySource, byTarget };
}
