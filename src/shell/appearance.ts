// Appearance + typography state for the Whoop Whoop shell (M1 swarm ②).
//
// Pure logic only — no JSX, no React. The components that render this
// (Aa capsule/popover, full Settings, focus toggle, hooks) live in
// SettingsPanel.tsx and import everything from here.
//
// Reading-size rule (brief 57 §2.6): typography here changes *display*
// only. It never rewrites document content or export formatting, so an
// arbitrator can enlarge text without touching the award draft itself.

export type FontFamilyChoice = 'serif' | 'sans';
export type ThemeChoice = 'light' | 'dark' | 'system';
export type DensityChoice = 'compact' | 'comfortable' | 'spacious';
export type SkinPreset = 'chambers' | 'classic-word' | 'minimal-slate' | 'night-desk';
/** Writing surface (2026-12-20): A paper / B minimal / C margin notes. */
export type WritingSurface = 'paper' | 'minimal' | 'margin';

export interface SkinPresetMeta {
  id: SkinPreset;
  label: string;
  swatches: [string, string, string];
}

export const SKIN_PRESETS: SkinPresetMeta[] = [
  { id: 'chambers', label: 'Chambers', swatches: ['#f6f4ef', '#fcfaf5', '#2a496b'] },
  { id: 'classic-word', label: 'Classic Word', swatches: ['#f7f7f7', '#ffffff', '#185abd'] },
  { id: 'minimal-slate', label: 'Minimal Slate', swatches: ['#f7f8f9', '#ffffff', '#2e4259'] },
  { id: 'night-desk', label: 'Night Desk', swatches: ['#161618', '#212125', '#98a9bc'] },
];

export const WRITING_SURFACES: { id: WritingSurface; label: string; hint: string }[] = [
  { id: 'paper', label: 'Paper', hint: 'Centred warm page — read and revise in one pass' },
  { id: 'minimal', label: 'Minimal', hint: 'Borderless, chrome fades — draft in one direction' },
  { id: 'margin', label: 'Margin', hint: 'Text + margin notes — decide revisions one by one' },
];

export interface TypographySettings {
  /** Document reading size in px (14–32). Display only, not file format. */
  fontSize: number;
  /** Unitless line height for reading text (1.3–2.0). */
  lineHeight: number;
  /** Serif (book-like, default for awards) or sans. */
  fontFamily: FontFamilyChoice;
  /** Reading measure in `ch` (50–110). Wider = more of the desk used. */
  measureCh: number;
  /** Paragraph spacing in em (0–1.2). */
  paragraphSpacingEm: number;
  /** Interface scale 0.8–1.4; scales nav/files/table text, not the doc. */
  uiScale: number;
}

export interface AppearanceSettings {
  typography: TypographySettings;
  skin: SkinPreset;
  theme: ThemeChoice;
  density: DensityChoice;
  reduceMotion: boolean;
  writingSurface: WritingSurface;
}

export const TYPOGRAPHY_LIMITS = {
  fontSize: { min: 14, max: 32, step: 1 },
  lineHeight: { min: 1.3, max: 2, step: 0.05 },
  measureCh: { min: 50, max: 110, step: 2 },
  paragraphSpacingEm: { min: 0, max: 1.2, step: 0.1 },
  uiScale: { min: 0.8, max: 1.4, step: 0.05 },
} as const;

/** Chambers preset is the default: 18px / 1.65, ~72ch (brief 57 §2.6/§8.2). */
export const DEFAULT_TYPOGRAPHY: TypographySettings = {
  fontSize: 18,
  lineHeight: 1.65,
  fontFamily: 'serif',
  measureCh: 72,
  paragraphSpacingEm: 0.6,
  uiScale: 1,
};

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  typography: DEFAULT_TYPOGRAPHY,
  skin: 'chambers',
  theme: 'light',
  density: 'comfortable',
  reduceMotion: false,
  writingSurface: 'paper',
};

export interface TypographyPreset {
  id: 'compact' | 'chambers' | 'large-print' | 'hearing';
  label: string;
  hint: string;
  settings: TypographySettings;
}

