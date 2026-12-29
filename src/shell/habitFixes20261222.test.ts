// Habit three-fix, items 2+3 CSS (kimi26, 2026-12-22): document zoom
// (ctrl/meta+wheel + status-bar −/%/+, same --whoop-font-size source as
// Aa; Aa no longer swallows Cmd±; desktop onZoom shows %) and table
// fidelity in the writing scope (no fixed-layout squeeze, header row
// sticks). Pure zoom maths lives in appearance.ts.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { docZoomPercent, fontSizeForDocZoom, wheelZoomSteps } from './appearance';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
const settings = readFileSync(path.join(here, 'SettingsPanel.tsx'), 'utf8');
const writing = readFileSync(path.join(here, 'writing.css'), 'utf8');

describe('document zoom maths (Aa font size is the one source)', () => {
  it('18px reads as 100%, percent round-trips through font size', () => {
    expect(docZoomPercent(18)).toBe(100);
    expect(docZoomPercent(27)).toBe(150);
    expect(docZoomPercent(14)).toBe(78);
    expect(fontSizeForDocZoom(100)).toBe(18);
    expect(fontSizeForDocZoom(150)).toBe(27);
    // clamped to the typography limits, never past them
    expect(fontSizeForDocZoom(400)).toBe(32);
    expect(fontSizeForDocZoom(10)).toBe(14);
  });

  it('wheel deltas accumulate: a mouse notch steps, pinch trickle adds up', () => {
    // one ctrl+wheel notch up (deltaY -100) = +2px steps, no remainder
    expect(wheelZoomSteps(0, -100, 0)).toEqual({ steps: 2, remainder: 0 });
    expect(wheelZoomSteps(0, 100, 0)).toEqual({ steps: -2, remainder: 0 });
    // trackpad pinch sends many small deltas: they accumulate to a step
    let acc = 0;
    let steps = 0;
    for (let i = 0; i < 10; i++) {
      const r = wheelZoomSteps(acc, -6, 0);
      acc = r.remainder;
      steps += r.steps;
    }
    expect(steps).toBe(1);
    expect(acc).toBe(10); // 60 units in, one 50-unit step spent
    // line-mode deltas (deltaMode 1) are normalised, zero is a no-op
    expect(wheelZoomSteps(0, -3, 1).steps).toBe(1);
    expect(wheelZoomSteps(20, 0, 0)).toEqual({ steps: 0, remainder: 20 });
  });
});

describe('document zoom wiring', () => {
  it('ctrl/meta+wheel over the document adjusts the Aa font size', () => {
    expect(shell).toMatch(/addEventListener\('wheel'/);
    expect(shell).toContain("closest('.whoop-doc-wrap')");
    expect(shell).toMatch(/e\.ctrlKey \|\| e\.metaKey/);
    // 2026-12-23: discrete steps superseded by continuous pinch zoom
    expect(shell).toContain('pinchZoomFontSize');
    expect(shell).toContain('updateTypography');
  });

  it('status bar carries − / % / + reading-size controls', () => {
    const bar = shell.slice(shell.indexOf('whoop-statusbar'), shell.indexOf('whoop-statusbar') + 2200);
    expect(bar).toContain('whoop-zoom-ctl');
    expect(bar).toContain('docZoomPercent');
    expect(bar).toMatch(/aria-label="Reading size smaller"/);
    expect(bar).toMatch(/aria-label="Reading size larger"/);
  });

  it('Aa popover no longer swallows Cmd± (desktop window zoom keeps it)', () => {
    const aa = settings.slice(settings.indexOf('export function AaPopover'), settings.indexOf('// --- focus controls'));
    expect(aa).not.toMatch(/metaKey \|\| e\.ctrlKey/);
    expect(aa).not.toContain('⌘+ / ⌘−');
  });

  it('shell subscribes to desktop onZoom and shows the percent', () => {
    expect(shell).toContain('desktop?.onZoom');
    expect(shell).toContain('whoop-zoom-pill');
  });
});

describe('writing-scope table fidelity', () => {
  it('tables size to content and scroll sideways instead of squeezing', () => {
    expect(writing).toMatch(/\.whoop-doc-wrap[^{]*table\{[^}]*table-layout:auto/);
    // fills the page when narrow, grows to content (and scrolls) when wide
    expect(writing).toMatch(/\.whoop-doc-wrap[^{]*table\{[^}]*width:100%/);
    expect(writing).toMatch(/\.whoop-doc-wrap[^{]*table\{[^}]*min-width:max-content/);
    expect(writing).toMatch(/\.tableWrapper\{[^}]*overflow-x:auto/);
  });

  it('first-row header cells stick (long tables scroll in their own box)', () => {
    // top:0 inside the wrapper scroll box; a page-offset top would push
    // the header down inside the wrapper (measured 2026-12-22)
    expect(writing).toMatch(/tr:first-child>th\{[^}]*position:sticky[^}]*top:0/);
    expect(writing).toMatch(/\.tableWrapper:has\(>table tr:nth-child\(16\)\)\{[^}]*max-height:/);
  });
});
