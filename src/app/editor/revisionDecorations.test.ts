// @vitest-environment happy-dom
// In-editor ins/del decorations (N1 fix 2026-12-21): the mark is a
// ProseMirror decoration on the edited occurrence, rendered by the
// editor itself; the document JSON carries no revision nodes.
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anchorSpecs } from '../../shell/inlineRevision';
import { parseRevisions, revisionFromTextChange } from '../../shell/trackchanges';
import { createExtensions } from './extensions';
import { revisionDecorationsKey, setRevisionAnchors } from './revisionDecorations';

vi.mock('./bases', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  onPagesChange: () => () => {},
}));

let editor: Editor | null = null;
const p = (text: string) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });

function make(paras: string[]): Editor {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: createExtensions({
      onBlockMenu: () => {},
      resolvePage: () => null,
      openTag: () => {},
      createChild: () => null,
      openDate: () => {},
      pages: () => [],
      findPages: () => [],
      createPage: () => null,
      renderEmbed: () => {},
    } as never),
    content: { type: 'doc', content: paras.map(p) } as never,
  });
  return editor;
}

afterEach(() => {
  editor?.destroy();
  editor = null;
});

const decorations = (target: Editor) =>
  revisionDecorationsKey.getState(target.state)?.decorations.find() ?? [];

describe('revision decorations', () => {
  it('marks the edited must in paragraph 2, not the first must', () => {
    const base = 'The tribunal must decide costs.\nThe respondent shall pay the deposit.';
    const next = 'The tribunal must decide costs.\nThe respondent must pay the deposit.';
    const r = revisionFromTextChange(base, next, 'You', { id: 'r1' });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    const target = make(next.split('\n'));
    setRevisionAnchors(target, anchorSpecs(r.text, rev, 'user'));
    const found = decorations(target);
    expect(found).toHaveLength(1);
    const deco = found[0]!;
    expect(target.state.doc.textBetween(deco.from, deco.to)).toBe('must');
    // paragraph 2, not paragraph 1
    expect(target.state.doc.resolve(deco.from).index(0)).toBe(1);
    const el = target.view.dom.querySelector('[data-whoop-rev="r1"]');
    expect(el?.textContent).toBe('must');
    expect(el?.className).toContain('whoop-rev-ins');
    // presentation only: no revision nodes/marks enter the document
    expect(JSON.stringify(target.getJSON())).not.toContain('whoop-rev');
  });

  it('typing before the mark keeps it on the same word; clearing specs removes it', () => {
    const base = 'Costs shall be decided.\nThe respondent shall pay.';
    const next = 'Costs shall be decided.\nThe respondent must pay.';
    const r = revisionFromTextChange(base, next, 'You', { id: 'r1' });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    const target = make(next.split('\n'));
    setRevisionAnchors(target, anchorSpecs(r.text, rev, 'user'));
    target.view.dispatch(target.state.tr.insertText('Further, ', 1));
    const found = decorations(target);
    expect(found).toHaveLength(1);
    expect(target.state.doc.textBetween(found[0]!.from, found[0]!.to)).toBe('must');
    expect(target.state.doc.resolve(found[0]!.from).index(0)).toBe(1);
    setRevisionAnchors(target, []);
    expect(decorations(target)).toHaveLength(0);
    expect(target.view.dom.querySelector('[data-whoop-rev]')).toBeNull();
  });

  it('drifted context drops the decoration instead of marking the wrong word', () => {
    const base = 'The tribunal must decide.\nThe respondent shall pay.';
    const next = 'The tribunal must decide.\nThe respondent must pay.';
    const r = revisionFromTextChange(base, next, 'You', { id: 'r1' });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    // editor holds different wording than the marked side text
    const target = make(['The tribunal must decide.', 'The claimant must pay.']);
    setRevisionAnchors(target, anchorSpecs(r.text, rev, 'user'));
    expect(decorations(target)).toHaveLength(0);
  });
});