/** One-tap presets from brief 57 §2.6; uiScale is left to the user. */
export const TYPOGRAPHY_PRESETS: TypographyPreset[] = [
  {
    id: 'compact',
    label: 'Compact',
    hint: 'Dense exhibit checking',
    settings: { fontSize: 15, lineHeight: 1.4, fontFamily: 'sans', measureCh: 96, paragraphSpacingEm: 0.3, uiScale: 1 },
  },
  {
    id: 'chambers',
    label: 'Chambers',
    hint: 'Everyday reading & drafting',
    settings: { ...DEFAULT_TYPOGRAPHY },
  },
  {
    id: 'large-print',
    label: 'Large Print',
    hint: 'Long reading sessions',
    settings: { fontSize: 23, lineHeight: 1.8, fontFamily: 'serif', measureCh: 62, paragraphSpacingEm: 0.8, uiScale: 1.1 },
  },
  {
    id: 'hearing',
    label: 'Hearing',
    hint: 'Read at a distance',
    settings: { fontSize: 28, lineHeight: 1.7, fontFamily: 'serif', measureCh: 56, paragraphSpacingEm: 0.8, uiScale: 1.2 },
  },
];

export const FONT_STACKS: Record<FontFamilyChoice, string> = {
  // Source Serif 4 ships with Morrow (@fontsource-variable/source-serif-4);
  // Georgia/Times/Songti are the on-device fallbacks an arbitrator's
  // machine is most likely to have. No webfont is fetched at runtime.
  serif:
    "'Source Serif 4 Variable','Source Serif 4',Charter,'Iowan Old Style',Georgia,'Songti SC','Noto Serif SC',SimSun,serif",
  sans: "Inter,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif",
};

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Coerce any partial/foreign object into a valid TypographySettings. */
export function clampTypography(input: Partial<TypographySettings> | null | undefined): TypographySettings {
  const t = input ?? {};
  const L = TYPOGRAPHY_LIMITS;
  const d = DEFAULT_TYPOGRAPHY;
  return {
    // tenth steps: pinch zoom is continuous, integer rounding made it jump
    fontSize: Math.round(clamp(t.fontSize, L.fontSize.min, L.fontSize.max, d.fontSize) * 10) / 10,
    lineHeight: round2(clamp(t.lineHeight, L.lineHeight.min, L.lineHeight.max, d.lineHeight)),
    fontFamily: t.fontFamily === 'sans' ? 'sans' : 'serif',
    measureCh: Math.round(clamp(t.measureCh, L.measureCh.min, L.measureCh.max, d.measureCh)),
    paragraphSpacingEm: round2(
      clamp(t.paragraphSpacingEm, L.paragraphSpacingEm.min, L.paragraphSpacingEm.max, d.paragraphSpacingEm),
    ),
    uiScale: round2(clamp(t.uiScale, L.uiScale.min, L.uiScale.max, d.uiScale)),
  };
}

export type AppearanceInput =
  | (Partial<Omit<AppearanceSettings, 'typography'>> & {
      typography?: Partial<TypographySettings> | null;
    })
  | null
  | undefined;

function clampSkin(value: unknown): SkinPreset {
  if (value === 'classic-word' || value === 'minimal-slate' || value === 'night-desk') return value;
  return 'chambers';
}

export function clampAppearance(input: AppearanceInput): AppearanceSettings {
  const a = input ?? {};
  return {
    typography: clampTypography(a.typography),
    skin: clampSkin(a.skin),
    theme: a.theme === 'dark' || a.theme === 'system' ? a.theme : 'light',
    density: a.density === 'compact' || a.density === 'spacious' ? a.density : 'comfortable',
    reduceMotion: a.reduceMotion === true,
    // old archives have no field: paper is the pre-variant surface
    writingSurface:
      a.writingSurface === 'minimal' || a.writingSurface === 'margin' ? a.writingSurface : 'paper',
  };
}

/**
 * Select a skin preset. Choosing Night Desk while in Light mode switches
 * theme to Dark automatically; users remain free to switch back to Light
 * afterwards.
 */
export function selectSkinPreset(current: AppearanceSettings, skin: SkinPreset): AppearanceSettings {
  const a = clampAppearance(current);
  const nextSkin = clampSkin(skin);
  const nextTheme: ThemeChoice = nextSkin === 'night-desk' && a.theme === 'light' ? 'dark' : a.theme;
  return clampAppearance({ ...a, skin: nextSkin, theme: nextTheme });
}

/** Preset id whose reading values match exactly (uiScale ignored), else null. */
export function matchPreset(t: TypographySettings): TypographyPreset['id'] | null {
  const c = clampTypography(t);
  for (const p of TYPOGRAPHY_PRESETS) {
    const s = p.settings;
    if (
      c.fontSize === s.fontSize &&
      c.lineHeight === s.lineHeight &&
      c.fontFamily === s.fontFamily &&
      c.measureCh === s.measureCh &&
      c.paragraphSpacingEm === s.paragraphSpacingEm
    ) {
      return p.id;
    }
  }
  return null;
}

