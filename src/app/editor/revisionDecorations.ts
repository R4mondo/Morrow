// Tracked-revision marks inside the editor (2026-12-21, N1 fix):
// the half of a pending revision that lives in the document is drawn
// as a ProseMirror inline decoration — real in-editor ins/del
// presentation that the editor itself renders and keeps aligned,
// replacing the old CSS-Highlight + positioned-line overlay that
// anchored on the first occurrence of a repeated word.
//
// Decorations, not marks/nodes: a mark would enter the document
// JSON, persist to the vault, join undo history and be typed into.
// A decoration is presentation only; the revision truth stays in
// the marked sidecar text, and accept/reject never read this layer.
// What remains short of Word: the absent half (deleted wording of a
// typing edit, inserted wording of an AI suggestion) is not in the
// document, so it cannot be an inline node here — it stays in the
// margin note. True both-halves inline nodes would require the
// editor document itself to carry revision nodes, a schema +
// persistence change, not a decoration.

import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { resolveAnchor } from '../../shell/inlineRevision';
import type { AnchorSpec } from '../../shell/inlineRevision';

interface RevisionDecorationState {
  specs: AnchorSpec[];
  decorations: DecorationSet;
}

export const revisionDecorationsKey = new PluginKey<RevisionDecorationState>('whoopRevisionDecorations');

/** Text-node text plus the PM position of every char, with a block
 *  separator between textblocks — the same basis docText() diffs
 *  (paragraph/heading/listItem each end a line), so an occurrence
 *  ordinal derived from marked text means the same thing here.
 *  Patrol 1652 (S8 P2): without separators a needle could form
 *  across a block boundary ("sh" + "all …") and steal the anchor
 *  from the edited occurrence, or shift its ordinal. */
function docTextWithPositions(doc: PMNode): { text: string; posAt: number[] } {
  let text = '';
  const posAt: number[] = [];
  let blocks = 0;
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (blocks > 0) {
        text += '\n';
        posAt.push(pos);
      }
      blocks++;
      return true;
    }
    if (!node.isText) return true;
    const value = node.text ?? '';
    for (let i = 0; i < value.length; i++) posAt.push(pos + i);
    text += value;
    return false;
  });
  return { text, posAt };
}

export function revisionDecorationSet(doc: PMNode, specs: AnchorSpec[]): DecorationSet {
  if (specs.length === 0) return DecorationSet.empty;
  const { text, posAt } = docTextWithPositions(doc);
  const decorations: Decoration[] = [];
  for (const spec of specs) {
    const anchor = resolveAnchor(spec, text);
    if (!anchor) continue; // drifted context: margin note only, never a wrong mark
    const from = posAt[anchor.index];
    const to = posAt[anchor.index + anchor.text.length - 1];
    if (from === undefined || to === undefined) continue;
    // an inline decoration must stay inside one textblock; a match
    // that only exists across a block boundary is not the edit
    if (doc.resolve(from).parent !== doc.resolve(to).parent) continue;
    decorations.push(
      Decoration.inline(from, to + 1, {
        class: `whoop-rev whoop-rev-${spec.kind}`,
        'data-whoop-rev': spec.revId,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

/** Hand the editor the current revision anchor specs (empty clears).
 *  Meta-only transaction: no doc change, no undo step, no commit. */
export function setRevisionAnchors(editor: Editor, specs: AnchorSpec[]): void {
  if (editor.isDestroyed) return;
  const current = revisionDecorationsKey.getState(editor.state);
  if (current && JSON.stringify(current.specs) === JSON.stringify(specs)) return;
  editor.view.dispatch(editor.state.tr.setMeta(revisionDecorationsKey, specs).setMeta('addToHistory', false));
}

export const RevisionDecorations = Extension.create({
  name: 'whoopRevisionDecorations',
  addProseMirrorPlugins() {
    return [
      new Plugin<RevisionDecorationState>({
        key: revisionDecorationsKey,
        state: {
          init: () => ({ specs: [], decorations: DecorationSet.empty }),
          apply(tr, value) {
            const specs = tr.getMeta(revisionDecorationsKey) as AnchorSpec[] | undefined;
            if (specs) {
              return { specs, decorations: revisionDecorationSet(tr.doc, specs) };
            }
            if (tr.docChanged && value.specs.length > 0) {
              // re-resolve against the edited doc rather than mapping
              // positions: typing into the marked words must drop or
              // move the mark honestly, not stretch it over new text
              return { specs: value.specs, decorations: revisionDecorationSet(tr.doc, value.specs) };
            }
            return value;
          },
        },
        props: {
          decorations: (state) => revisionDecorationsKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
