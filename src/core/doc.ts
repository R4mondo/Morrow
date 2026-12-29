import { KNOWN_MARK_TYPES, KNOWN_NODE_TYPES, MAX_DOC_DEPTH, MAX_DOC_NODES } from './model';
import type { DocNode, PageId } from './model';
import { fail, ok } from './result';
import { isReservedRef } from './vault/paths';
import type { Result } from './result';

// checks structure and size only, unknown node types are allowed and preserved
export function validateDoc(value: unknown): Result<DocNode> {
  if (!isRecord(value) || value.type !== 'doc') return fail('Document must be an object of type "doc".');
  let count = 0;
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (depth > MAX_DOC_DEPTH) return fail('Document is nested too deeply.');
    if (++count > MAX_DOC_NODES) return fail('Document is too large.');
    if (!isRecord(node) || typeof node.type !== 'string' || node.type.length === 0) {
      return fail('Document contains an invalid node.');
    }
    if (node.text !== undefined && typeof node.text !== 'string') return fail('Text node has invalid text.');
    if (node.attrs !== undefined && !isRecord(node.attrs)) return fail('Node has invalid attributes.');
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks)) return fail('Node has invalid marks.');
      for (const mark of node.marks) {
        if (!isRecord(mark) || typeof mark.type !== 'string') return fail('Node has an invalid mark.');
      }
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) return fail('Node has invalid content.');
      for (const child of node.content) stack.push({ node: child, depth: depth + 1 });
    }
  }
  return ok(value as unknown as DocNode);
}

// node and mark types this version cannot edit safely
export function findUnknownTypes(doc: DocNode): string[] {
  const unknown = new Set<string>();
  walk(doc, (node) => {
    if (!KNOWN_NODE_TYPES.has(node.type)) unknown.add(node.type);
    for (const mark of node.marks ?? []) if (!KNOWN_MARK_TYPES.has(mark.type)) unknown.add(mark.type);
  });
  return [...unknown];
}

// depth first walk, return false from the visitor to skip children
export function walk(doc: DocNode, visit: (node: DocNode, parent: DocNode | null) => boolean | void): void {
  const stack: Array<{ node: DocNode; parent: DocNode | null }> = [{ node: doc, parent: null }];
  while (stack.length > 0) {
    const { node, parent } = stack.pop()!;
    if (visit(node, parent) === false) continue;
    const children = node.content ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i]!, parent: node });
  }
}

// a date mention as people read it, like Oct 17, 2026
function readableDate(key: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return key;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Patrol 1052 D1/D2: a pageLink's stored label names its target even
// when the target is concealed from the export (encrypted/unreadable/
// trashed — titleOf null). Any text derived from a doc for export
// (plain-text snippets, heading slugs, TOC) must run over a concealed
// copy first, or the label leaks through the derivation while the
// body itself is masked. An alias is the author's own words and
// stays; a visible target takes its current title.
export function concealPageLinks(
  node: DocNode,
  titleOf: (id: PageId) => string | null,
): DocNode {
  if (node.type === 'pageLink' && typeof node.attrs?.id === 'string' && !node.attrs?.alias) {
    const title = titleOf(node.attrs.id);
    return {
      ...node,
      attrs: { ...node.attrs, label: title ?? 'Missing page', target: title ?? 'Missing page' },
    };
  }
  if (!node.content) return node;
  return { ...node, content: node.content.map((child) => concealPageLinks(child, titleOf)) };
}

export function inlineText(node: DocNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'pageLink') return String(node.attrs?.alias ?? node.attrs?.label ?? '');
  if (node.type === 'dateMention')
    return `${readableDate(String(node.attrs?.date ?? ''))}${node.attrs?.time ? ` ${String(node.attrs.time)}` : ''}`;
  if (node.type === 'inlineMath') return String(node.attrs?.latex ?? '');
  if (node.type === 'linkMention') return String(node.attrs?.title || node.attrs?.href || '');
  return (node.content ?? []).map(inlineText).join('');
}