/** Apply a preset but keep the user's interface scale. */
export function applyPreset(t: TypographySettings, id: TypographyPreset['id']): TypographySettings {
  const preset = TYPOGRAPHY_PRESETS.find((p) => p.id === id);
  if (!preset) return clampTypography(t);
  return clampTypography({ ...preset.settings, uiScale: t.uiScale });
}

// --- persistence -----------------------------------------------------------

export const APPEARANCE_STORAGE_KEY = 'whoop-appearance';
export const TYPOGRAPHY_STORAGE_KEY = 'whoop-typography';

/** Minimal storage shape so tests (and non-browser hosts) can inject one. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // storage blocked: settings last for the session
  }
}

export function loadAppearance(storage: StorageLike | null = defaultStorage()): AppearanceSettings {
  if (!storage) return clampAppearance(null);
  try {
    const raw = storage.getItem(APPEARANCE_STORAGE_KEY);
    if (raw) return clampAppearance(JSON.parse(raw) as Partial<AppearanceSettings>);
    // migrate a typography-only record if one exists
    const typo = storage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (typo) return clampAppearance({ typography: JSON.parse(typo) as Partial<TypographySettings> });
  } catch {
    // corrupt/blocked storage: fall through to defaults, never throw
  }
  return clampAppearance(null);
}

export function saveAppearance(settings: AppearanceSettings, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(clampAppearance(settings)));
  } catch {
    // session-only; the UI state still applies
  }
}

export function loadTypography(storage: StorageLike | null = defaultStorage()): TypographySettings {
  return loadAppearance(storage).typography;
}

export function saveTypography(settings: TypographySettings, storage: StorageLike | null = defaultStorage()): void {
  const current = loadAppearance(storage);
  saveAppearance({ ...current, typography: clampTypography(settings) }, storage);
}

// --- applying to the DOM ---------------------------------------------------

/**
 * CSS custom properties written by applyTypography / applyAppearance.
 * The shell integrator only needs these names; SettingsPanel's scoped
 * stylesheet already consumes them for the existing shell classes.
 */
export const APPEARANCE_CSS_VARS = [
  '--whoop-font-size',
  '--whoop-line-height',
  '--whoop-font-family',
  '--whoop-measure',
  '--whoop-para-spacing',
  '--whoop-ui-scale',
  '--whoop-ui-font-size',
  '--whoop-side-font-size',
  '--whoop-row-pad-y',
] as const;

const DENSITY_ROW_PAD: Record<DensityChoice, string> = {
  compact: '5px',
  comfortable: '9px',
  spacious: '13px',
};

/** Structural subset of HTMLElement so this stays unit-testable in node. */
export interface StyleTarget {
  style: { setProperty(name: string, value: string): void };
  dataset: Record<string, string | undefined>;
}

/**
 * Write typography as CSS variables on `el` (the `.whoop` root).
 * Reading text, AI answers and the editor pick the variables up via the
 * ap- stylesheet in SettingsPanel.tsx; nothing in the vault changes.
 */
export function applyTypography(el: StyleTarget, settings: TypographySettings): TypographySettings {
  const t = clampTypography(settings);
  el.style.setProperty('--whoop-font-size', `${t.fontSize}px`);
  el.style.setProperty('--whoop-line-height', String(t.lineHeight));
  el.style.setProperty('--whoop-font-family', FONT_STACKS[t.fontFamily]);
  el.style.setProperty('--whoop-measure', `${t.measureCh}ch`);
  el.style.setProperty('--whoop-para-spacing', `${t.paragraphSpacingEm}em`);
  el.style.setProperty('--whoop-ui-scale', String(t.uiScale));
  el.style.setProperty('--whoop-ui-font-size', `${round2(13 * t.uiScale)}px`);
  // AI/notes column reads slightly smaller than the document (brief §8.2)
  el.style.setProperty('--whoop-side-font-size', `${Math.max(13, t.fontSize - 3)}px`);
  el.dataset.whoopFont = t.fontFamily;
  return t;
}

/** applyTypography plus skin/theme/density/motion data attributes + row padding. */
export function applyAppearance(el: StyleTarget, settings: AppearanceSettings): AppearanceSettings {
  const a = clampAppearance(settings);
  applyTypography(el, a.typography);
  el.style.setProperty('--whoop-row-pad-y', DENSITY_ROW_PAD[a.density]);
  el.dataset.whoopSkin = a.skin;
  el.dataset.whoopTheme = a.theme;
  el.dataset.whoopDensity = a.density;
  el.dataset.whoopReduceMotion = a.reduceMotion ? '1' : '0';
  return a;
}

