// @vitest-environment happy-dom
// wave97: editor/CropDialog.tsx (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "CropDialog").
// Encoded promise (dragArea comment): dragging an edge or corner moves it,
// kept inside the picture, and with a ratio the other side follows so the
// shape holds. But the ratio branch always derives height from width, so a
// purely vertical drag is discarded whole: the n/s handles are dead under a
// ratio, and a corner dragged straight up or down does nothing. Shrinking
// under an extreme ratio also lets the derived side fall far below the
// SMALLEST frame the free drag enforces on both sides.
import { describe, expect, it } from 'vitest';
import { dragArea } from './editor/CropDialog';

const inside = (a: { x: number; y: number; w: number; h: number }) => {
  expect(a.x).toBeGreaterThanOrEqual(0);
  expect(a.y).toBeGreaterThanOrEqual(0);
  expect(a.x + a.w).toBeLessThanOrEqual(1 + 1e-9);
  expect(a.y + a.h).toBeLessThanOrEqual(1 + 1e-9);
};

describe('crop frame drag under a ratio', () => {
  it('A1: the north edge dragged up grows the frame, bottom anchored', () => {
    const a = dragArea({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 'n', 0, -0.2, 1, 1);
    expect(a.y).toBeCloseTo(0.05);
    expect(a.h).toBeCloseTo(0.7);
    expect(a.w).toBeCloseTo(0.7);
    expect(a.y + a.h).toBeCloseTo(0.75);
    inside(a);
  });

  it('A2: the south edge dragged down grows the frame, top anchored', () => {
    const a = dragArea({ x: 0.25, y: 0.1, w: 0.5, h: 0.5 }, 's', 0, 0.2, 1, 1);
    expect(a.y).toBeCloseTo(0.1);
    expect(a.h).toBeCloseTo(0.7);
    expect(a.w).toBeCloseTo(0.7);
    inside(a);
  });

  it('A3: a corner dragged straight down grows the frame', () => {
    const a = dragArea({ x: 0, y: 0, w: 0.5, h: 0.5 }, 'se', 0, 0.3, 1, 1);
    expect(a.w).toBeCloseTo(0.8);
    expect(a.h).toBeCloseTo(0.8);
    inside(a);
  });

  it('A4: a corner dragged straight up grows from the opposite corner', () => {
    const a = dragArea({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 'nw', 0, -0.3, 1, 1);
    expect(a.x).toBeCloseTo(0.2);
    expect(a.y).toBeCloseTo(0.2);
    expect(a.w).toBeCloseTo(0.8);
    expect(a.h).toBeCloseTo(0.8);
    inside(a);
  });

  it('A5: shrinking under an extreme ratio keeps both sides at the smallest frame', () => {
    // portrait picture (ratio 0.25), 16:9 crop: factor 0.140625, so the
    // width floor of 0.04 would leave a height of 0.005625
    const start = { x: 0, y: 0, w: 0.8, h: 0.8 * 0.25 / (16 / 9) };
    const a = dragArea(start, 'e', -0.9, 0, 16 / 9, 0.25);
    expect(a.h).toBeGreaterThanOrEqual(0.04 - 1e-9);
    expect(a.w).toBeGreaterThanOrEqual(0.04);
    expect(a.h).toBeCloseTo(a.w * 0.25 / (16 / 9));
    inside(a);
  });

  it('B1: a corner dragged sideways still follows the width (existing)', () => {
    const a = dragArea({ x: 0, y: 0, w: 0.5, h: 0.5 }, 'se', 0.2, 0, 1, 1);
    expect(a.w).toBeCloseTo(0.7);
    expect(a.h).toBeCloseTo(0.7);
  });

  it('B2: growing past the picture refits inside, shape held (existing)', () => {
    const a = dragArea({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 'e', 0.9, 0, 1, 1);
    inside(a);
    expect(a.w).toBeCloseTo(a.h);
    expect(a.x).toBeCloseTo(0.2);
  });

  it('B3: a free north drag moves only the north edge (existing)', () => {
    const a = dragArea({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 'n', 0, -0.1, null, 1);
    expect(a.x).toBeCloseTo(0.2);
    expect(a.y).toBeCloseTo(0.1);
    expect(a.w).toBeCloseTo(0.5);
    expect(a.h).toBeCloseTo(0.6);
  });

  it('C1: a north drag past the top edge clamps inside, shape held', () => {
    const a = dragArea({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 'n', 0, -0.9, 1, 1);
    inside(a);
    expect(a.y).toBeCloseTo(0);
    expect(a.w).toBeCloseTo(a.h);
    expect(a.y + a.h).toBeCloseTo(0.75);
  });

  it('C2: a south drag shrinking keeps the smallest frame, shape held', () => {
    const a = dragArea({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 's', 0, -0.9, 1, 1);
    expect(a.h).toBeCloseTo(0.04);
    expect(a.w).toBeCloseTo(0.04);
    inside(a);
  });
});
