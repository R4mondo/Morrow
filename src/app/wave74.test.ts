import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasBounds, drawCanvas } from './canvasImage';
import { readCanvas, type CanvasData, type CanvasNode } from '../core/canvas';

// wave74 attack surface: drawing ink past its node's box (wave69
// uncertain ④, registered but never attacked). On the canvas the ink
// lives in an svg the size of the node, and the generic card-child rule
// in features.css (.canvas-node > :not(...) x4, specificity 0-5-0)
// gives it overflow: hidden, beating the drawing-specific
// overflow: visible in color.css (0-2-0), so ink outside the box is
// not shown. drawCanvas stroked the same points with no clip at all:
// ink the canvas hides painted into the exported picture (over
// neighbouring cards, up to the picture's margin), and ink further
// out was cut by the picture edge instead of the node box. Points
// reach here unclamped: readStrokes keeps any finite pair, so a
// hand-edited or imported .canvas can put ink anywhere, and shrinking
// a native drawing scales its points but not its stroke width, so
// even native caps can spill past the box the canvas clips to.

interface Stroke {
  path: number[][];
  clip: number[][] | null;
  lineWidth: number;
  alpha: number;
}

function draw(nodes: CanvasNode[]): Stroke[] {
  const strokes: Stroke[] = [];
  let path: number[][] = [];
  let clip: number[][] | null = null;
  const saved: (number[][] | null)[] = [];
  const context = {
    lineWidth: 1,
    globalAlpha: 1,
    scale() {},
    translate() {},
    fillRect() {},
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push([x, y]);
    },
    lineTo(x: number, y: number) {
      path.push([x, y]);
    },
    arcTo(x1: number, y1: number, x2: number, y2: number) {
      path.push([x1, y1], [x2, y2]);
    },
    closePath() {},
    fill() {},
    stroke() {
      strokes.push({
        path: [...path],
        clip: clip && [...clip],
        lineWidth: context.lineWidth,
        alpha: context.globalAlpha,
      });
    },
    setLineDash() {},
    bezierCurveTo() {},
    save() {
      saved.push(clip);
    },
    clip() {
      clip = [...path];
    },
    restore() {
      clip = saved.pop() ?? null;
    },
    drawImage() {},
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText() {},
  };
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  });
  const data: CanvasData = { nodes, edges: [] };
  drawCanvas(data, {
    pageTitle: (id) => id,
    pageText: () => '',
    picture: () => null,
    dark: false,
  });
  return strokes;
}

const drawing = (partial: Partial<CanvasNode>): CanvasNode =>
  ({
    id: 'd',
    type: 'drawing',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    strokes: [{ points: [10, 10, 90, 90], width: 3 }],
    ...partial,
  }) as CanvasNode;

