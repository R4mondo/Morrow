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
import { chooseAnchors, headingJumpIndex, stackMarginTops, wordCount } from './inlineRevision';
import { applySuggestion, parseRevisions, revisionFromTextChange } from './trackchanges';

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
  // N1 (2026-12-21): anchors resolve the edited occurrence ordinal
  // derived from marked text; repeated-word regressions live in
  // inlineAnchor.test.ts
  const typing = (base: string, next: string) => {
    const r = revisionFromTextChange(base, next, 'You', { id: 'r1' });
    if (!r.ok) throw new Error(r.error);
    return { marked: r.text, rev: parseRevisions(r.text)[0]! };
  };
  it('typing revision: inserted text is in the editor -> ins anchor', () => {
    const base = 'Vostrel requested a change.';
    const next = 'An email purporting to be from Vostrel requested a change.';
    const { marked, rev } = typing(base, next);
    const a = chooseAnchors(marked, rev, next, 'user');
    expect(a).toHaveLength(1);
    expect(a[0]!.kind).toBe('ins');
    expect(next.slice(a[0]!.index, a[0]!.index + a[0]!.text.length)).toBe(a[0]!.text);
  });
  it('AI pending: vault still holds the original -> del anchor on the old wording', () => {
    const base = 'Vostrel requested a change.';
    const r = applySuggestion(base, 'Vostrel requested', 'An email purporting to be from Vostrel requested', 'AI', {
      id: 'r1', source: 'ai', cleanBase: true,
    });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    expect(chooseAnchors(r.text, rev, base, 'ai')).toEqual([
      { kind: 'del', text: 'Vostrel requested', index: 0, occurrence: 1 },
    ]);
  });
  it('pure insertion anchors; pure user deletion draws nothing (absent half never falls back)', () => {
    const ins = typing('the dispute', 'the alleged dispute');
    expect(chooseAnchors(ins.marked, ins.rev, 'the alleged dispute', 'user')[0]?.kind).toBe('ins');
    const del = typing('the alleged dispute', 'the dispute');
    expect(chooseAnchors(del.marked, del.rev, 'the dispute', 'user')).toEqual([]);
  });
  it('block-boundary whitespace in the diff does not break the anchor', () => {
    const { marked, rev } = typing('First ends.', 'First ends.\nChecked against the bundle.');
    const a = chooseAnchors(marked, rev, 'First ends.Checked against the bundle.', 'user');
    expect(a).toHaveLength(1);
    expect(a[0]!.text).toBe('Checked against the bundle.');
  });
  it('no anchor when the editor text no longer matches (margin note still shows)', () => {
    const { marked, rev } = typing('Vostrel requested a change.', 'Vostrel demanded a change.');
    expect(chooseAnchors(marked, rev, 'Something else entirely.', 'user')).toEqual([]);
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
    expect(shell).toContain('data-whoop-rev');
    expect(shell).toContain('setRevisionAnchors');
  });
  it('geometry: 36em text, margin column, narrow fallback, frameless', () => {
    expect(css).toMatch(/\.ws-habit[^{]*\.whoop-doc-wrap\{[^}]*grid-template-columns:minmax\(632px,calc\(var\(--whoop-font-size,18px\)\*36 \+ 112px\)\) 220px/);
    expect(css).toMatch(/is-narrow[^{]*\.whoop-doc-wrap\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
    expect(css).toContain('#faf8f3');
    expect(css).toContain('caret-color:#25466a');
    expect(css).toContain('.whoop-rev-ins');
    expect(css).toContain('.whoop-rev-del');
    expect(css).not.toMatch(/\.ws-(paper|minimal|margin)\b/);
    expect(css).toMatch(/has\(\.whoop-doc-wrap\)[^{]*\.whoop-reset-btn/);
    expect(css).toMatch(/has\(\.whoop-doc-wrap\)[^{]*\.ap-capsule span:last-child\{display:none\}/);
  });
});

// Habit self-check 2026-12-21 (kimi26): full-path walk of typing /
// revision marks / margin notes / status bar against Word+Obsidian
// habits. Each case below was red before its fix.
describe('habit self-check fixes', () => {
  it('status-bar count: CJK characters count individually (Word 字数), latin by word', () => {
    expect(wordCount('仲裁庭应当在三十日内作出裁决')).toBe(14);
    expect(wordCount('the tribunal shall decide')).toBe(4);
    expect(wordCount('Aldermere 公司 v Vostrel 公司')).toBe(7); // 3 latin + 4 CJK
    expect(wordCount('第 3 条 Article 3')).toBe(5); // 第/条 + 3 + Article + 3
    expect(wordCount('，。、；：')).toBe(0); // CJK punctuation is not 字数
    expect(wordCount('')).toBe(0);
  });

  it('outline jump: empty headings and h4-h6 cannot shift the target', () => {
    // outline lists only non-empty headings, all levels; the DOM holds
    // every heading. Indexing the DOM list by outline index landed on
    // the wrong heading whenever an empty or deep heading preceded it.
    const dom = ['Facts', '', 'Sub-issue', 'Detail', 'Law'];
    expect(headingJumpIndex(dom, 0)).toBe(0);
    expect(headingJumpIndex(dom, 1)).toBe(2);
    expect(headingJumpIndex(dom, 3)).toBe(4);
    expect(headingJumpIndex(dom, 4)).toBe(-1);
    expect(shell).toMatch(/h1.*h2.*h3.*h4.*h5.*h6/);
  });

  it('margin notes stack by their real heights, not a fixed 92px guess', () => {
    // a long AI note (180px) followed by a note anchored 40px later:
    // fixed-height stacking overlapped them
    expect(stackMarginTops([100, 140], [180, 60], 18)).toEqual([100, 298]);
    expect(stackMarginTops([100, 110, 400], 80, 16)).toEqual([100, 196, 400]);
    // notes never start above the outline block (floor)
    expect(stackMarginTops([10, 30], [60, 60], 18, 150)).toEqual([150, 228]);
    expect(shell).toContain('offsetHeight');
  });

  it('decision popover: clicking the marked words again closes it, Escape closes it', () => {
    expect(shell).toMatch(/setOpenRev\(\(prev\) => \(prev === id \? null : id\)\)/);
    expect(shell).toMatch(/Escape/);
  });

  it('status bar shows selection count while text is selected (Word habit)', () => {
    expect(shell).toContain('selectionchange');
    expect(shell).toMatch(/of \{wordCount\(text\)\} words/);
  });
});

describe('habit self-check: frameless focus + synthetic on doc screen', () => {
  it('editor focus draws no box (减框减线)', () => {
    expect(css).toMatch(/\.whoop-editor \.ProseMirror:focus\{outline:none\}/);
  });
  it('status bar carries Synthetic demo on the doc screen (storyboard seg 1/5)', () => {
    expect(shell).toContain('Synthetic demo');
    expect(shell).toMatch(/synthetic=\{vaultIsSynthetic\(state\)\}/);
  });
});
