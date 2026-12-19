// a canvas drawn as a picture by morrow itself, card by card, for systems whose web view can't be
// photographed, such as macos. it reads the same cards, lines and ink the canvas shows
import type { CanvasData, CanvasEdge, CanvasNode, CanvasSide } from '../core/canvas';

const PRESETS: Record<string, string> = {
  '1': '#e5484d',
  '2': '#e8803a',
  '3': '#d6a72a',
  '4': '#4d9a5c',
  '5': '#3f9bb3',
  '6': '#8b5fc7',
};
const MARGIN = 40;
// a canvas larger than this is drawn smaller, so the picture stays a size any app opens
const MAX_SIDE = 8000;
const FONT = '-apple-system, "Segoe UI", Inter, sans-serif';
// the label fonts, shared by the bounds measure and the draw so the two
// can never disagree about how wide a label is (wave72)
const GROUP_LABEL_FONT = `600 15px ${FONT}`;
const EDGE_LABEL_FONT = `13px ${FONT}`;
// breathing room kept around a label that reaches past the margin
const LABEL_PAD = 10;

export interface CanvasImageOptions {
  // the title of a page a card shows, and its text under the title
  pageTitle: (id: string) => string;
  pageText: (id: string) => string;
  // a picture a file card shows, already loaded, or null for its name only
  picture: (path: string) => HTMLImageElement | ImageBitmap | null;
  dark: boolean;
}

export function colourOf(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  if (PRESETS[color]) return PRESETS[color];
  // only the lengths css has (3/4/6/8), in long form: a 5 or 7 digit hex
  // assigned to a canvas style is silently ignored and the previous style
  // leaks in, and the short forms break the alpha pair tintOf appends.
  // a hand-edited or imported canvas file can carry any of them (wave69)
  if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return fallback;
  return color.length <= 5 ? `#${[...color.slice(1)].map((digit) => digit + digit).join('')}` : color;
}

// a colour at a set opacity, as a hex alpha pair; a colour that already
// carries alpha has it replaced rather than appended to (wave69)
export function tintOf(color: string, alpha: string): string {
  return color.length === 9 ? `${color.slice(0, 7)}${alpha}` : `${color}${alpha}`;
}

// how wide a label draws in a font: measured on a real canvas where one
// exists, estimated on the safe side where none does (tests, no web view)
export type MeasureLabel = (text: string, font: string) => number;

let measureContext: CanvasRenderingContext2D | null | undefined;
const defaultMeasure: MeasureLabel = (text, font) => {
  if (measureContext === undefined) {
    measureContext =
      typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  }
  if (!measureContext) return estimateLabelWidth(text, font);
  measureContext.font = font;
  return measureContext.measureText(text).width;
};

// a grapheme at a full em, wide ones a little more: wider than any real
// glyph in these fonts, so an estimate only ever adds picture, never clips
function estimateLabelWidth(text: string, font: string): number {
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 13);
  const wide =
    /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
  const pieces = graphemeSegmenter
    ? [...graphemeSegmenter.segment(text)].map((part) => part.segment)
    : [...text];
  return pieces.reduce((sum, piece) => sum + size * (wide.test(piece) ? 1.1 : 1), 0);
}