// the clip in force when a stroke was painted, as a bounding box
function clipBox(stroke: Stroke) {
  if (!stroke.clip) return null;
  const xs = stroke.clip.map(([x]) => x!);
  const ys = stroke.clip.map(([, y]) => y!);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

afterEach(() => vi.unstubAllGlobals());

describe('wave74 canvasImage drawing ink attacks', () => {
  it('clips ink crossing out of its node to the node box, as the canvas does', () => {
    // from inside the box to far past the right and bottom edges: the
    // canvas shows only the part inside, the picture must too
    const strokes = draw([drawing({ strokes: [{ points: [50, 50, 500, 50, 500, 500], width: 3 }] })]);
    expect(strokes).toHaveLength(1);
    expect(clipBox(strokes[0]!)).toEqual({ left: 0, top: 0, right: 100, bottom: 100 });
  });

  it('clips ink lying wholly outside its node, negative side included', () => {
    // a stroke the canvas never shows at all must not paint into the
    // picture just because it falls inside the margin or crosses it
    const strokes = draw([
      drawing({
        x: 200,
        y: 200,
        strokes: [
          { points: [-500, -500, -30, -30], width: 3 },
          { points: [10, 10, 90, 10], width: 3 },
        ],
      }),
    ]);
    expect(strokes).toHaveLength(2);
    for (const stroke of strokes)
      expect(clipBox(stroke)).toEqual({ left: 200, top: 200, right: 300, bottom: 300 });
  });

  it('clips a wide stroke whose caps spill past the box', () => {
    // width is clamped to 80 on load, so a stroke along the edge
    // spills 40px each way; the canvas clips that spill at the box
    const strokes = draw([
      drawing({ strokes: [{ points: [0, 50, 100, 50], width: 80, highlighter: true }] }),
    ]);
    expect(strokes[0]!.lineWidth).toBe(80);
    expect(clipBox(strokes[0]!)).toEqual({ left: 0, top: 0, right: 100, bottom: 100 });
  });

  it('pins what already worked: bounds ignore far ink, inside ink is untouched', () => {
    // clipped ink needs no bigger picture: bounds stay node + margin
    // however far the points stray
    const data: CanvasData = {
      nodes: [drawing({ strokes: [{ points: [50, 50, 100000, -100000], width: 3 }] })],
      edges: [],
    };
    expect(canvasBounds(data)).toEqual({ x: -40, y: -40, width: 180, height: 180 });
    // ink inside the box is stroked at its own points, unmoved
    const strokes = draw([drawing({ x: 10, y: 20 })]);
    expect(strokes[0]!.path).toEqual([
      [20, 30],
      [100, 110],
    ]);
    // and a hand-edited file really can carry the far points here:
    // readCanvas keeps finite pairs unclamped
    const read = readCanvas(
      {
        nodes: [
          {
            id: 'd',
            type: 'drawing',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            strokes: [{ points: [50, 50, 500, 50], width: 3 }],
          },
        ],
        edges: [],
      },
      () => null,
    );
    const node = read!.nodes[0]!;
    expect(node.type === 'drawing' && node.strokes[0]!.points).toEqual([50, 50, 500, 50]);
  });

  it('gives each drawing its own clip and leaks none onto the next card', () => {
    const strokes = draw([
      drawing({ id: 'd1', x: 0, y: 0 }),
      drawing({ id: 'd2', x: 300, y: 0, width: 50, height: 60 }),
      {
        id: 't',
        type: 'text',
        text: 'after',
        x: 0,
        y: 200,
        width: 100,
        height: 100,
      } as CanvasNode,
    ]);
    // two ink strokes, then the text card's border: each ink under its
    // own node's clip, the border under no clip at all
    expect(strokes).toHaveLength(3);
    expect(clipBox(strokes[0]!)).toEqual({ left: 0, top: 0, right: 100, bottom: 100 });
    expect(clipBox(strokes[1]!)).toEqual({ left: 300, top: 0, right: 350, bottom: 60 });
    expect(strokes[2]!.clip).toBeNull();
  });

  it('survives the smallest node and an empty drawing without unbalancing state', () => {
    // 20x20 is the floor readCanvas admits; the corner radius equals
    // half the box there and the clip must still be the box
    const strokes = draw([
      drawing({ width: 20, height: 20, strokes: [{ points: [0, 0, 20, 20], width: 3 }] }),
      drawing({ id: 'empty', x: 100, strokes: [] }),
      {
        id: 't',
        type: 'text',
        text: 'after',
        x: 0,
        y: 200,
        width: 100,
        height: 100,
      } as CanvasNode,
    ]);
    expect(strokes).toHaveLength(2);
    expect(clipBox(strokes[0]!)).toEqual({ left: 0, top: 0, right: 20, bottom: 20 });
    expect(strokes[1]!.clip).toBeNull();
  });

  it('keeps highlighter alpha per stroke under the clip', () => {
    const strokes = draw([
      drawing({
        strokes: [
          { points: [10, 10, 90, 10], width: 20, highlighter: true },
          { points: [10, 30, 90, 30], width: 3 },
        ],
      }),
    ]);
    expect(strokes.map((stroke) => stroke.alpha)).toEqual([0.35, 1]);
    for (const stroke of strokes)
      expect(clipBox(stroke)).toEqual({ left: 0, top: 0, right: 100, bottom: 100 });
  });
});
