import { describe, expect, it } from 'vitest';
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  RIGHT_DEFAULT_WIDTH,
  RIGHT_MAX_WIDTH,
  RIGHT_MIN_WIDTH,
  clampSidebarWidth,
  effectiveRailCollapsed,
  gridColumns,
  layoutMode,
  leftRailOverlay,
  rightRailOverlay,
  sidebarResizeBounds,
} from './shellLayout';

const frame = { focus: false, railCollapsed: false, railWidth: 280, rightOpen: true };

describe('shell layout breakpoints', () => {
  it('classifies widths', () => {
    expect(layoutMode(1440)).toBe('wide');
    expect(layoutMode(1200)).toBe('wide');
    expect(layoutMode(1024)).toBe('medium');
    expect(layoutMode(900)).toBe('medium');
    expect(layoutMode(800)).toBe('narrow');
  });

  it('wide keeps both rails in the grid', () => {
    expect(gridColumns('wide', frame)).toBe('280px 24px 1fr 340px');
    // closed right rail keeps a 0px track so open/close animates (brief 72 A3)
    expect(gridColumns('wide', { ...frame, rightOpen: false })).toBe('280px 24px 1fr 0px');
    expect(gridColumns('wide', { ...frame, railCollapsed: true })).toBe('56px 24px 1fr 340px');
  });

  it('medium and narrow never squeeze the page with the right rail', () => {
    expect(gridColumns('medium', frame)).toBe('280px 24px 1fr');
    expect(gridColumns('narrow', frame)).toBe('56px 24px 1fr');
    expect(rightRailOverlay('medium', true)).toBe(true);
    expect(rightRailOverlay('narrow', true)).toBe(true);
    expect(rightRailOverlay('wide', true)).toBe(false);
    expect(rightRailOverlay('narrow', false)).toBe(false);
  });

  it('narrow collapses the left rail but expansion overlays', () => {
    expect(effectiveRailCollapsed('narrow', false)).toBe(true);
    expect(leftRailOverlay('narrow', false)).toBe(true);
    expect(leftRailOverlay('narrow', true)).toBe(false);
    expect(leftRailOverlay('wide', false)).toBe(false);
  });

  it('focus collapses every rail track to 0 so it animates like the rails', () => {
    expect(gridColumns('wide', { ...frame, focus: true })).toBe('0px 0px 1fr 0px');
    expect(gridColumns('narrow', { ...frame, focus: true })).toBe('0px 0px 1fr 0px');
  });

  it('breakpoints do not mutate preferences: wide restores after narrow', () => {
    const before = gridColumns(layoutMode(1440), frame);
    gridColumns(layoutMode(800), frame);
    expect(gridColumns(layoutMode(1440), frame)).toBe(before);
  });

  it('bounds sidebar resize widths to preserve a readable centre pane', () => {
    expect(sidebarResizeBounds('left', 1440, 340)).toEqual({ min: RAIL_MIN_WIDTH, max: RAIL_MAX_WIDTH });
    expect(sidebarResizeBounds('right', 1440, 376)).toEqual({ min: RIGHT_MIN_WIDTH, max: RIGHT_MAX_WIDTH });
    // At 1200px with right at 480px, left caps so main keeps >= 360px
    expect(sidebarResizeBounds('left', 1200, 480)).toEqual({ min: RAIL_MIN_WIDTH, max: 336 });
    // At 1200px with left at 440px, right caps so main keeps >= 360px
    expect(sidebarResizeBounds('right', 1200, 440)).toEqual({ min: RIGHT_MIN_WIDTH, max: 376 });
    expect(clampSidebarWidth(999, { min: RAIL_MIN_WIDTH, max: RAIL_MAX_WIDTH })).toBe(RAIL_MAX_WIDTH);
    expect(clampSidebarWidth(10, { min: RAIL_MIN_WIDTH, max: RAIL_MAX_WIDTH })).toBe(RAIL_MIN_WIDTH);
    expect(clampSidebarWidth(312.6, { min: RAIL_MIN_WIDTH, max: RAIL_MAX_WIDTH })).toBe(313);
    expect(clampSidebarWidth(Number.NaN, { min: RAIL_MIN_WIDTH, max: RAIL_MAX_WIDTH }, RAIL_DEFAULT_WIDTH)).toBe(
      RAIL_DEFAULT_WIDTH,
    );
    expect(clampSidebarWidth(Number.NaN, { min: RIGHT_MIN_WIDTH, max: RIGHT_MAX_WIDTH }, RIGHT_DEFAULT_WIDTH)).toBe(
      RIGHT_DEFAULT_WIDTH,
    );
  });
});
