// Aa typography capsule + full Settings + focus (big workspace) controls.
// M1 swarm ②. Pure state/logic lives in appearance.ts; this file renders it.
//
// ── Integration (Shell.tsx, ~10 lines, no shell.css edits needed) ──────────
//   import { AaPopover, FocusHint, FocusToggle, SettingsPanel,
//            useAppearance, useFocusMode } from './SettingsPanel';
//
//   const { appearance, setAppearance, updateTypography, rootRef, rootClass }
//     = useAppearance();
//   const [focus, setFocus] = useFocusMode();   // ⌘⇧F toggles, Esc exits
//
//   <div ref={rootRef} className={`whoop ${rootClass(focus)}`} style={…}>
//     …top bar:  <AaPopover typography={appearance.typography}
//                           onChange={updateTypography} />
//                <FocusToggle focus={focus} onChange={setFocus} />
//     …settings screen replaces SettingsScreen:
//                <SettingsPanel appearance={appearance}
//                  onAppearanceChange={setAppearance}
//                  aiMode={aiMode} onAiModeChange={setAiModePersisted}
//                  demoClock={demoClock} onDemoClockChange={setClock}
//                  focus={focus} onFocusChange={setFocus}
//                  railCollapsed={railCollapsed}
//                  onRailCollapsedChange={…} rightPanelOpen={!!rightTab}
//                  onRightPanelOpenChange={…}
//                  disclosure={{ entries: entries.length, chainOk,
//                                onOpen: () => goScreen('disclosure') }} />
//     {focus && <FocusHint onExit={() => setFocus(false)} />}
//   </div>
//
// useAppearance loads/saves localStorage ('whoop-appearance') and writes
// the --whoop-* CSS variables onto the root element; the scoped ap-
// stylesheet below (injected once) makes typography/theme/density/focus
// apply to the existing shell classes. Focus only hides the rails via CSS,
// so rail width / right-tab state in the shell survive untouched and are
// restored exactly on exit. Every switch here either does the thing or is
// disabled and labelled "Not connected" — no decorative toggles.

import {
  BookOpen,
  CalendarClock,
  CaseSensitive,
  Check,
  Cloud,
  Focus,
  HardDrive,
  Info,
  Keyboard,
  LayoutPanelLeft,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  MoveHorizontal,
  Palette,
  PanelLeft,
  PanelRight,
  PlugZap,
  RotateCcw,
  Rows3,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Type,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_TYPOGRAPHY,
  SHORTCUTS,
  SKIN_PRESETS,
  TYPOGRAPHY_LIMITS,
  TYPOGRAPHY_PRESETS,
  applyAppearance,
  applyPreset,
  appearanceRootClass,
  clampAppearance,
  clampTypography,
  focusShortcutAction,
  loadAppearance,
  matchPreset,
  saveAppearance,
  selectSkinPreset,
} from './appearance';
import type {
  AppearanceSettings,
  DensityChoice,
  FontFamilyChoice,
  SkinPreset,
  ThemeChoice,
  TypographySettings,
} from './appearance';
import { providerLocalityLabel, readAiConfig } from './ai';
import { AiModeSwitch } from './controls';
import type { AiConfig, AiMode, DataLevel } from './ai';

// --- scoped styles (ap- prefix, injected once) ------------------------------

