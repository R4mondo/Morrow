// M1 ② acceptance (pure logic): typography clamps, presets, persistence
// round-trip, CSS-variable application, root classes, focus shortcuts.
import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_CSS_VARS,
  DEFAULT_APPEARANCE,
  DEFAULT_TYPOGRAPHY,
  SKIN_PRESETS,
  TYPOGRAPHY_PRESETS,
  applyAppearance,
  applyPreset,
  applyTypography,
  appearanceRootClass,
  clampAppearance,
  clampTypography,
  focusShortcutAction,
  loadAppearance,
  loadTypography,
  matchPreset,
  saveAppearance,
  saveTypography,
  selectSkinPreset,
} from './appearance';
import type { StorageLike, StyleTarget } from './appearance';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

function fakeEl(): StyleTarget & { vars: Map<string, string> } {
  const vars = new Map<string, string>();
  return { vars, style: { setProperty: (n, v) => void vars.set(n, v) }, dataset: {} };
}

describe('clampTypography', () => {
  it('defaults are the Chambers preset', () => {
    expect(clampTypography(null)).toEqual(DEFAULT_TYPOGRAPHY);
    expect(matchPreset(DEFAULT_TYPOGRAPHY)).toBe('chambers');
  });

  it('clamps out-of-range and non-numeric values instead of throwing', () => {
    const t = clampTypography({
      fontSize: 99,
      lineHeight: 0.5,
      measureCh: 1000,
      paragraphSpacingEm: -3,
      uiScale: Number.NaN,
      fontFamily: 'sans',
    });
    expect(t.fontSize).toBe(32);
    expect(t.lineHeight).toBe(1.3);
    expect(t.measureCh).toBe(110);
    expect(t.paragraphSpacingEm).toBe(0);
    expect(t.uiScale).toBe(DEFAULT_TYPOGRAPHY.uiScale);
    expect(t.fontFamily).toBe('sans');
  });

  it('unknown font family falls back to serif', () => {
    // foreign/corrupt storage must not produce an invalid stack
    expect(clampTypography({ fontFamily: 'comic' as never }).fontFamily).toBe('serif');
  });
});

describe('presets', () => {
  it('every preset matches itself and applies within limits', () => {
    for (const p of TYPOGRAPHY_PRESETS) {
      expect(matchPreset(p.settings)).toBe(p.id);
      expect(clampTypography(p.settings)).toEqual(p.settings);
    }
  });

  it('applyPreset keeps the user interface scale', () => {
    const t = applyPreset({ ...DEFAULT_TYPOGRAPHY, uiScale: 1.3 }, 'hearing');
    expect(t.fontSize).toBe(28);
    expect(t.uiScale).toBe(1.3);
    expect(matchPreset(t)).toBe('hearing'); // uiScale does not break the match
  });

  it('a hand-tweaked value matches no preset', () => {
    expect(matchPreset({ ...DEFAULT_TYPOGRAPHY, fontSize: 19 })).toBeNull();
  });
});

describe('persistence', () => {
  it('round-trips appearance through storage', () => {
    const storage = memoryStorage();
    const wanted = clampAppearance({
      typography: { ...DEFAULT_TYPOGRAPHY, fontSize: 21, fontFamily: 'sans' },
      theme: 'dark',
      density: 'compact',
      reduceMotion: true,
    });
    saveAppearance(wanted, storage);
    expect(loadAppearance(storage)).toEqual(wanted);
    expect(loadTypography(storage).fontSize).toBe(21);
  });

  it('saveTypography preserves theme/density already stored', () => {
    const storage = memoryStorage();
    saveAppearance({ ...DEFAULT_APPEARANCE, theme: 'dark' }, storage);
    saveTypography({ ...DEFAULT_TYPOGRAPHY, fontSize: 24 }, storage);
    const loaded = loadAppearance(storage);
    expect(loaded.theme).toBe('dark');
    expect(loaded.typography.fontSize).toBe(24);
  });

  it('corrupt or missing storage yields defaults, never throws', () => {
    expect(loadAppearance(memoryStorage({ 'whoop-appearance': '{not json' }))).toEqual(
      clampAppearance(null),
    );
    expect(loadAppearance(null)).toEqual(clampAppearance(null));
    const blocked: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadAppearance(blocked)).toEqual(clampAppearance(null));
    expect(() => saveAppearance(DEFAULT_APPEARANCE, blocked)).not.toThrow();
  });

  it('stored values are re-clamped on load', () => {
    const storage = memoryStorage({
      'whoop-appearance': JSON.stringify({ typography: { fontSize: 500 }, theme: 'neon' }),
    });
    const loaded = loadAppearance(storage);
    expect(loaded.typography.fontSize).toBe(32);
    expect(loaded.theme).toBe('light');
  });
});

