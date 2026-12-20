// Woop writing surface three variants (Raymond 2026-12-20 23:14):
// A paper (default) / B minimal / C margin. Pure-logic + source-shape
// guards; live node-identity / no-lost-keystroke proof is the CDP sweep
// in hidden_files/writing-surface-20261220/sweep.mjs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_TYPOGRAPHY,
  appearanceRootClass,
  clampAppearance,
  loadAppearance,
  saveAppearance,
  saveTypography,
  writingSurfaceShortcutAction,
} from './appearance';
import type { StorageLike } from './appearance';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
const settings = readFileSync(path.join(here, 'SettingsPanel.tsx'), 'utf8');

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('writingSurface setting', () => {
  it('defaults to paper; old archives without the field fall back to paper', () => {
    expect(DEFAULT_APPEARANCE.writingSurface).toBe('paper');
    expect(clampAppearance(null).writingSurface).toBe('paper');
    expect(clampAppearance({ theme: 'dark' }).writingSurface).toBe('paper');
    const old = memoryStorage({
      'whoop-appearance': JSON.stringify({ typography: DEFAULT_TYPOGRAPHY, theme: 'light' }),
    });
    expect(loadAppearance(old).writingSurface).toBe('paper');
  });

  it('accepts the three variants and rejects anything else', () => {
    expect(clampAppearance({ writingSurface: 'minimal' }).writingSurface).toBe('minimal');
    expect(clampAppearance({ writingSurface: 'margin' }).writingSurface).toBe('margin');
    expect(clampAppearance({ writingSurface: 'zen' as never }).writingSurface).toBe('paper');
    expect(clampAppearance({ writingSurface: 42 as never }).writingSurface).toBe('paper');
  });

  it('round-trips through storage and saveTypography does not erase it', () => {
    const storage = memoryStorage();
    saveAppearance({ ...DEFAULT_APPEARANCE, writingSurface: 'margin' }, storage);
    expect(loadAppearance(storage).writingSurface).toBe('margin');
    saveTypography({ ...DEFAULT_TYPOGRAPHY, fontSize: 20 }, storage);
    const loaded = loadAppearance(storage);
    expect(loaded.writingSurface).toBe('margin');
    expect(loaded.typography.fontSize).toBe(20);
  });

  it('root class carries exactly one ws-* class alongside theme/density/focus', () => {
    for (const ws of ['paper', 'minimal', 'margin'] as const) {
      const cls = appearanceRootClass({ ...DEFAULT_APPEARANCE, writingSurface: ws }, true);
      const wsClasses = cls.split(' ').filter((c) => c.startsWith('ws-'));
      expect(wsClasses).toEqual([`ws-${ws}`]);
      expect(cls).toContain('ap-theme-light');
      expect(cls).toContain('ap-focus');
    }
  });

  it('Cmd/Ctrl+Shift+1/2/3 switch variants; focus key and plain digits untouched', () => {
    expect(writingSurfaceShortcutAction({ key: '!', code: 'Digit1', metaKey: true, shiftKey: true })).toBe('paper');
    expect(writingSurfaceShortcutAction({ key: '@', code: 'Digit2', metaKey: true, shiftKey: true })).toBe('minimal');
    expect(writingSurfaceShortcutAction({ key: '#', code: 'Digit3', ctrlKey: true, shiftKey: true })).toBe('margin');
    expect(writingSurfaceShortcutAction({ key: '2', metaKey: true })).toBeNull();
    expect(writingSurfaceShortcutAction({ key: '2', metaKey: true, shiftKey: true, altKey: true })).toBeNull();
    expect(writingSurfaceShortcutAction({ key: 'F', metaKey: true, shiftKey: true })).toBeNull();
    expect(writingSurfaceShortcutAction({ key: '4', code: 'Digit4', metaKey: true, shiftKey: true })).toBeNull();
  });
});

describe('writing surface wiring (source shape)', () => {
  it('editor identity is protected: key={open.id} kept, resident wrap, no variant-conditional remount', () => {
    expect(shell).toMatch(/<DocScreen\s+key=\{open\.id\}/);
    expect(shell).toMatch(/<DocRevisions key=\{open\.id\}/);
    // one always-rendered wrap around DocScreen+DocRevisions; only the
    // root ws-* class changes between variants, never the tree shape
    expect(shell).toContain('className="whoop-doc-wrap"');
    expect(shell).not.toMatch(/whoop-doc-wrap[^"]*\$\{/);
    expect(shell).not.toMatch(/writingSurface\s*===\s*'(paper|minimal|margin)'\s*\?\s*</);
  });

  it('the second copy of the document is gone in every variant', () => {
    expect(shell).toContain('showPreview={false}');
  });

  it('Aa popover and Settings both expose the three-segment switch', () => {
    expect(settings).toContain('Writing surface');
    for (const label of ['Paper', 'Minimal', 'Margin']) expect(settings).toContain(label);
    expect(shell).toContain('writingSurface={appearance.writingSurface}');
  });

  it('writing.css carries the three real geometries', () => {
    const css = readFileSync(path.join(here, 'writing.css'), 'utf8');
    // A: warm paper, 648px text column at 18px/1.7
    expect(css).toMatch(/\.ws-paper[^{]*\.whoop-doc\{[^}]*\*36 \+ 144px/); // 36em text = 648px at 18px, sweep-measured
    expect(css).toContain('#faf8f3');
    // B: borderless, no paper card, chrome fades while typing
    expect(css).toMatch(/\.ws-minimal[^{]*\.whoop-editor\{[^}]*border:0/);
    expect(css).toContain('ws-typing');
    // C: two-column grid, margin notes beside the text, narrow fallback
    expect(css).toMatch(/\.ws-margin[^{]*\.whoop-doc-wrap\{[^}]*grid-template-columns/);
    expect(css).toMatch(/is-narrow[^{]*\.whoop-doc-wrap/);
    // caret is the brand navy in every variant, not the Morrow rust
    expect(css).toContain('caret-color:#25466a');
    // Raymond 2026-12-20 late: fewer boxes/lines — paper has no border
    // or shadow, top capsule and margin cards are frameless, decisions
    // are text not boxed buttons; whitespace/alignment/type divide
    expect(css).toMatch(/\.ws-paper \.whoop-doc\{[^}]*box-shadow:none/);
    expect(css).toMatch(/\.ws-margin[^{]*\.tc-item\{[^}]*border:0/);
    expect(css).toMatch(/\.whoop-revisions \.tc-btn[^{]*\{[^}]*border:0/);
    expect(css).not.toMatch(/border-left:3px/);
  });
});