// the area everything on the canvas covers
export function canvasBounds(
  data: CanvasData,
  measure: MeasureLabel = defaultMeasure,
): { x: number; y: number; width: number; height: number } {
  if (data.nodes.length === 0) return { x: 0, y: 0, width: 400, height: 300 };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  // label rectangles as drawn, unioned with the margin box below: a group
  // label runs nowrap from its group's left edge and an edge label sits
  // centred on its curve, so either can reach past the margin and be
  // clipped from the picture while the canvas shows it whole (wave69
  // ①②, wave72). a label inside the margin changes nothing
  const labels: { left: number; top: number; right: number; bottom: number }[] = [];
  for (const node of data.nodes) {
    left = Math.min(left, node.x);
    top = Math.min(top, node.y);
    right = Math.max(right, node.x + node.width);
    bottom = Math.max(bottom, node.y + node.height);
    if (node.type === 'group' && node.label) {
      labels.push({
        left: node.x + 4 - LABEL_PAD,
        top: node.y - 6 - 15 - LABEL_PAD,
        right: node.x + 4 + measure(node.label, GROUP_LABEL_FONT) + LABEL_PAD,
        bottom: node.y - 6 + LABEL_PAD,
      });
    }
  }
  // an edge leaving from an outer side bends past its cards by more than
  // the margin, so its control points count towards the area too; the
  // curve itself stays inside them (wave69)
  const byId = new Map(data.nodes.map((node) => [node.id, node]));
  for (const edge of data.edges) {
    const from = byId.get(edge.fromNode);
    const to = byId.get(edge.toNode);
    if (!from || !to) continue;
    const { a, b, c1, c2 } = edgeCurve(from, to, edge);
    left = Math.min(left, c1.x, c2.x);
    top = Math.min(top, c1.y, c2.y);
    right = Math.max(right, c1.x, c2.x);
    bottom = Math.max(bottom, c1.y, c2.y);
    if (edge.label) {
      const mid = edgeMidpoint(a, b, c1, c2);
      const half = (measure(edge.label, EDGE_LABEL_FONT) + 12) / 2 + LABEL_PAD;
      labels.push({
        left: mid.x - half,
        top: mid.y - 11 - LABEL_PAD,
        right: mid.x + half,
        bottom: mid.y + 11 + LABEL_PAD,
      });
    }
  }
  let boxLeft = left - MARGIN;
  let boxTop = top - MARGIN;
  let boxRight = right + MARGIN;
  let boxBottom = bottom + MARGIN;
  for (const label of labels) {
    boxLeft = Math.min(boxLeft, label.left);
    boxTop = Math.min(boxTop, label.top);
    boxRight = Math.max(boxRight, label.right);
    boxBottom = Math.max(boxBottom, label.bottom);
  }
  return { x: boxLeft, y: boxTop, width: boxRight - boxLeft, height: boxBottom - boxTop };
}

// the point halfway along an edge's curve, where its label sits
function edgeMidpoint(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c1: { x: number; y: number },
  c2: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x,
    y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y,
  };
}

function anchor(node: CanvasNode, side: CanvasSide): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: node.x + node.width / 2, y: node.y };
    case 'bottom':
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left':
      return { x: node.x, y: node.y + node.height / 2 };
    default:
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

function facing(node: CanvasNode, other: CanvasNode): CanvasSide {
  const dx = other.x + other.width / 2 - (node.x + node.width / 2);
  const dy = other.y + other.height / 2 - (node.y + node.height / 2);
  if (Math.abs(dx) / node.width > Math.abs(dy) / node.height) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'bottom' : 'top';
}

