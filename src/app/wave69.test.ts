import { describe, expect, it } from 'vitest';
import { canvasBounds, colourOf, tintOf } from './canvasImage';
import type { CanvasData } from '../core/canvas';

// wave69 attack surface: canvasImage (zero true attacks in wave ledgers;
// lineKeys left for a later wave). Colours and geometry reach it through
// readCanvas, which admits any 3-8 digit hex colour from a hand-edited or
// imported .canvas file, and explicit edge sides.
describe('wave69 canvasImage attacks', () => {
  it('expands short hex colours and rejects lengths CSS does not have', () => {
    // #rgb / #rgba are legal CSS but the tint fill appends an alpha pair,
    // so colourOf must hand back the long form for that to stay a colour
    expect(colourOf('#abc', '#000000')).toBe('#aabbcc');
    expect(colourOf('#abcd', '#000000')).toBe('#aabbccdd');
    expect(colourOf('#aabbcc', '#000000')).toBe('#aabbcc');
    expect(colourOf('#aabbccdd', '#000000')).toBe('#aabbccdd');
    // 5 and 7 digit hex are not CSS colours at all: assigning one to a
    // canvas fill/stroke style is silently ignored and the previous
    // style leaks into the picture
    expect(colourOf('#abcde', '#000000')).toBe('#000000');
    expect(colourOf('#abcdef1', '#000000')).toBe('#000000');
  });

  it('keeps the group/card tint a valid colour for a short hex', () => {
    expect(`${colourOf('#abc', '#000000')}14`).toMatch(/^#[0-9a-f]{8}$/i);
  });

  it('covers an edge curve that bends out past the cards', () => {
    // both ends leave from the left, so the bezier bulges 112.5px left of
    // the cards (bend 150); the bounds margin is only 40, so the exported
    // picture used to clip the line the canvas shows whole
    const data: CanvasData = {
      nodes: [
        { id: 'a', type: 'text', text: 'one', x: 0, y: 0, width: 100, height: 100 },
        { id: 'b', type: 'text', text: 'two', x: 0, y: 400, width: 100, height: 100 },
      ],
      edges: [{ id: 'e', fromNode: 'a', toNode: 'b', fromSide: 'left', toSide: 'left' }],
    };
    const bounds = canvasBounds(data);
    expect(bounds.x).toBeLessThanOrEqual(-112.5);
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(100);
  });

  it('replaces alpha instead of appending past it, from any legal length', () => {
    expect(tintOf(colourOf('#aabbccdd', '#000000'), '14')).toBe('#aabbcc14');
    expect(tintOf(colourOf('#abcd', '#000000'), '22')).toBe('#aabbcc22');
    expect(tintOf(colourOf('1', '#000000'), '14')).toBe('#e5484d14');
    expect(colourOf('#ABC', '#000000')).toBe('#AABBCC');
    expect(colourOf('0', '#000000')).toBe('#000000');
    expect(colourOf('#12345g', '#000000')).toBe('#000000');
  });

  it('covers bends on every side and ignores a dangling edge', () => {
    const card = (id: string, x: number, y: number) =>
      ({ id, type: 'text', text: id, x, y, width: 100, height: 100 }) as const;
    // a self-edge loops out of the top of its card
    const loop = canvasBounds({
      nodes: [card('a', 0, 0)],
      edges: [{ id: 'e', fromNode: 'a', toNode: 'a' }],
    });
    expect(loop.y).toBeLessThan(-40);
    // a plain facing edge bends between its cards: bounds unchanged
    expect(
      canvasBounds({
        nodes: [card('a', 0, 0), card('b', 400, 0)],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }],
      }),
    ).toEqual({ x: -40, y: -40, width: 580, height: 180 });
    // an edge to a missing card draws nothing and widens nothing
    expect(
      canvasBounds({
        nodes: [card('a', 0, 0)],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'gone', fromSide: 'left' }],
      }),
    ).toEqual({ x: -40, y: -40, width: 180, height: 180 });
  });

  it('pins what already worked: presets, plain hex, empty canvas', () => {
    expect(colourOf('1', '#000000')).toBe('#e5484d');
    expect(colourOf('#ABCDEF', '#000000')).toBe('#ABCDEF');
    expect(colourOf('red; x', '#000000')).toBe('#000000');
    expect(canvasBounds({ nodes: [], edges: [] })).toEqual({ x: 0, y: 0, width: 400, height: 300 });
  });
});