describe('applyTypography / applyAppearance', () => {
  it('writes every documented CSS variable with clamped values', () => {
    const el = fakeEl();
    const applied = applyTypography(el, { ...DEFAULT_TYPOGRAPHY, fontSize: 20, uiScale: 1.2 });
    expect(applied.fontSize).toBe(20);
    for (const name of APPEARANCE_CSS_VARS) {
      if (name === '--whoop-row-pad-y') continue; // density var, applyAppearance
      expect(el.vars.get(name), name).toBeTruthy();
    }
    expect(el.vars.get('--whoop-font-size')).toBe('20px');
    expect(el.vars.get('--whoop-measure')).toBe('72ch');
    expect(el.vars.get('--whoop-ui-font-size')).toBe('15.6px');
    expect(el.vars.get('--whoop-side-font-size')).toBe('17px');
    expect(el.vars.get('--whoop-font-family')).toContain('Georgia');
    expect(el.dataset.whoopFont).toBe('serif');
  });

  it('sans switches the stack; side size never drops below 13px', () => {
    const el = fakeEl();
    applyTypography(el, { ...DEFAULT_TYPOGRAPHY, fontFamily: 'sans', fontSize: 14 });
    expect(el.vars.get('--whoop-font-family')).toContain('Inter');
    expect(el.vars.get('--whoop-side-font-size')).toBe('13px');
  });

  it('applyAppearance adds skin/theme/density/motion state', () => {
    const el = fakeEl();
    applyAppearance(el, {
      ...DEFAULT_APPEARANCE,
      skin: 'classic-word',
      theme: 'dark',
      density: 'spacious',
      reduceMotion: true,
    });
    expect(el.dataset.whoopSkin).toBe('classic-word');
    expect(el.dataset.whoopTheme).toBe('dark');
    expect(el.dataset.whoopDensity).toBe('spacious');
    expect(el.dataset.whoopReduceMotion).toBe('1');
    expect(el.vars.get('--whoop-row-pad-y')).toBe('13px');
  });
});

describe('skin presets & compatibility', () => {
  it('exposes the four V3 presets with chambers default and clamps legacy/unknown storage', () => {
    expect(SKIN_PRESETS.map((s) => s.id)).toEqual(['chambers', 'classic-word', 'minimal-slate', 'night-desk']);
    expect(DEFAULT_APPEARANCE.skin).toBe('chambers');
    // legacy storage record without a skin field falls back to chambers
    const legacy = loadAppearance(memoryStorage({ 'whoop-appearance': JSON.stringify({ theme: 'dark' }) }));
    expect(legacy.skin).toBe('chambers');
    expect(legacy.theme).toBe('dark');
    expect(clampAppearance({ skin: 'cyberpunk' as never }).skin).toBe('chambers');
  });

  it('selecting night-desk in light mode switches to dark, while still allowing manual switch back to light', () => {
    const switched = selectSkinPreset({ ...DEFAULT_APPEARANCE, theme: 'light' }, 'night-desk');
    expect(switched.skin).toBe('night-desk');
    expect(switched.theme).toBe('dark');
    const backToLight = clampAppearance({ ...switched, theme: 'light' });
    expect(backToLight.skin).toBe('night-desk');
    expect(backToLight.theme).toBe('light');
    // other skins preserve theme
    expect(selectSkinPreset({ ...DEFAULT_APPEARANCE, theme: 'dark' }, 'minimal-slate')).toMatchObject({
      skin: 'minimal-slate',
      theme: 'dark',
    });
  });
});

describe('appearanceRootClass + focus shortcuts', () => {
  it('root class carries skin, theme, density, motion and focus', () => {
    expect(appearanceRootClass(DEFAULT_APPEARANCE)).toBe(
      'ap-root ap-skin-chambers ap-theme-light ap-density-comfortable ws-habit',
    );
    expect(
      appearanceRootClass({ ...DEFAULT_APPEARANCE, skin: 'night-desk', theme: 'system', reduceMotion: true }, true),
    ).toBe('ap-root ap-skin-night-desk ap-theme-system ap-density-comfortable ws-habit ap-reduce-motion ap-focus');
  });

  it('Cmd/Ctrl+Shift+F toggles focus; plain Cmd+F is left to find', () => {
    expect(focusShortcutAction({ key: 'F', metaKey: true, shiftKey: true }, false)).toBe('toggle');
    expect(focusShortcutAction({ key: 'f', ctrlKey: true, shiftKey: true }, true)).toBe('toggle');
    expect(focusShortcutAction({ key: 'f', metaKey: true }, false)).toBeNull();
    expect(focusShortcutAction({ key: 'b', metaKey: true, shiftKey: true }, false)).toBeNull();
  });

  it('Esc exits only while focused', () => {
    expect(focusShortcutAction({ key: 'Escape' }, true)).toBe('exit');
    expect(focusShortcutAction({ key: 'Escape' }, false)).toBeNull();
  });
});