const NORMAL: Record<CanvasSide, { x: number; y: number }> = {
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

// the bezier an edge is drawn as: its two anchors and control points
function edgeCurve(from: CanvasNode, to: CanvasNode, edge: CanvasEdge) {
  const fromSide = edge.fromSide ?? facing(from, to);
  const toSide = edge.toSide ?? facing(to, from);
  const a = anchor(from, fromSide);
  const b = anchor(to, toSide);
  const bend = Math.min(150, Math.max(30, Math.hypot(b.x - a.x, b.y - a.y) / 2));
  return {
    a,
    b,
    c1: { x: a.x + NORMAL[fromSide].x * bend, y: a.y + NORMAL[fromSide].y * bend },
    c2: { x: b.x + NORMAL[toSide].x * bend, y: b.y + NORMAL[toSide].y * bend },
  };
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

// words wrapped to a width, as many lines as fit the height
// a run of words in one style, such as a heading or a line of a card
interface Block {
  text: string;
  font: string;
  color: string;
  lineHeight: number;
}

// a line reads from the right when its first strong character does,
// as it does on the canvas under dir="auto": a leading bidi mark
// counts (right-to-left and arabic letter marks read right, a
// left-to-right mark reads left whatever follows), and so does a
// letter of any right-to-left script, not only arabic and hebrew —
// the ranges past the presentation forms are the blocks whose letters
// are all right-to-left or arabic-letter class, Adlam and Hanifi
// Rohingya among the living ones (wave69 ⑥, wave75)
function startsRightToLeft(text: string): boolean {
  for (const char of text) {
    if (char === '\u200e') return false;
    if (char === '\u200f' || char === '\u061c') return true;
    if (/\p{L}/u.test(char)) {
      return /[֐-ࣿיִ-﷿ﹰ-ﻼ\u{10800}-\u{10fff}\u{1e800}-\u{1eeff}]/u.test(char);
    }
  }
  return false;
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function firstGrapheme(text: string): string {
  if (graphemeSegmenter) return graphemeSegmenter.segment(text)[Symbol.iterator]().next().value!.segment;
  return [...text][0] ?? '';
}

// the longest run of whole graphemes from the start of text that fits the
// room, or '' when even the first grapheme does not
function takeGraphemes(context: CanvasRenderingContext2D, text: string, room: number): string {
  let taken = '';
  const pieces = graphemeSegmenter
    ? [...graphemeSegmenter.segment(text)].map((part) => part.segment)
    : [...text];
  for (const piece of pieces) {
    if (context.measureText(taken + piece).width > room) break;
    taken += piece;
  }
  return taken;
}

// blocks one under the other, each wrapped to the width, as many lines as fit the height
function drawBlocks(
  context: CanvasRenderingContext2D,
  blocks: Block[],
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  let top = y;
  const bottom = y + height;
  for (const block of blocks) {
    context.font = block.font;
    context.fillStyle = block.color;
    const rtl = startsRightToLeft(block.text);
    context.direction = rtl ? 'rtl' : 'ltr';
    context.textAlign = rtl ? 'right' : 'left';
    const left = rtl ? x + width : x;
    let current = '';
    const flush = () => {
      if (top + block.lineHeight <= bottom + 2) context.fillText(current, left, top);
      top += block.lineHeight;
      current = '';
    };
    for (const word of block.text.split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (context.measureText(next).width <= width) {
        current = next;
        continue;
      }
      if (context.measureText(word).width <= width) {
        flush();
        current = word;
        continue;
      }
      // a word wider than the card breaks across lines, as it does on the
      // canvas under overflow-wrap: anywhere, instead of running whole
      // under the card's clip and losing its tail from the picture
      // (wave69 ③, wave71). it fills the rest of the current line first,
      // and breaks between graphemes so combining marks and joined emoji
      // are never split
      let rest = word;
      while (rest) {
        const prefix = current ? `${current} ` : '';
        const room = width - context.measureText(prefix).width;
        if (context.measureText(rest).width <= room) {
          current = prefix + rest;
          break;
        }
        const chunk = takeGraphemes(context, rest, room);
        if (!chunk && current) {
          flush();
          continue;
        }
        // a single grapheme wider than the card still goes down whole;
        // the clip takes it as it did before, but the loop moves on
        const piece = chunk || firstGrapheme(rest);
        current = prefix + piece;
        rest = rest.slice(piece.length);
        if (rest) flush();
      }
    }
    flush();
    if (top >= bottom) break;
  }
  context.direction = 'ltr';
  context.textAlign = 'left';
}

// a text card's markdown as blocks: headings larger and bolder, list items with a bullet, the rest plain
function textBlocks(text: string, font: string, color: string): Block[] {
  return text.split('\n').map((line) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const size = level === 1 ? 24 : level === 2 ? 20 : 17;
      return { text: plainText(heading[2]!), font: `700 ${size}px ${font}`, color, lineHeight: size + 8 };
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const words = bullet ? `•  ${plainText(bullet[1]!)}` : plainText(line);
    return { text: words || ' ', font: `15px ${font}`, color, lineHeight: 21 };
  });
}

// markdown marks a text card's words may carry, left off so the picture reads cleanly.
// what is not a mark stays: an image reads by its alt text rather than
// a stray bang, an escaped mark and the contents of a code span are
// literal characters, a link destination may carry balanced
// parentheses or a title without leaving a tail, and marks that are
// not emphasis — intraword underscores in a name, spaced markers in
// arithmetic — are the words themselves (wave69 ⑥, wave75)
function plainText(text: string): string {
  // literal stretches are held aside under a sentinel the line does
  // not contain, so no later pass can read marks into them
  const held: string[] = [];
  let sentinel = '\ue000';
  while (text.includes(sentinel)) sentinel += '\ue000';
  const hold = (value: string) => {
    held.push(value);
    return `${sentinel}${held.length - 1}\ue001`;
  };
  const destination = String.raw`\(\s*(?:<[^>]*>|(?:[^()\s]+(?:\([^()]*\)[^()\s]*)*)?)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`;
  const bracketed = String.raw`((?:[^[\]]|\[[^\]]*\])*)`;
  const out = text
    // a code span quotes its contents, marks and all; a run of
    // backticks is closed by the same run
    .replace(/(`+)(.+?)\1/g, (_, _ticks: string, code: string) =>
      hold(
        code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()
          ? code.slice(1, -1)
          : code,
      ),
    )
    // an escaped punctuation mark is that character, not a mark
    .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, (_, char: string) => hold(char))
    .replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, page: string, alias?: string) =>
      // an embed size is not a caption
      alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : page,
    )
    .replace(
      /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g,
      (_, page: string, alias?: string) => alias ?? page,
    )
    .replace(new RegExp(String.raw`!\[${bracketed}\]${destination}`, 'g'), '$1')
    .replace(new RegExp(String.raw`\[${bracketed}\]${destination}`, 'g'), '$1')
    // an autolink reads as its address
    .replace(/<((?:[a-z][a-z0-9+.-]{1,31}:[^<>\s]*)|(?:[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+))>/gi, '$1')
    // emphasis only where the marks hug their words; underscores also
    // only at a word's edge, so a name keeps its own
    .replace(/\*\*\*([^\s*]|[^\s*].*?[^\s*])\*\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])___([^\s_]|[^\s_].*?[^\s_])___(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\*\*([^\s*]|[^\s*].*?[^\s*])\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__([^\s_]|[^\s_].*?[^\s_])__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/~~([^\s~]|[^\s~].*?[^\s~])~~/g, '$1')
    .replace(/==([^\s=]|[^\s=].*?[^\s=])==/g, '$1')
    .replace(/(?<!\*)\*(?!\*)(\S(?:[^*]*?\S)?)(?<!\*)\*(?!\*)/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?!_)(\S(?:[^_]*?\S)?)(?<!_)_(?![\p{L}\p{N}_])/gu, '$1');
  return out.replace(
    new RegExp(`${sentinel}(\\d+)\ue001`, 'g'),
    (_, index: string) => held[Number(index)] ?? '',
  );
}

export function drawCanvas(data: CanvasData, options: CanvasImageOptions): HTMLCanvasElement {
  const bounds = canvasBounds(data);
  const scale = Math.min(2, MAX_SIDE / Math.max(bounds.width, bounds.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  const context = canvas.getContext('2d')!;
  context.scale(scale, scale);
  context.translate(-bounds.x, -bounds.y);
  const text = options.dark ? '#e8e6e3' : '#1f1f1f';
  const muted = options.dark ? '#9b9a97' : '#787774';
  const card = options.dark ? '#262626' : '#ffffff';
  const border = options.dark ? '#3a3a3a' : '#e3e2de';
  context.fillStyle = options.dark ? '#191919' : '#f7f6f3';
  context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  const font = FONT;

  // groups first, behind everything else
  for (const node of data.nodes.filter((item) => item.type === 'group')) {
    // a group of its own colour has a solid edge in it, a plain one a light dashed edge as on the canvas
    const color = colourOf(node.color, muted);
    roundedRect(context, node.x, node.y, node.width, node.height, 12);
    context.fillStyle = tintOf(color, '14');
    context.fill();
    context.strokeStyle = node.color ? color : border;
    context.lineWidth = node.color ? 1.5 : 1.25;
    if (!node.color) context.setLineDash([6, 5]);
    context.stroke();
    context.setLineDash([]);
    if (node.type === 'group' && node.label) {
      context.fillStyle = color;
      context.font = GROUP_LABEL_FONT;
      context.textBaseline = 'bottom';
      context.fillText(node.label, node.x + 4, node.y - 6);
    }
  }

  // the lines between cards, under the cards
  const byId = new Map(data.nodes.map((node) => [node.id, node]));
  for (const edge of data.edges) {
    const from = byId.get(edge.fromNode);
    const to = byId.get(edge.toNode);
    if (!from || !to) continue;
    const { a, b, c1, c2 } = edgeCurve(from, to, edge);
    const color = colourOf(edge.color, muted);
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, b.x, b.y);
    context.stroke();
    const arrow = (tip: { x: number; y: number }, from: { x: number; y: number }) => {
      const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
      context.beginPath();
      context.moveTo(tip.x, tip.y);
      context.lineTo(tip.x - 11 * Math.cos(angle - 0.45), tip.y - 11 * Math.sin(angle - 0.45));
      context.lineTo(tip.x - 11 * Math.cos(angle + 0.45), tip.y - 11 * Math.sin(angle + 0.45));
      context.closePath();
      context.fill();
    };
    if (edge.toEnd !== 'none') arrow(b, c2);
    if (edge.fromEnd === 'arrow') arrow(a, c1);
    if (edge.label) {
      const mid = edgeMidpoint(a, b, c1, c2);
      context.font = EDGE_LABEL_FONT;
      const width = context.measureText(edge.label).width + 12;
      context.fillStyle = options.dark ? '#191919' : '#f7f6f3';
      context.fillRect(mid.x - width / 2, mid.y - 11, width, 22);
      context.fillStyle = muted;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(edge.label, mid.x, mid.y);
      context.textAlign = 'left';
    }
  }

  for (const node of data.nodes) {
    if (node.type === 'group') continue;
    if (node.type === 'drawing') {
      // ink is clipped to the node's box, as on the canvas, where the
      // drawing's svg is the node's size and overflow: hidden wins the
      // cascade for it: points a hand-edited file put outside the box
      // (readStrokes keeps any finite pair), or caps spilling past it
      // after a shrink scaled the points but not the stroke width, are
      // not shown there and must not paint into the picture either,
      // over neighbouring cards or up to the picture's edge (wave69
      // ④, wave74)
      context.save();
      roundedRect(context, node.x, node.y, node.width, node.height, 10);
      context.clip();
      for (const stroke of node.strokes) {
        context.strokeStyle = colourOf(stroke.color, text);
        context.globalAlpha = stroke.highlighter ? 0.35 : 1;
        context.lineWidth = stroke.width;
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.beginPath();
        for (let index = 0; index < stroke.points.length; index += 2) {
          const x = node.x + stroke.points[index]!;
          const y = node.y + stroke.points[index + 1]!;
          if (index === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.stroke();
        context.globalAlpha = 1;
      }
      context.restore();
      continue;
    }
    const color = node.color ? colourOf(node.color, border) : null;
    roundedRect(context, node.x, node.y, node.width, node.height, 10);
    context.fillStyle = color ? tintOf(color, '22') : card;
    context.fill();
    context.fillStyle = card;
    context.globalCompositeOperation = 'destination-over';
    context.fill();
    context.globalCompositeOperation = 'source-over';
    context.strokeStyle = color ?? border;
    context.lineWidth = color ? 2 : 1;
    context.stroke();
    context.save();
    roundedRect(context, node.x, node.y, node.width, node.height, 10);
    context.clip();
    context.textBaseline = 'top';
    const pad = 14;
    const area = [node.x + pad, node.y + pad, node.width - pad * 2, node.height - pad * 2] as const;
    if (node.type === 'text') {
      drawBlocks(context, textBlocks(node.text, font, text), ...area);
    } else if (node.type === 'page') {
      // its title and as much of its text as fits, as the card shows them
      drawBlocks(
        context,
        [
          { text: options.pageTitle(node.pageId), font: `600 17px ${font}`, color: text, lineHeight: 26 },
          ...options
            .pageText(node.pageId)
            .split('\n')
            .filter((line) => line.trim())
            .map((line) => ({ text: line, font: `14px ${font}`, color: muted, lineHeight: 20 })),
        ],
        ...area,
      );
    } else if (node.type === 'link') {
      drawBlocks(context, [{ text: node.url, font: `14px ${font}`, color: muted, lineHeight: 20 }], ...area);
    } else if (node.type === 'file') {
      const image = options.picture(node.file);
      if (image) {
        const ratio = Math.min(node.width / image.width, node.height / image.height);
        const w = image.width * ratio;
        const h = image.height * ratio;
        context.drawImage(image, node.x + (node.width - w) / 2, node.y + (node.height - h) / 2, w, h);
      } else {
        const name = node.file.split('/').pop() ?? node.file;
        drawBlocks(context, [{ text: name, font: `14px ${font}`, color: text, lineHeight: 20 }], ...area);
      }
    }
    context.restore();
  }
  return canvas;
}

// a picture the page's menu asked for, taken by the canvas once its page is open. it waits here rather
// than in an event alone, since the canvas may not be on screen yet when the menu is used. the wait is
// bounded: when the canvas never mounts (its page unreadable or gone, navigation gone elsewhere) an
// unbounded request would fire on some later unrelated open and save a picture nobody asked for then,
// so a request only lives long enough for the navigation it rode in on to mount its canvas, lazy
// chunk and all (wave69 ⑤, wave73). the monotonic clock, so a wall-clock change cannot revive it
const REQUEST_TTL_MS = 30_000;
let wanted: { pageId: string; at: number } | null = null;

export function requestCanvasImage(pageId: string): void {
  wanted = { pageId, at: performance.now() };
  window.dispatchEvent(new CustomEvent('morrow:canvas-image'));
}

export function takeCanvasImageRequest(pageId: string): boolean {
  if (!wanted) return false;
  if (performance.now() - wanted.at > REQUEST_TTL_MS) {
    wanted = null;
    return false;
  }
  if (wanted.pageId !== pageId) return false;
  wanted = null;
  return true;
}