const AP_CSS = `
.ap-root{--ap-bg:var(--w-bg,#fcfaf5);--ap-surface:var(--w-surface,#fff);--ap-rail:var(--w-rail,#f6f4ef);--ap-inset:var(--w-rail-inset,#fcfbf8);--ap-right:var(--w-right,#f7f5f0);--ap-card:var(--w-insight-card,#fff);--ap-ink:var(--w-ink,#1e1d1a);--ap-muted:var(--w-muted,#4d4a44);--ap-line:var(--w-line,#e9e5dc);--ap-hover:var(--w-selected,#ebe6dc);--ap-accent:var(--w-accent,#2a496b);--ap-accent-soft:var(--w-accent-soft,#eaf0f6)}
.whoop.ap-root{background:var(--ap-bg);color:var(--ap-ink);font-size:var(--whoop-ui-font-size,13px)}
.whoop.ap-root .whoop-card,.whoop.ap-root .whoop-table,.whoop.ap-root .whoop-editor,.whoop.ap-root .whoop-msg-ai,.whoop.ap-root .whoop-ask{background:var(--ap-surface);border-color:var(--ap-line);color:var(--ap-ink)}
.whoop.ap-root .whoop-rail{background:var(--ap-rail);color:var(--ap-ink)}
.whoop.ap-root .whoop-right{background:var(--ap-right);color:var(--ap-ink)}
.whoop.ap-root .whoop-files{background:transparent}
.whoop.ap-root .whoop-rail{border-right-color:var(--ap-line)}
.whoop.ap-root .whoop-right{border-left-color:transparent}
.whoop.ap-root .whoop-nav button.on,.whoop.ap-root .whoop-files button.on,.whoop.ap-root .whoop-tree-row.on,.whoop.ap-root .whoop-nav-settings.on,.whoop.ap-root .whoop-right-tabs>button.on{background:var(--ap-hover)}
.whoop.ap-root .whoop-muted,.whoop.ap-root .whoop-vault-sub{color:var(--ap-muted)}
.whoop.ap-root .whoop-table td{padding-top:var(--whoop-row-pad-y,9px);padding-bottom:var(--whoop-row-pad-y,9px);border-bottom-color:var(--ap-line)}
.whoop.ap-root .whoop-nav button,.whoop.ap-root .whoop-files{font-size:var(--whoop-ui-font-size,13px)}
.whoop.ap-root .whoop-doc{max-width:var(--whoop-measure,72ch);margin-inline:auto}
.whoop.ap-root .whoop-editor .ProseMirror,.whoop.ap-root .whoop-card pre,.whoop.ap-root .whoop-doc pre{font-family:var(--whoop-font-family,serif);font-size:var(--whoop-font-size,18px);line-height:var(--whoop-line-height,1.65)}
.whoop.ap-root .whoop-editor .ProseMirror p{margin-bottom:var(--whoop-para-spacing,.6em)}
.whoop.ap-root .whoop-answer,.whoop.ap-root .whoop-msg{font-size:var(--whoop-side-font-size,15px);line-height:var(--whoop-line-height,1.65)}
.whoop.ap-root.ap-reduce-motion *{transition:none!important;animation:none!important}
.whoop.ap-root.ap-focus .whoop-rail,.whoop.ap-root.ap-focus .whoop-right,.whoop.ap-root.ap-focus .dn-rail{visibility:hidden;transition:visibility 0s linear var(--w-motion-slow,240ms)}
.whoop.ap-root.ap-focus .whoop-main{padding:24px clamp(20px,6vw,96px)}
.ap-aa-wrap{position:relative;display:inline-flex}
.ap-capsule{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ap-line,#e5e5e2);border-radius:999px;padding:5px 13px;font:inherit;font-size:12.5px;background:var(--ap-surface,#fff);color:var(--ap-ink,#202124);cursor:pointer;white-space:nowrap}
.ap-capsule:hover{border-color:var(--ap-muted,#999)}
.ap-capsule .ap-aa-glyph{font-family:Georgia,'Times New Roman',serif;font-weight:650}
.ap-pop{position:fixed;z-index:90;width:330px;max-width:92vw;max-height:calc(100vh - 16px);overflow:auto;background:var(--ap-surface,#fff);color:var(--ap-ink,#202124);border:1px solid var(--ap-line,#e5e5e2);border-radius:14px;box-shadow:0 12px 36px rgba(32,33,36,.16),0 2px 8px rgba(32,33,36,.08);padding:16px;display:flex;flex-direction:column;gap:12px}
.ap-pop-head{display:flex;align-items:center;gap:8px;font-weight:650;font-size:13px}
.ap-pop-head .ap-spacer{flex:1}
.ap-pop-label{font-size:10.5px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ap-muted,#666);margin-bottom:5px}
.ap-skin-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.ap-skin-grid--wide{grid-template-columns:repeat(4,minmax(0,1fr))}
@media (max-width:680px){.ap-skin-grid--wide{grid-template-columns:repeat(2,minmax(0,1fr))}}
.ap-skin-card{display:flex;flex-direction:column;align-items:flex-start;gap:5px;border:1px solid var(--ap-line,#e2e2de);background:var(--ap-bg,#fcfaf5);color:var(--ap-ink,#1e1d1a);border-radius:9px;padding:7px 9px;cursor:pointer;font:inherit;text-align:left;transition:border-color 120ms ease,background 120ms ease}
.ap-skin-card:hover{border-color:var(--w-line-strong,#c5c5c2)}
.ap-skin-card.on{border-color:var(--ap-accent,#2a496b);background:var(--ap-accent-soft,#eaf0f6)}
.ap-skin-card strong{font-size:12px;font-weight:600;line-height:1.25}
.ap-skin-swatches{display:inline-flex;gap:3px}
.ap-skin-swatches i{display:block;width:13px;height:5px;border-radius:3px;border:1px solid rgba(128,128,128,.26)}
.ap-icon-btn{display:flex;border:0;background:none;padding:5px;border-radius:7px;cursor:pointer;color:var(--ap-muted,#666)}
.ap-icon-btn:hover{background:var(--ap-hover,#eceae4);color:var(--ap-ink,#111)}
.ap-icon-btn.on{background:var(--ap-accent-soft,#eaf0f6);color:var(--ap-accent,#25466a)}
.ap-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.ap-preset{border:1px solid var(--ap-line,#e2e2de);background:none;border-radius:10px;padding:7px 4px;cursor:pointer;font:inherit;color:inherit;display:flex;flex-direction:column;align-items:center;gap:1px}
.ap-preset .ap-preset-a{font-family:Georgia,serif;line-height:1}
.ap-preset span{font-size:11px;color:var(--ap-muted,#777)}
.ap-preset.on{border-color:var(--ap-accent,#25466a);background:var(--ap-accent-soft,#eaf0f6)}
.ap-seg{display:inline-flex;border:1px solid var(--ap-line,#e2e2de);border-radius:999px;padding:2px;gap:2px;background:var(--ap-bg,#f7f7f5)}
.ap-seg button{display:inline-flex;align-items:center;gap:5px;border:0;background:none;border-radius:999px;padding:4px 11px;font:inherit;font-size:12.5px;cursor:pointer;color:var(--ap-muted,#666)}
.ap-seg button.on{background:var(--ap-surface,#fff);color:var(--ap-ink,#111);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.ap-seg button:disabled{opacity:.45;cursor:default}
.ap-seg .ap-serif-sample{font-family:Georgia,'Times New Roman',serif}
.ap-slider{display:grid;grid-template-columns:16px 106px 1fr 48px;align-items:center;gap:9px;font-size:12.5px;color:var(--ap-muted,#65686d)}
.ap-slider-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ap-ink,#202124)}
.ap-slider output{text-align:right;font-variant-numeric:tabular-nums;color:var(--ap-ink,#111);font-size:12.5px}
.ap-slider input[type=range]{width:100%;accent-color:var(--ap-accent,#25466a);cursor:pointer}
.ap-preview{border-top:1px solid var(--ap-line,#eee);padding-top:10px;margin:0}
.ap-muted{color:var(--ap-muted,#777);font-size:12.5px;line-height:1.5}
.ap-focus-hint{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:55;display:inline-flex;align-items:center;gap:8px;border:1px solid var(--ap-line,#e2e2de);background:var(--ap-surface,#fff);color:var(--ap-muted,#666);border-radius:999px;padding:6px 8px 6px 14px;font:inherit;font-size:12.5px;box-shadow:0 8px 28px rgba(0,0,0,.14);cursor:pointer}
.ap-focus-hint kbd,.ap-kbd{font:11px ui-monospace,monospace;border:1px solid var(--ap-line,#ddd);border-bottom-width:2px;border-radius:5px;padding:1px 5px;color:var(--ap-ink,#333)}
.ap-panel{display:grid;grid-template-columns:190px 1fr;gap:0;background:var(--ap-surface,#fff);border:1px solid var(--ap-line,#e5e5e2);border-radius:14px;overflow:hidden;max-width:980px;box-shadow:0 1px 2px rgba(32,33,36,.05)}
@media (max-width:820px){.ap-panel{grid-template-columns:56px 1fr}.ap-nav button span,.ap-search{display:none}}
.ap-nav{border-right:1px solid var(--ap-line,#eee);padding:12px 8px;display:flex;flex-direction:column;gap:2px;background:var(--ap-bg,#f7f7f5)}
.ap-nav button{display:flex;align-items:center;gap:9px;text-align:left;border:0;background:none;padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit;font-size:13.5px;color:var(--ap-ink,#1c1c1e)}
.ap-nav button.on{background:var(--ap-hover,#eceae4);font-weight:600}
.ap-search{display:flex;align-items:center;gap:7px;border:1px solid var(--ap-line,#e2e2de);border-radius:8px;padding:6px 9px;margin:0 4px 10px;background:var(--ap-surface,#fff);color:var(--ap-muted,#888)}
.ap-search input{flex:1;min-width:0;border:0;outline:none;background:none;font:inherit;font-size:13px;color:inherit}
.ap-body{padding:20px 24px;overflow:auto;min-width:0}
.ap-body h2{font-size:16px;margin:0 0 4px;display:flex;align-items:center;gap:8px}
.ap-body h3{font-size:12px;letter-spacing:.07em;text-transform:uppercase;color:var(--ap-muted,#999);margin:20px 0 6px}
.ap-row{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--ap-line,#f0f0ec)}
.ap-row:last-child{border-bottom:0}
.ap-row-main{flex:1;min-width:0}
.ap-row-label{font-size:14px;display:flex;align-items:center;gap:7px}
.ap-row-hint{font-size:12.5px;color:var(--ap-muted,#777);line-height:1.45;margin-top:2px}
.ap-switch{position:relative;width:42px;height:25px;flex:none;border:0;border-radius:999px;background:#d8d8d3;cursor:pointer;padding:0;transition:background .18s}
.ap-switch::after{content:'';position:absolute;top:2px;left:2px;width:21px;height:21px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.28);transition:left .18s cubic-bezier(.32,.72,.24,1)}
.ap-switch.on{background:#34c759}
.ap-switch.on::after{left:19px}
.ap-switch:disabled{opacity:.45;cursor:default}
.ap-badge{border-radius:999px;padding:2px 9px;font-size:11.5px;background:var(--ap-hover,#eee);color:var(--ap-muted,#555);white-space:nowrap}
.ap-badge.ap-l3{background:var(--w-l3-bg,#fae8e6);color:var(--w-l3-fg,#89231d);font-weight:650}.ap-badge.ap-l2{background:var(--w-l2-bg,#faf2da);color:var(--w-l2-fg,#6c4b08)}
.ap-badge.ap-l1{background:var(--w-l1-bg,#eef2ef);color:var(--w-l1-fg,#4a5950)}.ap-badge.ap-l0{background:var(--w-l0-bg,#f1efe9);color:var(--w-l0-fg,#57544c)}
.ap-badge.ap-ok{background:var(--w-green-bg,#e7f3ec);color:var(--w-green,#1b5c3a)}
.ap-btn{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13px;border:1px solid var(--ap-line,#ccc);background:var(--ap-surface,#fff);color:var(--ap-ink,#1c1c1e);border-radius:8px;padding:6px 13px;cursor:pointer}
.ap-btn:hover{border-color:var(--ap-muted,#999)}
.ap-btn:disabled{opacity:.5;cursor:default}
.ap-date{font:inherit;font-size:13px;border:1px solid var(--ap-line,#e2e2de);background:var(--ap-surface,#fff);color:inherit;border-radius:8px;padding:5px 8px}
.ap-table{width:100%;border-collapse:collapse;font-size:13.5px}
.ap-table td{padding:8px 6px;border-bottom:1px solid var(--ap-line,#f0f0ec);vertical-align:middle}
.ap-table tr:last-child td{border-bottom:0}
`;

