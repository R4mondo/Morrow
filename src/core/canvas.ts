// canvases follow the open json canvas format, see jsoncanvas.org
import { isRecord } from './doc';
import type { DocNode, PageId } from './model';

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export const CANVAS_SIDES: readonly CanvasSide[] = ['top', 'right', 'bottom', 'left'];
// json canvas preset colours are the strings 1 to 6, any hex colour is allowed too
export const CANVAS_COLORS = ['1', '2', '3', '4', '5', '6'] as const;

interface CanvasNodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export type CanvasNode =
  | (CanvasNodeBase & { type: 'text'; text: string })
  // a page in the workspace, stored as its path in the file and its id in memory
  | (CanvasNodeBase & { type: 'page'; pageId: PageId; subpath?: string })
  // any other file in the vault, such as an image
  | (CanvasNodeBase & { type: 'file'; file: string; subpath?: string })
  | (CanvasNodeBase & { type: 'link'; url: string })
  | (CanvasNodeBase & { type: 'group'; label?: string })
  // freehand ink, morrow's own addition to json canvas, other apps skip it;
  // keptStrokes are raw strokes past the load cap, written back untouched
  | (CanvasNodeBase & { type: 'drawing'; strokes: CanvasStroke[]; keptStrokes?: unknown[] });

export interface CanvasStroke {
  // x and y pairs relative to the drawing's top left corner
  points: number[];
  width: number;
  color?: string;
  highlighter?: boolean;
  // raw point values past the load cap, written back untouched (wave16)
  keptPoints?: unknown[];
}

const MAX_POINTS = 20_000;
const MAX_STROKES = 2000;

// wave16: the caps bound what is shown/edited, never what is kept.
// Anything past a cap (or not parseable at all) rides along raw in a
// kept* field and is written back verbatim, so a save can no longer
// silently delete cards an external editor put past the cap.
function readStrokes(raw: unknown): { strokes: CanvasStroke[]; kept: unknown[] } {
  if (!Array.isArray(raw)) return { strokes: [], kept: [] };
  const strokes: CanvasStroke[] = [];
  const kept: unknown[] = [];
  for (const item of raw) {
    if (strokes.length >= MAX_STROKES || !isRecord(item) || !Array.isArray(item.points)) {
      kept.push(item);
      continue;
    }
    // wave17: kept points are candidates again — if the stroke now
    // fits under the cap they promote back into the visible points
    const all = [...item.points, ...(Array.isArray(item.keptPoints) ? item.keptPoints : [])];
    const head = all.slice(0, MAX_POINTS * 2);
    const tail = all.slice(MAX_POINTS * 2);
    const points = head.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    );
    if (points.length < 2) {
      kept.push(item);
      continue;
    }
    const stroke: CanvasStroke = {
      points: points.length % 2 ? points.slice(0, -1) : points,
      width: typeof item.width === 'number' && item.width > 0 ? Math.min(80, item.width) : 3,
    };
    // a dropped odd coordinate or non-number in the head is kept too
    const dropped = head.filter((value) => typeof value !== 'number' || !Number.isFinite(value));
    const keptPoints = [...(points.length % 2 ? [points[points.length - 1]] : []), ...dropped, ...tail];
    if (keptPoints.length) stroke.keptPoints = keptPoints;
    const tint =
      typeof item.color === 'string' && (/^[1-6]$/.test(item.color) || /^#[0-9a-f]{3,8}$/i.test(item.color))
        ? item.color
        : undefined;
    if (tint) stroke.color = tint;
    if (item.highlighter === true) stroke.highlighter = true;
    strokes.push(stroke);
  }
  return { strokes, kept };
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: CanvasSide;
  toSide?: CanvasSide;
  fromEnd?: 'none' | 'arrow';
  toEnd?: 'none' | 'arrow';
  color?: string;
  label?: string;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  // S9: the synthetic-demo stamp, stored as a top-level
  // `"synthetic": true` in the .canvas file (other JSON Canvas apps
  // ignore it) and read into the page's extra.synthetic. Only ever
  // true when present; editing the canvas clears it like any page.
  synthetic?: boolean;
  // raw nodes/edges past the load caps or not understood by this build
  // (unknown types, duplicate ids, dangling edges): not shown, never
  // dropped, written back verbatim on save (wave16)
  keptNodes?: unknown[];
  keptEdges?: unknown[];
}

const MAX_NODES = 5000;
const MAX_COORD = 1e7;

export function emptyCanvas(): CanvasData {
  return { nodes: [], edges: [] };
}

export function canvasDoc(data: CanvasData): DocNode {
  return {
    type: 'doc',
    content: [
      {
        type: 'canvas',
        attrs: {
          nodes: data.nodes,
          edges: data.edges,
          ...(data.synthetic ? { synthetic: true } : {}),
          ...(data.keptNodes?.length ? { keptNodes: data.keptNodes } : {}),
          ...(data.keptEdges?.length ? { keptEdges: data.keptEdges } : {}),
        },
      },
    ],
  };
}

