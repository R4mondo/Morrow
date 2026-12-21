// Raymond 2026-12-20: check the macOS traffic-light position against the
// new logo/case-title rail top, expanded and collapsed.
// Native geometry (src-tauri/src/lib.rs): Overlay title bar, hidden
// title, traffic_light_position (16, 21). macOS buttons are 12px with
// 8px gaps, so the group spans x 16..68, y 21..33, centre y 27.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, 'shell.css'), 'utf8');
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
const libRs = readFileSync(path.resolve(here, '../../src-tauri/src/lib.rs'), 'utf8');

// last matching rule wins in this file's phase-layered cascade
const lastBlock = (selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blocks = [...css.matchAll(new RegExp(`${esc}\\{([^}]*)\\}`, 'g'))];
  return blocks.at(-1)?.[1] ?? '';
};
const px = (block: string, prop: string) =>
  Number(block.match(new RegExp(`${prop}:(\\d+)px`))?.[1] ?? NaN);

describe('macOS traffic lights vs rail top (2026-12-20)', () => {
  it('native window is Overlay + hidden title, lights at (16,21)', () => {
    expect(libRs).toContain('TitleBarStyle::Overlay');
    expect(libRs).toContain('.hidden_title(true)');
    expect(libRs).toContain('traffic_light_position(tauri::LogicalPosition::new(16.0, 21.0))');
  });

  it('expanded: logo/title start right of the lights, same row centre', () => {
    const rail = lastBlock('html[data-desktop="darwin"] .whoop-rail:not(.collapsed)');
    const top = lastBlock(
      'html[data-desktop="darwin"] .whoop-rail:not(.collapsed) .whoop-rail-top',
    );
    // rail left padding 14 + rail-top clearance = content x, must clear 68
    expect(14 + px(top, 'padding-left')).toBeGreaterThanOrEqual(86);
    // row centre: padding-top 8 + half of the 38px row = 27 = light centre
    expect(px(rail, 'padding-top')).toBe(0);
  });

  it('collapsed: logo sits below a 46px light row inside the drag region', () => {
    const rail = lastBlock('html[data-desktop="darwin"] .whoop-rail.collapsed');
    const top = lastBlock('html[data-desktop="darwin"] .whoop-rail.collapsed .whoop-rail-top');
    // 8 + 38 = 46 > light bottom 33, and the blank strip is part of
    // .whoop-rail-top (data-tauri-drag-region), not dead rail padding
    expect(px(rail, 'padding-top')).toBe(8);
    expect(px(top, 'padding-top')).toBe(30);
    expect(px(rail, 'padding-top') + px(top, 'padding-top')).toBe(38);
  });

  it('collapsed light row is painted rail-colour out to x80', () => {
    const strip = lastBlock('html[data-desktop="darwin"] .whoop-rail.collapsed::before');
    expect(px(strip, 'width')).toBe(80);
    expect(px(strip, 'height')).toBe(38);
  });

  it('compact overlay peek keeps the expanded clearance', () => {
    const peek = lastBlock('html[data-desktop="darwin"] .whoop.is-compact .whoop-rail.w-peek');
    expect(px(peek, 'padding-top')).toBe(0);
    const peekTop = lastBlock(
      'html[data-desktop="darwin"] .whoop.is-compact .whoop-rail.w-peek .whoop-rail-top',
    );
    expect(px(peekTop, 'padding-left')).toBeGreaterThanOrEqual(72);
  });

  it('drag region covers the clearance; controls stay clickable', () => {
    expect(shell).toContain('<div className="whoop-rail-top" data-tauri-drag-region>');
    expect(shell).toMatch(/whoop-mark-wrap"[^>]*data-tauri-drag-region/);
    // vault + collapse buttons carry no drag attribute, clicks survive
    expect(shell).not.toMatch(/whoop-vault-btn"[^>]*data-tauri-drag-region/);
  });

  it('web never draws fake lights', () => {
    expect(css).not.toMatch(/traffic-light-dot|fake-light/);
    expect(shell).not.toMatch(/traffic-light-dot|fake-light/);
  });

  // habit fix 2026-12-22: the vault/name selector leaves the traffic-
  // light row (Obsidian vault switcher habit: rail foot, above
  // Settings, menu opens upward). The light row keeps logo + collapse.
  it('rail top holds only logo + collapse, no vault selector', () => {
    const topStart = shell.indexOf('className="whoop-rail-top"');
    const topEnd = shell.indexOf('className="whoop-search-btn"', topStart);
    const top = shell.slice(topStart, topEnd);
    expect(top).toContain('whoop-mark-wrap');
    expect(top).toContain('Collapse sidebar');
    expect(top).not.toContain('whoop-vault-btn');
    expect(top).not.toContain('vaultLabel');
  });

  it('vault selector sits at the rail foot, above Settings', () => {
    const vault = shell.indexOf('whoop-vault-foot');
    const settings = shell.indexOf('whoop-nav-settings');
    expect(vault).toBeGreaterThan(-1);
    expect(settings).toBeGreaterThan(vault);
    // collapsed rail keeps an icon-only switcher in the same foot slot
    expect(shell).toContain('whoop-vault-btn--icon');
  });

  it('vault menu opens upward from the foot anchor', () => {
    const toggle = shell.slice(shell.indexOf('const toggleVaultMenu'), shell.indexOf('const toggleVaultMenu') + 700);
    expect(toggle).toContain('bottom:');
    expect(toggle).not.toContain('top: r.bottom');
    expect(shell).toMatch(/vaultMenuPos \? \{ left: vaultMenuPos\.left, bottom: vaultMenuPos\.bottom \}/);
  });
});