/**
 * Classes to add to the `.whoop` root so the ap- stylesheet takes effect.
 * `focus` hides both rails (big-workspace mode); layout state itself stays
 * with the shell, so leaving focus restores rails exactly as they were.
 */
export function appearanceRootClass(settings: AppearanceSettings, focus = false): string {
  const a = clampAppearance(settings);
  // one habit writing surface (2026-12-20 23:59): the archived
  // writingSurface field no longer drives the interface
  const parts = ['ap-root', `ap-skin-${a.skin}`, `ap-theme-${a.theme}`, `ap-density-${a.density}`, 'ws-habit'];
  if (a.reduceMotion) parts.push('ap-reduce-motion');
  if (focus) parts.push('ap-focus');
  return parts.join(' ');
}

// --- focus mode shortcuts --------------------------------------------------

export interface KeyEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * Focus (big workspace) shortcut: Cmd/Ctrl+Shift+F toggles, Esc leaves.
 * Plain Cmd+F stays browser find; Cmd+B is left to bold in the editor
 * (brief 57 §2.3), so it is deliberately not claimed here.
 */
export function focusShortcutAction(e: KeyEventLike, focus: boolean): 'toggle' | 'exit' | null {
  if (e.key === 'Escape') return focus ? 'exit' : null;
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') return 'toggle';
  return null;
}

// --- document zoom (2026-12-22 habit fix) ---------------------------------
//
// Word/Obsidian habit: pinch or ⌘/Ctrl+scroll over the document zooms
// the reading size, the status bar shows − / % / +. The zoomed value is
// the Aa font size itself (--whoop-font-size), one source: Aa, wheel and
// status bar can never disagree. 100% = the 18px Chambers default.
// ⌘+ / ⌘− stay the desktop window zoom (tauri bridge), Aa no longer
// claims them.

/** Reading size as a zoom percent: 18px = 100%. */
export function docZoomPercent(fontSize: number): number {
  return Math.round((clampTypography({ fontSize }).fontSize / DEFAULT_TYPOGRAPHY.fontSize) * 100);
}

/** Font size for a zoom percent, clamped to the typography limits. */
export function fontSizeForDocZoom(percent: number): number {
  const px = (percent / 100) * DEFAULT_TYPOGRAPHY.fontSize;
  return clampTypography({ fontSize: px }).fontSize;
}

/**
 * One ctrl/meta+wheel event folded into font-size steps. Mouse notches
 * arrive as |deltaY|≈100, trackpad pinch as a trickle of small deltas;
 * both accumulate against a 50-unit step, the remainder carries over.
 * deltaMode: 0 pixel, 1 line, 2 page (WheelEvent spec).
 */
export function wheelZoomSteps(
  accumulated: number,
  deltaY: number,
  deltaMode: number,
): { steps: number; remainder: number } {
  if (!Number.isFinite(deltaY) || deltaY === 0) return { steps: 0, remainder: accumulated };
  const scale = deltaMode === 1 ? 20 : deltaMode === 2 ? 400 : 1;
  const total = accumulated - deltaY * scale;
  const steps = Math.trunc(total / 50);
  return { steps, remainder: total - steps * 50 };
}

/**
 * Pinch / ctrl+wheel as continuous zoom (Raymond 2026-12-23 双指滑动):
 * trackpad pinch arrives as ctrl+wheel trickle of small deltas, mouse
 * notch as |deltaY|≈100. Exponential scaling keeps both proportional;
 * per-event delta is capped so one notch cannot leap. Result keeps
 * half steps via clampTypography.
 */
export function pinchZoomFontSize(current: number, deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0 || !Number.isFinite(current)) return current;
  const scale = deltaMode === 1 ? 20 : deltaMode === 2 ? 400 : 1;
  const capped = Math.max(-60, Math.min(60, deltaY * scale));
  const next = current * Math.exp(-capped * 0.0016);
  return clampTypography({ fontSize: next }).fontSize;
}

/** Human-readable shortcut labels for Settings / tooltips (icon-first UI). */
export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: '⌘K', action: 'Search the case' },
  { keys: '⌘⇧F', action: 'Focus workspace (hide both rails)' },
  { keys: 'Esc', action: 'Leave focus workspace' },
  { keys: '⌘/Ctrl + scroll', action: 'Reading size (over the document)' },
  { keys: '⌘+ / ⌘−', action: 'Window zoom (desktop app)' },
];