export function canvasFromDoc(doc: DocNode | undefined): CanvasData {
  const node = doc?.content?.find((child) => child.type === 'canvas');
  if (!node) return emptyCanvas();
  return (
    readCanvas(
      {
        nodes: node.attrs?.nodes,
        edges: node.attrs?.edges,
        synthetic: node.attrs?.synthetic,
        keptNodes: node.attrs?.keptNodes,
        keptEdges: node.attrs?.keptEdges,
      },
      () => null,
    ) ?? emptyCanvas()
  );
}

const num = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.max(-MAX_COORD, Math.min(MAX_COORD, value))
    : fallback;
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const side = (value: unknown): CanvasSide | undefined =>
  CANVAS_SIDES.includes(value as CanvasSide) ? (value as CanvasSide) : undefined;
const end = (value: unknown): 'none' | 'arrow' | undefined =>
  value === 'none' || value === 'arrow' ? value : undefined;
const color = (value: unknown): string | undefined =>
  typeof value === 'string' && (/^[1-6]$/.test(value) || /^#[0-9a-f]{3,8}$/i.test(value)) ? value : undefined;

// reads either the file format or the in memory shape, resolving file paths to pages when it can.
// wave16: nothing is silently dropped — items past the caps, unknown
// types, duplicate ids and dangling edges are kept raw (keptNodes /
// keptEdges) and written back verbatim, because the next save would
// otherwise delete them from the source file for good.
export function readCanvas(raw: unknown, pageAt: (path: string) => PageId | null): CanvasData | null {
  if (!isRecord(raw)) return null;
  const nodes: CanvasNode[] = [];
  const keptNodes: unknown[] = [];
  const ids = new Set<string>();
  // wave17: kept items are candidates again, after the visible ones —
  // once deletions bring the total under the caps they promote back
  // into view; unknown types, duplicate ids and dangling edges fail
  // the same checks as before and stay kept
  const nodeCandidates = [
    ...(Array.isArray(raw.nodes) ? raw.nodes : []),
    ...(Array.isArray(raw.keptNodes) ? raw.keptNodes : []),
  ];
  for (const item of nodeCandidates) {
    if (
      nodes.length >= MAX_NODES ||
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !item.id ||
      ids.has(item.id)
    ) {
      keptNodes.push(item);
      continue;
    }
    const base: CanvasNodeBase = {
      id: item.id,
      x: num(item.x, 0),
      y: num(item.y, 0),
      width: Math.max(20, num(item.width, 250)),
      height: Math.max(20, num(item.height, 60)),
    };
    const tint = color(item.color);
    if (tint) base.color = tint;
    const subpath = str(item.subpath);
    let node: CanvasNode | null = null;
    if (item.type === 'text') node = { ...base, type: 'text', text: str(item.text) ?? '' };
    else if (item.type === 'page' && typeof item.pageId === 'string')
      node = { ...base, type: 'page', pageId: item.pageId, ...(subpath ? { subpath } : {}) };
    else if (item.type === 'file' && typeof item.file === 'string') {
      const pageId = pageAt(item.file);
      node = pageId
        ? { ...base, type: 'page', pageId, ...(subpath ? { subpath } : {}) }
        : { ...base, type: 'file', file: item.file, ...(subpath ? { subpath } : {}) };
    } else if (item.type === 'link' && typeof item.url === 'string')
      node = { ...base, type: 'link', url: item.url };
    else if (item.type === 'group') {
      const label = str(item.label);
      node = { ...base, type: 'group', ...(label ? { label } : {}) };
    } else if (item.type === 'drawing') {
      const { strokes, kept: keptStrokes } = readStrokes([
        ...(Array.isArray(item.strokes) ? item.strokes : []),
        ...(Array.isArray(item.keptStrokes) ? item.keptStrokes : []),
      ]);
      if (strokes.length)
        node = {
          ...base,
          type: 'drawing',
          strokes,
          ...(keptStrokes.length ? { keptStrokes } : {}),
        };
    }
    if (!node) {
      keptNodes.push(item);
      continue;
    }
    ids.add(node.id);
    nodes.push(node);
  }
  const edges: CanvasEdge[] = [];
  const keptEdges: unknown[] = [];
  const edgeIds = new Set<string>();
  const edgeCandidates = [
    ...(Array.isArray(raw.edges) ? raw.edges : []),
    ...(Array.isArray(raw.keptEdges) ? raw.keptEdges : []),
  ];
  for (const item of edgeCandidates) {
    if (
      edges.length >= MAX_NODES * 2 ||
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      edgeIds.has(item.id) ||
      typeof item.fromNode !== 'string' ||
      typeof item.toNode !== 'string' ||
      !ids.has(item.fromNode) ||
      !ids.has(item.toNode)
    ) {
      keptEdges.push(item);
      continue;
    }
    const edge: CanvasEdge = { id: item.id, fromNode: item.fromNode, toNode: item.toNode };
    const fromSide = side(item.fromSide);
    const toSide = side(item.toSide);
    const fromEnd = end(item.fromEnd);
    const toEnd = end(item.toEnd);
    const tint = color(item.color);
    const label = str(item.label);
    if (fromSide) edge.fromSide = fromSide;
    if (toSide) edge.toSide = toSide;
    if (fromEnd) edge.fromEnd = fromEnd;
    if (toEnd) edge.toEnd = toEnd;
    if (tint) edge.color = tint;
    if (label) edge.label = label;
    edgeIds.add(edge.id);
    edges.push(edge);
  }
  return {
    nodes,
    edges,
    ...(raw.synthetic === true ? { synthetic: true } : {}),
    ...(keptNodes.length ? { keptNodes } : {}),
    ...(keptEdges.length ? { keptEdges } : {}),
  };
}

// the json canvas file, with pages written as the path of their file.
// kept nodes/edges/strokes/points go back verbatim (wave16); a kept
// in-memory page card is still written as its file path.
export function writeCanvas(data: CanvasData, pathOf: (id: PageId) => string | null): string {
  const writeNode = (node: CanvasNode): Record<string, unknown> => {
    const { type, ...rest } = node;
    if (type === 'page') {
      const { pageId, ...base } = rest as Extract<CanvasNode, { type: 'page' }>;
      return { ...base, type: 'file', file: pathOf(pageId) ?? '' };
    }
    if (type === 'drawing') {
      const drawing = node as Extract<CanvasNode, { type: 'drawing' }>;
      const { keptStrokes, strokes, ...base } = drawing;
      return {
        ...base,
        type,
        strokes: [
          ...strokes.map((stroke) => {
            const { keptPoints, points, ...strokeRest } = stroke;
            return { ...strokeRest, points: [...points, ...(keptPoints ?? [])] };
          }),
          ...(keptStrokes ?? []),
        ],
      };
    }
    return { ...rest, type };
  };
  const writeKept = (item: unknown): unknown => {
    if (isRecord(item) && item.type === 'page' && typeof item.pageId === 'string') {
      const { pageId, ...base } = item;
      return { ...base, type: 'file', file: pathOf(pageId) ?? '' };
    }
    return item;
  };
  const nodes = [...data.nodes.map(writeNode), ...(data.keptNodes ?? []).map(writeKept)];
  const edges = [...data.edges, ...(data.keptEdges ?? [])];
  return `${JSON.stringify(
    { nodes, edges, ...(data.synthetic ? { synthetic: true } : {}) },
    null,
    '\t',
  )}\n`;
}

/**
 * Three-way rebase of an in-flight local canvas onto a doc that changed
 * externally while a save was pending (wave10): without it the debounced
 * whole-doc save silently overwrote a card added elsewhere in the
 * 400 ms window. Per node/edge id, against the last saved `base`:
 * external additions land, external edits/deletes of items the local
 * side never touched land, local edits/deletes/additions win (the user
 * is mid-drag), and edges left pointing at a vanished card drop.
 */
export function rebaseCanvas(base: CanvasData, local: CanvasData, external: CanvasData): CanvasData {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const merge = <T extends { id: string }>(baseItems: T[], localItems: T[], externalItems: T[]): T[] => {
    const baseById = new Map(baseItems.map((item) => [item.id, item]));
    const externalById = new Map(externalItems.map((item) => [item.id, item]));
    const out: T[] = [];
    for (const item of localItems) {
      const was = baseById.get(item.id);
      const now = externalById.get(item.id);
      if (was && !now && same(item, was)) continue; // deleted externally, untouched locally
      out.push(was && now && same(item, was) && !same(now, was) ? now : item);
    }
    const localIds = new Set(localItems.map((item) => item.id));
    for (const item of externalItems) {
      if (!baseById.has(item.id) && !localIds.has(item.id)) out.push(item); // added externally
    }
    return out;
  };
  const nodes = merge(base.nodes, local.nodes, external.nodes);
  const alive = new Set(nodes.map((node) => node.id));
  const edges = merge(base.edges, local.edges, external.edges).filter(
    (edge) => alive.has(edge.fromNode) && alive.has(edge.toNode),
  );
  // kept items cannot be edited locally, so an external change to them
  // wins outright; otherwise the local copy rides along (wave16)
  const kept = (baseKept?: unknown[], localKept?: unknown[], externalKept?: unknown[]) =>
    same(externalKept ?? [], baseKept ?? []) ? localKept : externalKept;
  const keptNodes = kept(base.keptNodes, local.keptNodes, external.keptNodes);
  const keptEdges = kept(base.keptEdges, local.keptEdges, external.keptEdges);
  return {
    nodes,
    edges,
    ...(base.synthetic && local.synthetic && external.synthetic ? { synthetic: true } : {}),
    ...(keptNodes?.length ? { keptNodes } : {}),
    ...(keptEdges?.length ? { keptEdges } : {}),
  };
}

export function pagesInCanvas(data: CanvasData): PageId[] {
  const kept = (data.keptNodes ?? []).flatMap((item) =>
    isRecord(item) && item.type === 'page' && typeof item.pageId === 'string' ? [item.pageId] : [],
  );
  return [
    ...new Set([...data.nodes.flatMap((node) => (node.type === 'page' ? [node.pageId] : [])), ...kept]),
  ];
}