let stylesInjected = false;
export function ensureAppearanceStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  if (document.querySelector('style[data-appearance]')) {
    stylesInjected = true;
    return;
  }
  const el = document.createElement('style');
  el.dataset.appearance = '1';
  el.textContent = AP_CSS;
  document.head.appendChild(el);
  stylesInjected = true;
}

// --- hooks ------------------------------------------------------------------

export interface UseAppearance {
  appearance: AppearanceSettings;
  setAppearance: (next: AppearanceSettings) => void;
  updateTypography: (next: TypographySettings) => void;
  /** Ref callback for the `.whoop` root; CSS variables are written there. */
  rootRef: (el: HTMLElement | null) => void;
  /** Root classes for the current appearance (+ focus when true). */
  rootClass: (focus?: boolean) => string;
}

export function useAppearance(): UseAppearance {
  const [appearance, setState] = useState<AppearanceSettings>(() => loadAppearance());
  const rootEl = useRef<HTMLElement | null>(null);

  useEffect(() => {
    ensureAppearanceStyles();
  }, []);

  const apply = useCallback((a: AppearanceSettings) => {
    if (rootEl.current) applyAppearance(rootEl.current, a);
  }, []);

  const setAppearance = useCallback(
    (next: AppearanceSettings) => {
      const clamped = clampAppearance(next);
      setState(clamped);
      saveAppearance(clamped);
      apply(clamped);
    },
    [apply],
  );

  const updateTypography = useCallback(
    (next: TypographySettings) => {
      setState((prev) => {
        const merged = clampAppearance({ ...prev, typography: clampTypography(next) });
        saveAppearance(merged);
        apply(merged);
        return merged;
      });
    },
    [apply],
  );

  const rootRef = useCallback(
    (el: HTMLElement | null) => {
      rootEl.current = el;
      if (el) {
        ensureAppearanceStyles();
        applyAppearance(el, loadAppearance());
      }
    },
    [],
  );

  // keep variables in sync if appearance changes without the setters above
  useEffect(() => {
    apply(appearance);
  }, [appearance, apply]);

  const rootClass = useCallback((focus = false) => appearanceRootClass(appearance, focus), [appearance]);

  return { appearance, setAppearance, updateTypography, rootRef, rootClass };
}

