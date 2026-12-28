/**
 * Shell frame layout (Lane E, S50): breakpoints and grid maths for the
 * left rail / dot gutter / page / right rail. Pure functions so the
 * 800px behaviour is testable without a browser.
 *
 * - wide   (>=1200): both rails in the grid.
 * - medium (900-1199): right rail becomes an overlay drawer; the page
 *   keeps its width instead of being squeezed by three columns.
 * - narrow (<900): left rail collapses to an icon rail in the grid and
 *   expands as an overlay; right rail overlays too. The page is never
 *   squeezed below a readable measure by the rails.
 * User preferences (rail width / collapsed / right open) are untouched
 * by breakpoints, so wide -> narrow -> wide restores the same layout.
 */
export type LayoutMode = 'wide' | 'medium' | 'narrow';

export const RIGHT_OVERLAY_BELOW = 1200;
export const LEFT_COLLAPSE_BELOW = 900;
export const COLLAPSED_RAIL_WIDTH = 56;
export const DOT_GUTTER_WIDTH = 24;
export const RIGHT_RAIL_WIDTH = 340;
export const RAIL_MIN_WIDTH = 240;
export const RAIL_MAX_WIDTH = 440;
export const RAIL_DEFAULT_WIDTH = 376;
export const RIGHT_MIN_WIDTH = 280;
export const RIGHT_MAX_WIDTH = 480;
export const RIGHT_DEFAULT_WIDTH = 340;
export const MIN_MAIN_WIDTH = 360;

export interface ResizeBounds {
  min: number;
  max: number;
}

/**
 * Viewport-safe bounds for a docked sidebar divider so dragging never crushes
 * the centre reading column below `MIN_MAIN_WIDTH` or causes horizontal overflow.
 */
export function sidebarResizeBounds(
  side: 'left' | 'right',
  viewportWidth: number,
  otherDockedWidth: number,
): ResizeBounds {
  const min = side === 'left' ? RAIL_MIN_WIDTH : RIGHT_MIN_WIDTH;
  const hardMax = side === 'left' ? RAIL_MAX_WIDTH : RIGHT_MAX_WIDTH;
  const available = Math.floor(viewportWidth - DOT_GUTTER_WIDTH - otherDockedWidth - MIN_MAIN_WIDTH);
  return { min, max: Math.max(min, Math.min(hardMax, available)) };
}

export function clampSidebarWidth(width: number, bounds: ResizeBounds, fallback?: number): number {
  if (!Number.isFinite(width)) return fallback ?? bounds.min;
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, width)));
}

export function layoutMode(width: number): LayoutMode {
  if (width < LEFT_COLLAPSE_BELOW) return 'narrow';
  if (width < RIGHT_OVERLAY_BELOW) return 'medium';
  return 'wide';
}

export interface FrameState {
  focus: boolean;
  railCollapsed: boolean;
  railWidth: number;
  rightOpen: boolean;
  /** B: user-dragged right rail width (wide mode only) */
  rightWidth?: number;
}

/** left rail renders as the icon rail (preference or narrow breakpoint) */
export function effectiveRailCollapsed(mode: LayoutMode, railCollapsed: boolean): boolean {
  return railCollapsed || mode === 'narrow';
}

/** expanded left rail floats over the page instead of taking grid space */
export function leftRailOverlay(mode: LayoutMode, railCollapsed: boolean): boolean {
  return mode === 'narrow' && !railCollapsed;
}

/** right rail floats over the page instead of taking grid space */
export function rightRailOverlay(mode: LayoutMode, rightOpen: boolean): boolean {
  return mode !== 'wide' && rightOpen;
}

export function gridColumns(mode: LayoutMode, frame: FrameState): string {
  // focus keeps all four tracks at 0/0/1fr/0 so entering and leaving it
  // animates through the same grid-template-columns transition as the
  // rails instead of jumping between track counts (brief 72 A3/A7)
  if (frame.focus) return '0px 0px 1fr 0px';
  const rail = mode === 'narrow' || frame.railCollapsed ? COLLAPSED_RAIL_WIDTH : frame.railWidth;
  // wide always reserves the right track (0px when closed): the panel
  // stays mounted and slides/clips with the track, mirroring how the
  // left rail animates between railWidth and the collapsed width
  const right =
    mode === 'wide' ? ` ${frame.rightOpen ? (frame.rightWidth ?? RIGHT_RAIL_WIDTH) : 0}px` : '';
  return `${rail}px ${DOT_GUTTER_WIDTH}px 1fr${right}`;
}
