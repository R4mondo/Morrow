import { describe, expect, it } from 'vitest';
import { canvasBounds } from './canvasImage';
import type { CanvasData } from '../core/canvas';

// wave72 attack surface: group/edge label width in canvasBounds (wave69
// uncertain ①②, registered and evidenced but never attacked: a group label
// is drawn nowrap from the group's left edge and an edge label centred on
// the curve, so a label wider than its group, or wider than a short edge,
// runs past the bounds margin and the exported picture clips text the
// canvas itself shows whole). The injected measure is ten pixels per
// grapheme, as in wave71.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const measure = (text: string) => [...segmenter.segment(text)].length * 10;

describe('wave72 canvasImage label bounds attacks', () => {
  it('covers a group label wider than its group', () => {
    // drawn at x+4 in 600 15px, thirty graphemes measure 300px, so the
    // label ends at 304 while the old bounds stopped at 100+40
    const data: CanvasData = {
      nodes: [{ id: 'g', type: 'group', label: 'x'.repeat(30), x: 0, y: 0, width: 100, height: 100 }],
      edges: [],
    };
    const bounds = canvasBounds(data, measure);
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(304);
    expect(bounds).toEqual({ x: -40, y: -40, width: 354, height: 180 });
  });

  it('covers an edge label wider than its short edge, both ways', () => {
    // the curve midpoint is (150, 50); a forty-grapheme label with its
    // backing plate spans 150±206, past both cards and the margin
    const data: CanvasData = {
      nodes: [
        { id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 },
        { id: 'b', type: 'text', text: 'two', x: 200, y: 0, width: 100, height: 100 },
      ],
      edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'y'.repeat(40) }],
    };
    const bounds = canvasBounds(data, measure);
    expect(bounds.x).toBeLessThanOrEqual(-56);
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(356);
    expect(bounds).toEqual({ x: -66, y: -40, width: 432, height: 180 });
  });

  it('measures labels in the fonts they are drawn in', () => {
    // measuring a 600 15px group label at a smaller font would
    // underestimate it and clip again, so the fonts must match the draw
    const fonts: string[] = [];
    const recording = (text: string, font: string) => {
      fonts.push(font);
      return measure(text);
    };
    canvasBounds(
      {
        nodes: [
          { id: 'g', type: 'group', label: 'group', x: 0, y: 0, width: 100, height: 100 },
          { id: 'a', type: 'text', text: 'one', x: 0, y: 200, width: 100, height: 100 },
        ],
        edges: [{ id: 'e', fromNode: 'g', toNode: 'a', label: 'edge' }],
      },
      recording,
    );
    expect(fonts.some((font) => font.startsWith('600 15px'))).toBe(true);
    expect(fonts.some((font) => font.startsWith('13px'))).toBe(true);
  });

  it('pins what already worked: short labels and a dangling edge label', () => {
    // a label that fits inside the margin changes nothing
    expect(
      canvasBounds(
        {
          nodes: [{ id: 'g', type: 'group', label: 'hi', x: 0, y: 0, width: 100, height: 100 }],
          edges: [],
        },
        measure,
      ),
    ).toEqual({ x: -40, y: -40, width: 180, height: 180 });
    // an edge to a missing card draws no label and widens nothing
    expect(
      canvasBounds(
        {
          nodes: [{ id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 }],
          edges: [{ id: 'e', fromNode: 'a', toNode: 'gone', label: 'y'.repeat(40) }],
        },
        measure,
      ),
    ).toEqual({ x: -40, y: -40, width: 180, height: 180 });
    // a short edge label between facing cards: bounds unchanged
    expect(
      canvasBounds(
        {
          nodes: [
            { id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 },
            { id: 'b', type: 'text', text: 'two', x: 400, y: 0, width: 100, height: 100 },
          ],
          edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'link' }],
        },
        measure,
      ),
    ).toEqual({ x: -40, y: -40, width: 580, height: 180 });
  });

  it('estimates on the safe side when no canvas can measure', () => {
    // no injected measure and no document in this environment, so the
    // estimate path runs: it must cover the true width of wide glyphs
    // (Han at a full 15px em), of the widest latin letters, and count
    // graphemes rather than code points so combining marks and joined
    // emoji are not charged twice
    const group = (label: string) =>
      canvasBounds({
        nodes: [{ id: 'g', type: 'group', label, x: 0, y: 0, width: 100, height: 100 }],
        edges: [],
      });
    const han = group('漢'.repeat(30));
    expect(han.x + han.width).toBeGreaterThanOrEqual(4 + 30 * 15);
    const wide = group('W'.repeat(30));
    expect(wide.x + wide.width).toBeGreaterThanOrEqual(4 + 30 * 14);
    const combining = group('e\u0301'.repeat(30));
    expect(combining.x + combining.width).toBeLessThan(4 + 30 * 15 + 20);
    const joined = group('👨‍👩‍👧'.repeat(30));
    expect(joined.x + joined.width).toBeGreaterThanOrEqual(4 + 30 * 15);
    expect(joined.x + joined.width).toBeLessThan(4 + 30 * 18);
  });

  it('covers labels reaching past other cards and on vertical edges', () => {
    // the group label reaches past a card sitting to its right
    const past = canvasBounds(
      {
        nodes: [
          { id: 'g', type: 'group', label: 'x'.repeat(30), x: 0, y: 0, width: 100, height: 100 },
          { id: 'a', type: 'text', text: 'one', x: 200, y: 0, width: 100, height: 100 },
        ],
        edges: [],
      },
      measure,
    );
    expect(past.x + past.width).toBeGreaterThanOrEqual(304);
    // a vertical edge's long label reaches left past the margin
    const vertical = canvasBounds(
      {
        nodes: [
          { id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 },
          { id: 'b', type: 'text', text: 'two', x: 0, y: 200, width: 100, height: 100 },
        ],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'y'.repeat(40) }],
      },
      measure,
    );
    expect(vertical.x).toBeLessThanOrEqual(50 - 206);
    // a self-loop label sits above its card, inside the curve's bounds
    const loop = canvasBounds(
      {
        nodes: [{ id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 }],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'a', label: 'loop' }],
      },
      measure,
    );
    expect(loop.y).toBeLessThanOrEqual(-22.5 - 11);
    // a label ending exactly at the margin edge changes nothing
    expect(
      canvasBounds(
        {
          nodes: [{ id: 'g', type: 'group', label: 'x'.repeat(12), x: 0, y: 0, width: 100, height: 100 }],
          edges: [],
        },
        () => 126,
      ),
    ).toEqual({ x: -40, y: -40, width: 180, height: 180 });
  });
});
