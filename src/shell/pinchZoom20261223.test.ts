import { describe, expect, it } from 'vitest';
import { clampTypography, pinchZoomFontSize } from './appearance';

// Raymond 2026-12-23: 双指滑动 (pinch) 调正文字号，要平滑不要跳字。
describe('pinch zoom font size', () => {
  it('trackpad pinch trickle moves smoothly, not in 1px jumps', () => {
    const a = pinchZoomFontSize(18, -4, 0);
    const b = pinchZoomFontSize(a, -4, 0);
    expect(a).toBeGreaterThan(18);
    expect(a).toBeLessThan(18.5);
    expect(b).toBeGreaterThan(a);
  });
  it('pinch out shrinks, mouse notch is capped', () => {
    expect(pinchZoomFontSize(18, 4, 0)).toBeLessThan(18);
    expect(pinchZoomFontSize(18, -100, 0)).toBeLessThanOrEqual(20);
    expect(pinchZoomFontSize(18, 100, 0)).toBeGreaterThanOrEqual(16);
  });
  it('clamps to typography limits and keeps half steps', () => {
    expect(pinchZoomFontSize(32, -100, 0)).toBe(32);
    expect(pinchZoomFontSize(14, 100, 0)).toBe(14);
    expect(clampTypography({ fontSize: 18.26 }).fontSize).toBe(18.3);
    expect(clampTypography({ fontSize: 18.24 }).fontSize).toBe(18.2);
  });
  it('ignores zero / non-finite deltas', () => {
    expect(pinchZoomFontSize(18, 0, 0)).toBe(18);
    expect(pinchZoomFontSize(18, Number.NaN, 0)).toBe(18);
  });
});