/** Focus (big workspace) state + ⌘⇧F / Esc handling. */
export function useFocusMode(initial = false): [boolean, (next: boolean) => void] {
  const [focus, setFocus] = useState(initial);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = focusShortcutAction(e, focus);
      if (!action) return;
      if (action === 'exit') {
        // let Esc blur fields / close popovers first when typing
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        setFocus(false);
      } else {
        e.preventDefault();
        setFocus(!focus);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);
  return [focus, setFocus];
}

// --- small controls ---------------------------------------------------------

function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  value: T;
  options: { id: T; label: React.ReactNode; title?: string }[];
  onChange: (next: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <span className="ap-seg" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.id}
          className={value === o.id ? 'on' : ''}
          aria-pressed={value === o.id}
          title={o.title}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}


function Switch({
  on,
  onChange,
  ariaLabel,
  disabled,
}: {
  on: boolean;
  onChange?: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      className={`ap-switch${on ? ' on' : ''}`}
      role="switch"
      aria-checked={on}
      aria-label={ariaLabel}
      disabled={disabled || !onChange}
      onClick={() => onChange?.(!on)}
    />
  );
}

function SliderRow({
  icon,
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
}) {
  return (
    <label className="ap-slider" title={label}>
      {icon}
      <span className="ap-slider-name">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output aria-label={`${label} value`}>{display}</output>
    </label>
  );
}

