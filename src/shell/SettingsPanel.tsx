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
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_TYPOGRAPHY,
  SHORTCUTS,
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
} from './appearance';
import type {
  AppearanceSettings,
  DensityChoice,
  FontFamilyChoice,
  ThemeChoice,
  TypographySettings,
} from './appearance';
import { readAiConfig } from './ai';
import type { AiConfig, AiMode, DataLevel } from './ai';

// --- scoped styles (ap- prefix, injected once) ------------------------------

const AP_CSS = `
.ap-root{--ap-bg:#f7f7f5;--ap-surface:#fff;--ap-ink:#1c1c1e;--ap-muted:#777;--ap-line:#e2e2de;--ap-hover:#eceae4;--ap-accent:#25466a;--ap-accent-soft:#eaf0f6}
.ap-root.ap-theme-dark{--ap-bg:#17181a;--ap-surface:#202124;--ap-ink:#eceae4;--ap-muted:#9a9a94;--ap-line:#33353a;--ap-hover:#2b2d31;--ap-accent:#9dbfdd;--ap-accent-soft:#26364a}
@media (prefers-color-scheme:dark){.ap-root.ap-theme-system{--ap-bg:#17181a;--ap-surface:#202124;--ap-ink:#eceae4;--ap-muted:#9a9a94;--ap-line:#33353a;--ap-hover:#2b2d31;--ap-accent:#9dbfdd;--ap-accent-soft:#26364a}}
.whoop.ap-root{background:var(--ap-bg);color:var(--ap-ink);font-size:var(--whoop-ui-font-size,13px)}
.whoop.ap-root .whoop-rail,.whoop.ap-root .whoop-right,.whoop.ap-root .whoop-card,.whoop.ap-root .whoop-table,.whoop.ap-root .whoop-editor,.whoop.ap-root .whoop-msg-ai,.whoop.ap-root .whoop-ask{background:var(--ap-surface);border-color:var(--ap-line);color:var(--ap-ink)}
.whoop.ap-root .whoop-rail{border-right-color:var(--ap-line)}
.whoop.ap-root .whoop-right{border-left-color:var(--ap-line)}
.whoop.ap-root .whoop-nav button.on,.whoop.ap-root .whoop-files button.on,.whoop.ap-root .whoop-tree-row.on,.whoop.ap-root .whoop-nav-settings.on,.whoop.ap-root .whoop-right-tabs>button.on{background:var(--ap-hover)}
.whoop.ap-root .whoop-muted,.whoop.ap-root .whoop-vault-sub{color:var(--ap-muted)}
.whoop.ap-root .whoop-table td{padding-top:var(--whoop-row-pad-y,9px);padding-bottom:var(--whoop-row-pad-y,9px);border-bottom-color:var(--ap-line)}
.whoop.ap-root .whoop-nav button,.whoop.ap-root .whoop-files{font-size:var(--whoop-ui-font-size,13px)}
.whoop.ap-root .whoop-doc{max-width:var(--whoop-measure,72ch);margin-inline:auto}
.whoop.ap-root .whoop-editor .ProseMirror,.whoop.ap-root .whoop-card pre,.whoop.ap-root .whoop-doc pre{font-family:var(--whoop-font-family,serif);font-size:var(--whoop-font-size,18px);line-height:var(--whoop-line-height,1.65)}
.whoop.ap-root .whoop-editor .ProseMirror p{margin-bottom:var(--whoop-para-spacing,.6em)}
.whoop.ap-root .whoop-answer,.whoop.ap-root .whoop-msg{font-size:var(--whoop-side-font-size,15px);line-height:var(--whoop-line-height,1.65)}
.whoop.ap-root.ap-reduce-motion *{transition:none!important;animation:none!important}
.whoop.ap-root.ap-focus{grid-template-columns:1fr!important}
.whoop.ap-root.ap-focus .whoop-rail,.whoop.ap-root.ap-focus .whoop-right{display:none}
.whoop.ap-root.ap-focus .whoop-main{padding:24px clamp(20px,6vw,96px)}
.ap-aa-wrap{position:relative;display:inline-flex}
.ap-capsule{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ap-line,#ccc);border-radius:999px;padding:4px 12px;font:inherit;font-size:13px;background:var(--ap-surface,#fff);color:var(--ap-ink,#1c1c1e);cursor:pointer}
.ap-capsule:hover{border-color:var(--ap-muted,#999)}
.ap-capsule .ap-aa-glyph{font-family:Georgia,'Times New Roman',serif;font-weight:650}
.ap-pop{position:absolute;top:calc(100% + 8px);right:0;z-index:60;width:320px;max-width:92vw;background:var(--ap-surface,#fff);color:var(--ap-ink,#1c1c1e);border:1px solid var(--ap-line,#e2e2de);border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.18);padding:14px;display:flex;flex-direction:column;gap:12px}
.ap-pop-head{display:flex;align-items:center;gap:8px;font-weight:650;font-size:13px}
.ap-pop-head .ap-spacer{flex:1}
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
.ap-slider{display:grid;grid-template-columns:18px 1fr 52px;align-items:center;gap:9px;font-size:12.5px;color:var(--ap-muted,#666)}
.ap-slider output{text-align:right;font-variant-numeric:tabular-nums;color:var(--ap-ink,#111);font-size:12.5px}
.ap-slider input[type=range]{width:100%;accent-color:var(--ap-accent,#25466a);cursor:pointer}
.ap-preview{border-top:1px solid var(--ap-line,#eee);padding-top:10px;margin:0}
.ap-muted{color:var(--ap-muted,#777);font-size:12.5px;line-height:1.5}
.ap-focus-hint{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:55;display:inline-flex;align-items:center;gap:8px;border:1px solid var(--ap-line,#e2e2de);background:var(--ap-surface,#fff);color:var(--ap-muted,#666);border-radius:999px;padding:6px 8px 6px 14px;font:inherit;font-size:12.5px;box-shadow:0 8px 28px rgba(0,0,0,.14);cursor:pointer}
.ap-focus-hint kbd,.ap-kbd{font:11px ui-monospace,monospace;border:1px solid var(--ap-line,#ddd);border-bottom-width:2px;border-radius:5px;padding:1px 5px;color:var(--ap-ink,#333)}
.ap-panel{display:grid;grid-template-columns:190px 1fr;gap:0;background:var(--ap-surface,#fff);border:1px solid var(--ap-line,#e2e2de);border-radius:14px;overflow:hidden;max-width:980px}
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
.ap-switch{position:relative;width:42px;height:24px;flex:none;border:0;border-radius:999px;background:#c9c9c4;cursor:pointer;padding:0;transition:background .15s}
.ap-switch::after{content:'';position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:left .15s}
.ap-switch.on{background:var(--ap-accent,#25466a)}
.ap-switch.on::after{left:21px}
.ap-switch:disabled{opacity:.45;cursor:default}
.ap-badge{border-radius:999px;padding:2px 9px;font-size:11.5px;background:var(--ap-hover,#eee);color:var(--ap-muted,#555);white-space:nowrap}
.ap-badge.ap-l3{background:#fbe3e0;color:#8c1d12}.ap-badge.ap-l2{background:#fdf3d7;color:#7a5b00}
.ap-badge.ap-l1{background:#e2f2e4;color:#14532d}.ap-badge.ap-l0{background:#eee;color:#555}
.ap-badge.ap-ok{background:#e2f2e4;color:#14532d}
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
            <span className="ap-preset-a" style={{ fontSize: Math.min(22, p.settings.fontSize) }}>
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

// --- Aa capsule + popover ---------------------------------------------------

export interface AaPopoverProps {
  typography: TypographySettings;
  onChange: (next: TypographySettings) => void;
}

/**
 * Top-bar Aa capsule (Obsidian/Word-style). Sliders apply live through
 * onChange; the shell writes CSS variables, so the document behind the
 * popover reflows as you drag. ⌘+ / ⌘− adjust size while it is open.
 */
export function AaPopover({ typography, onChange }: AaPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const t = clampTypography(typography);

  useEffect(() => {
    ensureAppearanceStyles();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      if ((e.metaKey || e.ctrlKey) && (e.key === '+' || e.key === '=' || e.key === '-')) {
        e.preventDefault();
        const delta = e.key === '-' ? -1 : 1;
        onChange(clampTypography({ ...t, fontSize: t.fontSize + delta }));
      }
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
        aria-label={`Typography: ${t.fontSize}px, ${t.fontFamily}, line height ${t.lineHeight}. Adjust reading size and font`}
        aria-expanded={open}
        title="Typography — size, font, line height, width"
        onClick={() => setOpen(!open)}
      >
        <span className="ap-aa-glyph">Aa</span>
        <span>{t.fontSize}</span>
      </button>
      {open && (
        <div className="ap-pop" role="dialog" aria-label="Typography">
          <div className="ap-pop-head">
            <Type size={15} aria-hidden /> Typography
            <span className="ap-spacer" />
            <span className="ap-kbd">⌘+ / ⌘−</span>
            <button className="ap-icon-btn" aria-label="Close typography" title="Close" onClick={() => setOpen(false)}>
              <X size={15} aria-hidden />
            </button>
          </div>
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
          <p className="ap-muted">Display only — document content and export format are unchanged.</p>
        </div>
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
      <Focus size={14} aria-hidden /> Focus workspace <kbd>Esc</kbd> to exit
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
  { id: 'appearance', label: 'Appearance', Icon: Palette, keywords: 'theme dark light density font size typography serif sans motion' },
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
            <p className="ap-muted">Applies immediately and is remembered on this machine.</p>
            <Row label={<><Sun size={15} aria-hidden /> Theme</>} hint="System follows your operating system.">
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
            <Row label="Density" hint="Row height in tables and lists.">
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
            <Row label="Reduce motion" hint="Turns off transitions and animation in the workspace.">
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
            <p className="ap-muted">Give the case the whole desk, or bring the rails back.</p>
            <Row
              label={<><Focus size={15} aria-hidden /> Focus workspace</>}
              hint="Hides both rails; document keeps its reading width. ⌘⇧F toggles, Esc exits and restores the rails as they were."
            >
              <Switch ariaLabel="Focus workspace" on={props.focus} onChange={props.onFocusChange} />
            </Row>
            <Row
              label={<><PanelLeft size={15} aria-hidden /> Files rail</>}
              hint={props.onRailCollapsedChange ? 'Case navigation and file tree on the left.' : 'Controlled from the rail itself in this build.'}
            >
              <Switch
                ariaLabel="Files rail expanded"
                on={!(props.railCollapsed ?? false)}
                onChange={props.onRailCollapsedChange ? (open) => props.onRailCollapsedChange?.(!open) : undefined}
              />
            </Row>
            <Row
              label={<><PanelRight size={15} aria-hidden /> Side panel</>}
              hint={props.onRightPanelOpenChange ? 'AI Insight, Notes and Disclosure on the right.' : 'Controlled from the top bar in this build.'}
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
              hint="Pins the date used for deadline maths only; case data is unchanged."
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
            <p className="ap-muted">Where answers are produced. Every call is written to the disclosure log.</p>
            <Row
              label="Answer mode"
              hint={
                props.aiMode === 'demo'
                  ? 'Demo: synthetic data only; L3 material is blocked before any cloud call.'
                  : 'Local: Ollama on this machine; nothing leaves it.'
              }
            >
              <Segmented<AiMode>
                ariaLabel="AI mode"
                value={props.aiMode}
                onChange={setAiMode}
                disabled={!props.onAiModeChange && !props.onToggleAiMode}
                options={[
                  { id: 'demo', label: <><Cloud size={13} aria-hidden /> Demo</>, title: 'Cloud demo, synthetic data only' },
                  { id: 'local', label: <><HardDrive size={13} aria-hidden /> Local</>, title: 'Ollama on this machine' },
                ]}
              />
            </Row>
            <h3>Endpoints</h3>
            <table className="ap-table">
              <tbody>
                <tr>
                  <td><Cloud size={14} aria-hidden /> Cloud (Demo)</td>
                  <td className="ap-muted">
                    {aiConfig.cloudEndpoint
                      ? `${aiConfig.cloudEndpoint} · ${aiConfig.cloudModel}`
                      : 'Not connected — Demo answers are labelled local retrieval extracts, not model answers.'}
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
                  <td><span className="ap-badge">On this machine</span></td>
                </tr>
              </tbody>
            </table>
            <p className="ap-muted">
              Endpoint and model are set by build configuration in this version; there is no key
              entry here, and no key is stored in the vault.
            </p>
          </section>
        )}

        {active === 'connections' && (
          <section aria-label="Connection settings">
            <h2><PlugZap size={17} aria-hidden /> Connections</h2>
            <p className="ap-muted">
              What may touch case material, by sensitivity level. Anything not connected says so —
              there are no placeholder connect buttons.
            </p>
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
            <p className="ap-muted">Classification decides where material may be processed. These are policy, not preferences.</p>
            <Row label={<><Lock size={15} aria-hidden /> L3 stays on this machine</>} hint="Strictly confidential material is blocked before any cloud call and only processed locally.">
              <span className="ap-badge ap-l3">Always on</span>
              <Switch ariaLabel="L3 stays on this machine (always on)" on disabled />
            </Row>
            <Row label="L2 is disclosed" hint="Confidential material sent to a cloud demo is synthetic-only here and recorded in the disclosure log.">
              <span className="ap-badge ap-l2">Always on</span>
              <Switch ariaLabel="L2 disclosure (always on)" on disabled />
            </Row>
            <Row label="L0–L1" hint="Public or low-sensitivity material may use configured services; calls are still logged.">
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
                  : 'Every AI call and edit is appended to a hash-chained log in the vault.'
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
              hint={`${props.vaultLabel ?? 'Aldermere v. Vostrel'}${props.synthetic === false ? '' : ' · synthetic demo case (CC BY 4.0), no real client data'}`}
            />
            <Row label="Engine" hint="Built on the Morrow vault/editor engine (Apache-2.0). Case files stay as plain Markdown in the vault." />
            <Row label="Appearance" hint="Reset theme, density and typography to defaults on this machine.">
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
