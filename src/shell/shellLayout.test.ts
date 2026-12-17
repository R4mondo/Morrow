import { describe, expect, it } from 'vitest';
import {
  effectiveRailCollapsed,
  gridColumns,
  layoutMode,
  leftRailOverlay,
  rightRailOverlay,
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
});