/** Shared typography controls: presets, serif/sans, four live sliders. */
function TypographyControls({
  typography,
  onChange,
  compact,
}: {
  typography: TypographySettings;
  onChange: (next: TypographySettings) => void;
  compact?: boolean;
}) {
  const t = clampTypography(typography);
  const preset = matchPreset(t);
  const set = (patch: Partial<TypographySettings>) => onChange(clampTypography({ ...t, ...patch }));
  const L = TYPOGRAPHY_LIMITS;
  return (
    <>
      <div className="ap-presets" role="group" aria-label="Reading presets">
        {TYPOGRAPHY_PRESETS.map((p) => (
          <button
            key={p.id}
            className={`ap-preset${preset === p.id ? ' on' : ''}`}
            aria-pressed={preset === p.id}
            title={`${p.label} — ${p.hint} (${p.settings.fontSize}px / ${p.settings.lineHeight})`}
            onClick={() => onChange(applyPreset(t, p.id))}
          >
            <span className="ap-preset-a" style={{ fontSize: { compact: 12, chambers: 15, 'large-print': 19, hearing: 17 }[p.id] ?? 15 }}>
              A
            </span>
            <span>{p.label}</span>
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <CaseSensitive size={16} aria-hidden />
        <Segmented<FontFamilyChoice>
          ariaLabel="Reading font"
          value={t.fontFamily}
          onChange={(fontFamily) => set({ fontFamily })}
          options={[
            { id: 'serif', label: <span className="ap-serif-sample">Serif · Aa</span>, title: 'Serif (Source Serif / Georgia / 宋体）' },
            { id: 'sans', label: <span>Sans · Aa</span>, title: 'Sans (Inter / system / 黑体）' },
          ]}
        />
        <span style={{ flex: 1 }} />
        <button
          className="ap-icon-btn"
          aria-label="Reset typography to Chambers preset"
          title="Reset to Chambers"
          onClick={() => onChange({ ...DEFAULT_TYPOGRAPHY })}
        >
          <RotateCcw size={15} aria-hidden />
        </button>
      </div>
      <SliderRow
        icon={<Type size={15} aria-hidden />}
        label="Reading size"
        value={t.fontSize}
        display={`${t.fontSize}px`}
        {...L.fontSize}
        onChange={(fontSize) => set({ fontSize })}
      />
      <SliderRow
        icon={<Rows3 size={15} aria-hidden />}
        label="Line height"
        value={t.lineHeight}
        display={t.lineHeight.toFixed(2)}
        {...L.lineHeight}
        onChange={(lineHeight) => set({ lineHeight })}
      />
      <SliderRow
        icon={<MoveHorizontal size={15} aria-hidden />}
        label="Line width"
        value={t.measureCh}
        display={`${t.measureCh}ch`}
        {...L.measureCh}
        onChange={(measureCh) => set({ measureCh })}
      />
      {!compact && (
        <>
          <SliderRow
            icon={<BookOpen size={15} aria-hidden />}
            label="Paragraph spacing"
            value={t.paragraphSpacingEm}
            display={`${t.paragraphSpacingEm.toFixed(1)}em`}
            {...L.paragraphSpacingEm}
            onChange={(paragraphSpacingEm) => set({ paragraphSpacingEm })}
          />
          <SliderRow
            icon={<SlidersHorizontal size={15} aria-hidden />}
            label="Interface scale"
            value={t.uiScale}
            display={`${Math.round(t.uiScale * 100)}%`}
            {...L.uiScale}
            onChange={(uiScale) => set({ uiScale })}
          />
        </>
      )}
    </>
  );
}

function SkinPicker({
  value,
  onChange,
  wide,
}: {
  value: SkinPreset;
  onChange: (skin: SkinPreset) => void;
  wide?: boolean;
}) {
  return (
    <div className={`ap-skin-grid${wide ? ' ap-skin-grid--wide' : ''}`} role="group" aria-label="Skin preset">
      {SKIN_PRESETS.map((s) => (
        <button
          key={s.id}
          type="button"
          className={`ap-skin-card${value === s.id ? ' on' : ''}`}
          aria-pressed={value === s.id}
          data-skin-option={s.id}
          onClick={() => onChange(s.id)}
        >
          <strong>{s.label}</strong>
          <span className="ap-skin-swatches" aria-hidden>
            {s.swatches.map((hex, i) => (
              <i key={i} style={{ background: hex }} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}

// --- Aa capsule + popover ---------------------------------------------------

export interface AaPopoverProps {
  typography: TypographySettings;
  onChange: (next: TypographySettings) => void;
  skin?: SkinPreset;
  onSkinChange?: (next: SkinPreset) => void;
  theme?: ThemeChoice;
  onThemeChange?: (next: ThemeChoice) => void;
}

/**
 * Top-bar Aa capsule (Obsidian/Word-style). Sliders apply live through
 * onChange; the shell writes CSS variables, so the document behind the
 * popover reflows as you drag.
 */
export function AaPopover({ typography, onChange, skin, onSkinChange, theme, onThemeChange }: AaPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const t = clampTypography(typography);

  // place the fixed popover under the capsule, clamped inside the
  // viewport on both axes (flip above when it would run off the bottom)
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = wrapRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(330, window.innerWidth * 0.92);
      const height = popRef.current?.offsetHeight ?? 480;
      const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
      const below = anchor.bottom + 8;
      const top = below + height <= window.innerHeight - 8 || anchor.top - height - 8 < 8
        ? Math.min(below, Math.max(8, window.innerHeight - height - 8))
        : anchor.top - height - 8;
      setPos((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, t, skin, theme]);

  useEffect(() => {
    ensureAppearanceStyles();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, t, onChange]);

  return (
    <span className="ap-aa-wrap" ref={wrapRef}>
      <button
        className="ap-capsule"
        aria-label={`Typography: ${t.fontSize}px, ${t.fontFamily}, line height ${t.lineHeight}. Adjust skin, reading size and font`}
        aria-expanded={open}
        title="Appearance — skin, theme, reading size, font"
        onClick={() => setOpen(!open)}
      >
        <span className="ap-aa-glyph">Aa</span>
        <span>{t.fontSize}</span>
      </button>
      {open && document.querySelector('.whoop') && createPortal(
        <div className="ap-pop" role="dialog" aria-label="Typography" ref={popRef}
          style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }}>
          <div className="ap-pop-head">
            <Type size={15} aria-hidden /> Appearance
            <span className="ap-spacer" />
            <span className="ap-kbd">{t.fontSize}px</span>
            <button className="ap-icon-btn" aria-label="Close typography" title="Close" onClick={() => setOpen(false)}>
              <X size={15} aria-hidden />
            </button>
          </div>
          {skin && onSkinChange && (
            <div>
              <div className="ap-pop-label">Skin</div>
              <SkinPicker value={skin} onChange={onSkinChange} />
            </div>
          )}
          {theme && onThemeChange && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className="ap-pop-label" style={{ marginBottom: 0 }}>Mode</span>
              <Segmented<ThemeChoice>
                ariaLabel="Theme mode"
                value={theme}
                onChange={onThemeChange}
                options={[
                  { id: 'light', label: 'Light' },
                  { id: 'dark', label: 'Dark' },
                  { id: 'system', label: 'System' },
                ]}
              />
            </div>
          )}
          <TypographyControls typography={t} onChange={onChange} compact />
          <p
            className="ap-preview"
            style={{
              fontFamily: 'var(--whoop-font-family, Georgia, serif)',
              fontSize: 'var(--whoop-font-size, 18px)',
              lineHeight: 'var(--whoop-line-height, 1.65)',
            }}
          >
            18. An email purporting to be from Vostrel requested a change of bank details.
          </p>
        </div>,
        document.querySelector('.whoop')!,
      )}
    </span>
  );
}

// --- focus controls ---------------------------------------------------------

export function FocusToggle({ focus, onChange }: { focus: boolean; onChange: (next: boolean) => void }) {
  useEffect(() => {
    ensureAppearanceStyles();
  }, []);
  return (
    <button
      className={`ap-icon-btn${focus ? ' on' : ''}`}
      aria-label={focus ? 'Leave focus workspace (Esc)' : 'Focus workspace — hide both rails (Cmd+Shift+F)'}
      aria-pressed={focus}
      title={focus ? 'Leave focus · Esc' : 'Focus workspace · ⌘⇧F'}
      onClick={() => onChange(!focus)}
    >
      {focus ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
    </button>
  );
}

/** Floating exit pill shown while focused, so the way out is never hidden. */
export function FocusHint({ onExit }: { onExit: () => void }) {
  useEffect(() => {
    ensureAppearanceStyles();
  }, []);
  return (
    <button className="ap-focus-hint" onClick={onExit} aria-label="Leave focus workspace">
      <Focus size={14} aria-hidden /> Focus <kbd>Esc</kbd>
    </button>
  );
}

// --- Settings ---------------------------------------------------------------

export interface ConnectionInfo {
  name: string;
  level: DataLevel;
  status: string;
  /** true only when a live connection really exists; drives the badge. */
  connected?: boolean;
}

/** Honest default: mirrors the shell's current static list. */
export const DEFAULT_CONNECTIONS: ConnectionInfo[] = [
  { name: 'Local model (Ollama)', level: 'L3', status: 'Via AI · Local — runs on this machine' },
  { name: 'Case vault files', level: 'L3', status: 'This vault, on this machine', connected: true },
  { name: 'Cloud AI (Demo)', level: 'L2', status: 'Synthetic data only, disclosed' },
  { name: 'Gmail', level: 'L2', status: 'Not connected' },
  { name: 'Google Drive', level: 'L1', status: 'Not connected' },
  { name: 'Calendar', level: 'L1', status: 'Not connected' },
  { name: 'Legal research', level: 'L0', status: 'Not connected' },
];

export interface SettingsPanelProps {
  appearance: AppearanceSettings;
  onAppearanceChange: (next: AppearanceSettings) => void;
  aiMode: AiMode;
  /** Preferred; falls back to onToggleAiMode, else the switch is disabled. */
  onAiModeChange?: (mode: AiMode) => void;
  onToggleAiMode?: () => void;
  /** Live AI endpoint config; defaults to readAiConfig() (env). */
  aiConfig?: AiConfig;
  /** '' = real today; a date pins board maths only (existing behaviour). */
  demoClock: string;
  onDemoClockChange?: (value: string) => void;
  connections?: ConnectionInfo[];
  focus: boolean;
  onFocusChange: (next: boolean) => void;
  railCollapsed?: boolean;
  onRailCollapsedChange?: (next: boolean) => void;
  rightPanelOpen?: boolean;
  onRightPanelOpenChange?: (next: boolean) => void;
  disclosure?: { entries: number; chainOk: boolean | null; onOpen?: () => void };
  version?: string;
  vaultLabel?: string;
  synthetic?: boolean;
}

type SectionId = 'appearance' | 'workspace' | 'ai' | 'connections' | 'privacy' | 'about';

const SECTIONS: { id: SectionId; label: string; Icon: typeof Palette; keywords: string }[] = [
  { id: 'appearance', label: 'Appearance', Icon: Palette, keywords: 'skin chambers classic word minimal slate night desk theme dark light density font size typography serif sans motion' },
  { id: 'workspace', label: 'Workspace', Icon: LayoutPanelLeft, keywords: 'focus rails sidebar panel date clock shortcuts keyboard' },
  { id: 'ai', label: 'AI', Icon: Sparkles, keywords: 'model demo local ollama cloud endpoint aux' },
  { id: 'connections', label: 'Connections', Icon: PlugZap, keywords: 'gmail drive calendar research connect' },
  { id: 'privacy', label: 'Privacy', Icon: ShieldCheck, keywords: 'l0 l1 l2 l3 disclosure log confidential' },
  { id: 'about', label: 'About', Icon: Info, keywords: 'version vault licence license synthetic reset' },
];

function Row({
  label,
  hint,
  children,
}: {
  label: React.ReactNode;
  hint?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="ap-row">
      <div className="ap-row-main">
        <div className="ap-row-label">{label}</div>
        {hint && <div className="ap-row-hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function SettingsPanel(props: SettingsPanelProps) {
  const [section, setSection] = useState<SectionId>('appearance');
  const [query, setQuery] = useState('');
  useEffect(() => {
    ensureAppearanceStyles();
  }, []);

  const a = clampAppearance(props.appearance);
  const setA = (patch: Partial<AppearanceSettings>) =>
    props.onAppearanceChange(clampAppearance({ ...a, ...patch }));
  const setT = (typography: TypographySettings) => setA({ typography });

  const aiConfig = props.aiConfig ?? readAiConfig();
  const connections = props.connections ?? DEFAULT_CONNECTIONS;
  const q = query.trim().toLowerCase();
  const visible = SECTIONS.filter((s) => !q || `${s.label} ${s.keywords}`.toLowerCase().includes(q));
  const active: SectionId = visible.some((s) => s.id === section) ? section : (visible[0]?.id ?? 'appearance');

  const setAiMode = (mode: AiMode) => {
    if (mode === props.aiMode) return;
    if (props.onAiModeChange) props.onAiModeChange(mode);
    else props.onToggleAiMode?.();
  };

  return (
    <div className="ap-panel">
      <nav className="ap-nav" aria-label="Settings sections">
        <label className="ap-search">
          <SlidersHorizontal size={13} aria-hidden />
          <input
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {visible.map(({ id, label, Icon }) => (
          <button key={id} className={active === id ? 'on' : ''} aria-label={label} title={label} onClick={() => setSection(id)}>
            <Icon size={16} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
        {visible.length === 0 && <p className="ap-muted" style={{ padding: '4px 10px' }}>No matching settings.</p>}
      </nav>

      <div className="ap-body">
        {active === 'appearance' && (
          <section aria-label="Appearance settings">
            <h2><Palette size={17} aria-hidden /> Appearance</h2>
            <div style={{ padding: '10px 0 12px', borderBottom: '1px solid var(--ap-line, #e9e5dc)' }}>
              <div className="ap-row-label" style={{ marginBottom: 8 }}>Skin</div>
              <SkinPicker
                wide
                value={a.skin}
                onChange={(skin) => props.onAppearanceChange(selectSkinPreset(a, skin))}
              />
            </div>
            <Row label={<><Sun size={15} aria-hidden /> Theme</>} hint="System = your OS setting">
              <Segmented<ThemeChoice>
                ariaLabel="Theme"
                value={a.theme}
                onChange={(theme) => setA({ theme })}
                options={[
                  { id: 'light', label: <><Sun size={13} aria-hidden /> Light</> },
                  { id: 'dark', label: <><Moon size={13} aria-hidden /> Dark</> },
                  { id: 'system', label: <><Monitor size={13} aria-hidden /> System</> },
                ]}
              />
            </Row>
            <Row label="Density">
              <Segmented<DensityChoice>
                ariaLabel="Density"
                value={a.density}
                onChange={(density) => setA({ density })}
                options={[
                  { id: 'compact', label: 'Compact' },
                  { id: 'comfortable', label: 'Comfortable' },
                  { id: 'spacious', label: 'Spacious' },
                ]}
              />
            </Row>
            <Row label="Reduce motion">
              <Switch ariaLabel="Reduce motion" on={a.reduceMotion} onChange={(reduceMotion) => setA({ reduceMotion })} />
            </Row>
            <h3>Typography</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <TypographyControls typography={a.typography} onChange={setT} />
            </div>
            <p
              className="ap-preview"
              style={{
                fontFamily: 'var(--whoop-font-family, Georgia, serif)',
                fontSize: 'var(--whoop-font-size, 18px)',
                lineHeight: 'var(--whoop-line-height, 1.65)',
                maxWidth: 'var(--whoop-measure, 72ch)',
              }}
            >
              18. An email purporting to be from Vostrel requested a change of bank details. The
              attribution of that request remains in dispute.
            </p>
          </section>
        )}

        {active === 'workspace' && (
          <section aria-label="Workspace settings">
            <h2><LayoutPanelLeft size={17} aria-hidden /> Workspace</h2>
            <Row
              label={<><Focus size={15} aria-hidden /> Focus workspace</>}
              hint="⌘⇧F · Esc exits"
            >
              <Switch ariaLabel="Focus workspace" on={props.focus} onChange={props.onFocusChange} />
            </Row>
            <Row
              label={<><PanelLeft size={15} aria-hidden /> Files rail</>}
              hint={props.onRailCollapsedChange ? undefined : 'From the rail itself'}
            >
              <Switch
                ariaLabel="Files rail expanded"
                on={!(props.railCollapsed ?? false)}
                onChange={props.onRailCollapsedChange ? (open) => props.onRailCollapsedChange?.(!open) : undefined}
              />
            </Row>
            <Row
              label={<><PanelRight size={15} aria-hidden /> Side panel</>}
              hint={props.onRightPanelOpenChange ? 'AI · Notes · Disclosure' : 'From the top bar'}
            >
              <Switch
                ariaLabel="Side panel open"
                on={props.rightPanelOpen ?? false}
                onChange={props.onRightPanelOpenChange}
              />
            </Row>
            <h3>Demo date</h3>
            <Row
              label={<><CalendarClock size={15} aria-hidden /> Today</>}
              hint="Deadline maths only"
            >
              <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="ap-date"
                  type="date"
                  aria-label="Demo clock today"
                  value={props.demoClock}
                  disabled={!props.onDemoClockChange}
                  onChange={(e) => props.onDemoClockChange?.(e.target.value)}
                />
                {props.demoClock ? (
                  <button className="ap-btn" disabled={!props.onDemoClockChange} onClick={() => props.onDemoClockChange?.('')}>
                    Use real today
                  </button>
                ) : (
                  <span className="ap-badge ap-ok">real today</span>
                )}
              </span>
            </Row>
            <h3><Keyboard size={13} aria-hidden /> Shortcuts</h3>
            <table className="ap-table">
              <tbody>
                {SHORTCUTS.map((s) => (
                  <tr key={s.keys}>
                    <td style={{ width: 110 }}><span className="ap-kbd">{s.keys}</span></td>
                    <td>{s.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {active === 'ai' && (
          <section aria-label="AI settings">
            <h2><Sparkles size={17} aria-hidden /> AI</h2>
            <Row
              label="Answer mode"
              hint={providerLocalityLabel(props.aiMode, aiConfig)}
            >
              {props.onAiModeChange ? (
                <AiModeSwitch
                  mode={props.aiMode}
                  localityLabel={providerLocalityLabel(props.aiMode, aiConfig)}
                  onToggle={() => setAiMode(props.aiMode === 'demo' ? 'local' : 'demo')}
                />
              ) : (
                <span className="ap-badge">Demo (read-only)</span>
              )}
            </Row>
            <h3>Endpoints</h3>
            <table className="ap-table">
              <tbody>
                <tr>
                  <td><Cloud size={14} aria-hidden /> Cloud (Demo)</td>
                  <td className="ap-muted">
                    {aiConfig.cloudEndpoint
                      ? `${aiConfig.cloudEndpoint} · ${aiConfig.cloudModel}`
                      : 'Not connected — labelled local extracts'}
                  </td>
                  <td>
                    {aiConfig.cloudEndpoint ? (
                      <span className="ap-badge ap-ok"><Check size={11} aria-hidden /> Configured</span>
                    ) : (
                      <span className="ap-badge">Not connected</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td><HardDrive size={14} aria-hidden /> Local (Ollama)</td>
                  <td className="ap-muted">{aiConfig.ollamaEndpoint} · {aiConfig.ollamaModel} (checked when you ask)</td>
                  <td><span className="ap-badge">{providerLocalityLabel('local', aiConfig)}</span></td>
                </tr>
              </tbody>
            </table>
          </section>
        )}

        {active === 'connections' && (
          <section aria-label="Connection settings">
            <h2><PlugZap size={17} aria-hidden /> Connections</h2>
            <table className="ap-table">
              <tbody>
                {connections.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td><span className={`ap-badge ap-${c.level.toLowerCase()}`}>{c.level}</span></td>
                    <td className="ap-muted">{c.status}</td>
                    <td>
                      {c.connected ? (
                        <span className="ap-badge ap-ok"><Check size={11} aria-hidden /> Connected</span>
                      ) : (
                        <button className="ap-btn" disabled title={`${c.name} is not connected in this build`}>
                          Not connected
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {active === 'privacy' && (
          <section aria-label="Privacy settings">
            <h2><ShieldCheck size={17} aria-hidden /> Privacy</h2>
            <Row label={<><Lock size={15} aria-hidden /> L3 stays on this machine</>} hint="Blocked before any cloud call">
              <span className="ap-badge ap-l3">Always on</span>
              <Switch ariaLabel="L3 stays on this machine (always on)" on disabled />
            </Row>
            <Row label="L2 is disclosed" hint="Synthetic only · logged">
              <span className="ap-badge ap-l2">Always on</span>
              <Switch ariaLabel="L2 disclosure (always on)" on disabled />
            </Row>
            <Row label="L0–L1" hint="Configured services · logged">
              <span className="ap-badge ap-l1">Logged</span>
            </Row>
            <h3>Disclosure log</h3>
            <Row
              label="Hash-chained record"
              hint={
                props.disclosure
                  ? `${props.disclosure.entries} entries · chain ${
                      props.disclosure.chainOk ? 'verified' : props.disclosure.chainOk === null ? 'checking…' : 'BROKEN'
                    }`
                  : 'In the vault'
              }
            >
              {props.disclosure?.onOpen ? (
                <button className="ap-btn" onClick={props.disclosure.onOpen}>Open log</button>
              ) : (
                <span className="ap-badge">In Disclosure</span>
              )}
            </Row>
          </section>
        )}

        {active === 'about' && (
          <section aria-label="About">
            <h2><Info size={17} aria-hidden /> About</h2>
            <Row label="Whoop Whoop" hint={props.version ?? 'M1 demo build — GAR–LCIA Hackathon 2027'} />
            <Row
              label="Case vault"
              hint={`${props.vaultLabel ?? 'Case vault'}${props.synthetic === true ? ' · synthetic demo case (CC BY 4.0), no real client data' : ''}`}
            />
            <Row label="Engine" hint="Morrow engine (Apache-2.0) · plain Markdown" />
            <Row label="Appearance">
              <button className="ap-btn" onClick={() => props.onAppearanceChange(clampAppearance(DEFAULT_APPEARANCE))}>
                <RotateCcw size={14} aria-hidden /> Reset appearance
              </button>
            </Row>
          </section>
        )}
      </div>
    </div>
  );
}
