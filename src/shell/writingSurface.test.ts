// Woop writing surface, habit edition (Raymond 2026-12-20 23:59: A/B/C
// none selectable — one surface built from Word/Obsidian habits).
// Decision record: hidden_files/writing-surface-20261220/habits-decision.md
// Pure-logic + source-shape guards; live geometry / anchor / no-lost-
// keystroke proof is the CDP sweep (shots2/).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APPEARANCE,
  appearanceRootClass,
  clampAppearance,
} from './appearance';
import { chooseAnchor, stackMarginTops, wordCount } from './inlineRevision';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
const settings = readFileSync(path.join(here, 'SettingsPanel.tsx'), 'utf8');
const css = readFileSync(path.join(here, 'writing.css'), 'utf8');

describe('single habit surface, no variant choice', () => {
  it('root class is always ws-habit whatever the archived writingSurface says', () => {
    for (const ws of ['paper', 'minimal', 'margin'] as const) {
      const cls = appearanceRootClass({ ...DEFAULT_APPEARANCE, writingSurface: ws }, true);
      expect(cls.split(' ').filter((c) => c.startsWith('ws-'))).toEqual(['ws-habit']);
      expect(cls).toContain('ap-focus');
    }
    expect(clampAppearance(null).writingSurface).toBe('paper'); // archive compat only
  });

  it('no three-segment selector in Aa or Settings, no variant shortcut wiring', () => {
    expect(settings).not.toContain('WritingSurfaceSegmented');
    expect(settings).not.toContain('Writing surface');
    expect(shell).not.toContain('writingSurfaceShortcutAction');
    expect(shell).not.toContain('onWritingSurfaceChange');
  });

  it('editor identity protected: key={open.id}, resident wrap, no conditional remount', () => {
    expect(shell).toMatch(/<DocScreen\s+key=\{open\.id\}/);
    expect(shell).toMatch(/<DocRevisions key=\{`rev-\$\{open\.id\}`\}/); // distinct from DocScreen key: duplicate keys + fragment = two docs side by side
    expect(shell).toContain('className="whoop-doc-wrap"');
  });

  it('no second copy of the document: no RevisionBar strip on the writing surface', () => {
    expect(shell).not.toContain('<RevisionBar');
    expect(shell).not.toContain('Document preview');
  });
});

describe('inline anchor choice (the half that lives in the editor)', () => {
  const text = 'An email purporting to be from Vostrel requested a change.';
  it('typing revision: inserted text is in the editor -> ins anchor', () => {
    const a = chooseAnchor({ deleted: 'Vostrel requested', inserted: 'purporting to be from Vostrel requested' }, text, 'user');
    expect(a).toEqual({ kind: 'ins', text: 'purporting to be from Vostrel requested', index: 9 });
  });
  it('AI pending: vault still holds the original -> del anchor on the old wording', () => {
    const a = chooseAnchor({ deleted: 'Vostrel requested', inserted: 'An email purporting to be from Vostrel requested' }, 'Vostrel requested a change.', 'ai');
    expect(a).toEqual({ kind: 'del', text: 'Vostrel requested', index: 0 });
  });
  it('pure insertion / pure deletion anchor on whichever half exists', () => {
    expect(chooseAnchor({ inserted: 'alleged ' }, 'the alleged dispute', 'user')?.kind).toBe('ins');
    expect(chooseAnchor({ deleted: 'alleged ' }, 'the alleged dispute', 'user')?.kind).toBe('del');
  });
  it('block-boundary whitespace in the diff does not break the anchor', () => {
    const a = chooseAnchor({ inserted: '\nChecked against the bundle.' }, '…end. Checked against the bundle.', 'user');
    expect(a).toEqual({ kind: 'ins', text: 'Checked against the bundle.', index: 6 });
  });
  it('no anchor when neither half is present (margin note still shows)', () => {
    expect(chooseAnchor({ deleted: 'gone', inserted: 'also gone' }, text, 'user')).toBeNull();
    expect(chooseAnchor({}, text, 'user')).toBeNull();
  });
  it('margin notes stack without overlapping each other', () => {
    expect(stackMarginTops([100, 110, 400], 80, 16)).toEqual([100, 196, 400]);
    expect(stackMarginTops([], 80, 16)).toEqual([]);
  });
  it('word count for the status bar', () => {
    expect(wordCount('  one two\nthree  ')).toBe(3);
    expect(wordCount('')).toBe(0);
  });
});

describe('habit layout wiring (source shape)', () => {
  it('doc screen defaults the file rail to the narrow track', () => {
    expect(shell).toContain('docRailOpen');
    expect(shell).toMatch(/screen === 'doc' \? !\(docRailOpen \?\? false\)/);
  });
  it('backlinks folded at the bottom as plain link rows; properties folded', () => {
    expect(shell).toContain('whoop-backlinks');
    expect(shell).toMatch(/<details className="whoop-backlinks">/);
    expect(shell).toMatch(/<details className="whoop-properties">/);
  });
  it('status bar: word count, pending count, track toggle (Word bottom bar)', () => {
    expect(shell).toContain('whoop-statusbar');
    expect(shell).toContain('pending');
    expect(shell).toContain('Track changes');
  });
  it('margin notes + outline + in-place decision popover exist', () => {
    expect(shell).toContain('whoop-margin-note');
    expect(shell).toContain('whoop-outline');
    expect(shell).toContain('whoop-rev-pop');
    expect(shell).toContain('whoop-ins');
    expect(shell).toContain('whoop-del');
  });
  it('geometry: 36em text, margin column, narrow fallback, frameless', () => {
    expect(css).toMatch(/\.ws-habit[^{]*\.whoop-doc-wrap\{[^}]*grid-template-columns:minmax\(632px,calc\(var\(--whoop-font-size,18px\)\*36 \+ 112px\)\) 220px/);
    expect(css).toMatch(/is-narrow[^{]*\.whoop-doc-wrap\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
    expect(css).toContain('#faf8f3');
    expect(css).toContain('caret-color:#25466a');
    expect(css).toContain('::highlight(whoop-ins)');
    expect(css).toContain('::highlight(whoop-del)');
    expect(css).not.toMatch(/\.ws-(paper|minimal|margin)\b/);
    expect(css).toMatch(/has\(\.whoop-doc-wrap\)[^{]*\.whoop-reset-btn/);
    expect(css).toMatch(/has\(\.whoop-doc-wrap\)[^{]*\.ap-capsule span:last-child\{display:none\}/);
  });
});