export function docToPlainText(doc: DocNode): string {
  const lines: string[] = [];
  const visit = (node: DocNode) => {
    if (
      node.type === 'paragraph' ||
      node.type === 'heading' ||
      node.type === 'codeBlock' ||
      node.type === 'detailsSummary'
    ) {
      const text = inlineText(node);
      if (text.length > 0) lines.push(text);
      return;
    }
    if (node.type === 'image' && node.attrs?.alt) lines.push(String(node.attrs.alt));
    if (node.type === 'bookmark') lines.push(String(node.attrs?.title || node.attrs?.href || ''));
    if (node.type === 'rawBlock' && node.attrs?.text) lines.push(String(node.attrs.text));
    if (node.type === 'blockMath' && node.attrs?.latex) lines.push(String(node.attrs.latex));
    // canvases are searched by the words on their cards
    if (node.type === 'canvas' && Array.isArray(node.attrs?.nodes)) {
      for (const card of node.attrs.nodes as Array<{ text?: unknown; label?: unknown; url?: unknown }>) {
        for (const value of [card.text, card.label, card.url])
          if (typeof value === 'string' && value) lines.push(value);
      }
    }
    if (node.type === 'fileAttachment' && node.attrs?.name) lines.push(String(node.attrs.name));
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return lines.join('\n');
}

export function isDocEmpty(doc: DocNode): boolean {
  const blocks = doc.content ?? [];
  if (blocks.length === 0) return true;
  if (blocks.length > 1) return false;
  const only = blocks[0]!;
  return only.type === 'paragraph' && (only.content ?? []).length === 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cloneDoc(doc: DocNode): DocNode {
  return JSON.parse(JSON.stringify(doc)) as DocNode;
}

// every stored file a document points at: images, attachments, and
// pictures placed on a canvas (wave15: canvas file nodes were left out,
// so a canvas-only file counted as unused and never travelled)
export function fileIdsInDoc(doc: DocNode): string[] {
  const ids = new Set<string>();
  walk(doc, (node) => {
    if ((node.type === 'image' || node.type === 'fileAttachment') && typeof node.attrs?.fileId === 'string') {
      ids.add(node.attrs.fileId);
    }
    if (node.type === 'canvas') {
      // keptNodes are cards past the load cap (wave16): their files
      // still travel with backups/exports and count as used
      for (const list of [node.attrs?.nodes, node.attrs?.keptNodes]) {
        if (!Array.isArray(list)) continue;
        for (const card of list as Array<{ type?: unknown; file?: unknown }>) {
          if (card?.type === 'file' && typeof card.file === 'string') ids.add(card.file);
        }
      }
    }
  });
  // wave23: references into .morrow/.trash are not attachments; they
  // must not travel in exports or be deleted with a page
  return [...ids].filter((id) => !isReservedRef(id));
}

// rewrites every stored-file reference through map (S5 attachment
// migration): image/attachment fileIds and canvas file cards. A
// reference map leaves undefined keeps its id; the input doc is
// not mutated, and an unchanged doc is returned as itself.
export function mapFileIdsInDoc(
  doc: DocNode,
  map: (fileId: string) => string | undefined,
): DocNode {
  const fixCards = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    let changed = false;
    const next = (list as Array<Record<string, unknown>>).map((card) => {
      if (card?.type !== 'file' || typeof card.file !== 'string') return card;
      const mapped = map(card.file);
      if (mapped === undefined || mapped === card.file) return card;
      changed = true;
      return { ...card, file: mapped };
    });
    return changed ? next : list;
  };
  const visit = (node: DocNode): DocNode => {
    let next = node;
    if (
      (node.type === 'image' || node.type === 'fileAttachment') &&
      typeof node.attrs?.fileId === 'string'
    ) {
      const mapped = map(node.attrs.fileId);
      if (mapped !== undefined && mapped !== node.attrs.fileId)
        next = { ...node, attrs: { ...node.attrs, fileId: mapped } };
    }
    if (node.type === 'canvas' && node.attrs) {
      const nodes = fixCards(node.attrs.nodes);
      const keptNodes = fixCards(node.attrs.keptNodes);
      if (nodes !== node.attrs.nodes || keptNodes !== node.attrs.keptNodes)
        next = { ...next, attrs: { ...next.attrs, nodes, keptNodes } };
    }
    if (node.content?.length) {
      const content = node.content.map(visit);
      if (content.some((child, index) => child !== node.content![index]))
        next = { ...next, content };
    }
    return next;
  };
  return visit(doc);
}

// wave28: unlinks every stored-file reference the caller did not
// bring with it. A restored doc whose backup carried no attachment
// (or a hand-edited one) kept pointing at the missing id — dangling,
// or worse, at whatever different local file held that id, the same
// cross-wiring wave27 fixed for covers. The node stays, alt/name and
// all, as the missing-picture placeholder the editor and the markdown
// serializer already render; a canvas file card becomes a text card
// under the same id so its edges survive. An image's src is dropped
// with its fileId: it was shadowed by the file reference and must not
// go live once that reference is unlinked.
export function dropMissingFileRefs(
  doc: DocNode,
  keep: ReadonlySet<string>,
): { doc: DocNode; dropped: string[] } {
  const dropped: string[] = [];
  const missing = (id: unknown): id is string => typeof id === 'string' && id !== '' && !keep.has(id);
  const fixCards = (list: unknown): unknown =>
    Array.isArray(list)
      ? (list as Array<Record<string, unknown>>).map((card) => {
          if (card?.type !== 'file' || !missing(card.file)) return card;
          dropped.push(card.file);
          const { file, subpath: _subpath, ...rest } = card;
          return { ...rest, type: 'text', text: file };
        })
      : list;
  const visit = (node: DocNode): DocNode => {
    let next = node;
    if ((node.type === 'image' || node.type === 'fileAttachment') && missing(node.attrs?.fileId)) {
      dropped.push(node.attrs!.fileId as string);
      const { src: _src, ...attrs } = node.attrs ?? {};
      next = { ...node, attrs: { ...attrs, fileId: null } };
    }
    if (next.type === 'canvas') {
      next = {
        ...next,
        attrs: {
          ...next.attrs,
          nodes: fixCards(next.attrs?.nodes),
          ...(Array.isArray(next.attrs?.keptNodes) ? { keptNodes: fixCards(next.attrs.keptNodes) } : {}),
        },
      };
    }
    return next.content ? { ...next, content: next.content.map(visit) } : next;
  };
  return { doc: visit(cloneDoc(doc)), dropped };
}

// points images, attachments and canvas file cards at new file ids, for
// files that were stored under a different id (wave15: canvas cards kept
// pointing at the pre-restore id, i.e. at whatever file held it here)
export function remapFileIds(doc: DocNode, ids: ReadonlyMap<string, string>): DocNode {
  if (ids.size === 0) return doc;
  const visit = (node: DocNode): DocNode => {
    let next = node;
    if ((node.type === 'image' || node.type === 'fileAttachment') && typeof node.attrs?.fileId === 'string') {
      const id = ids.get(node.attrs.fileId);
      if (id) next = { ...node, attrs: { ...node.attrs, fileId: id } };
    }
    if (next.type === 'canvas') {
      const remapCards = (list: unknown) =>
        Array.isArray(list)
          ? (list as Array<Record<string, unknown>>).map((card) =>
              card?.type === 'file' && typeof card.file === 'string' && ids.has(card.file)
                ? { ...card, file: ids.get(card.file) }
                : card,
            )
          : list;
      next = {
        ...next,
        attrs: {
          ...next.attrs,
          nodes: remapCards(next.attrs?.nodes),
          ...(Array.isArray(next.attrs?.keptNodes) ? { keptNodes: remapCards(next.attrs.keptNodes) } : {}),
        },
      };
    }
    return next.content ? { ...next, content: next.content.map(visit) } : next;
  };
  return visit(doc);
}
