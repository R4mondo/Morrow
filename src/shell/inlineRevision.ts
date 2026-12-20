// Inline revision anchoring for the habit writing surface
// (2026-12-20 23:59, habits-decision.md). The vault document holds
// only one half of a pending revision — final text for the typist's
// own edit, original text while an AI suggestion waits — and the
// marked full text lives in the revision sidecar. So the half that
// exists in the editor is underlined/struck in place (CSS Custom
// Highlight, never mutating the ProseMirror DOM) and the other half
// rides in the margin note anchored to the same paragraph. True
// in-document ins/del nodes are a later PageEditor-plugin job; this
// layer is honest about which half it can draw.

export interface Anchor {
  kind: 'ins' | 'del';
  text: string;
  /** offset into the editor plain text */
  index: number;
}

/**
 * Pick the revision half present in the editor text. Origin decides
 * preference when both substrings happen to occur: the typist's
 * inserted wording is what they see; an AI suggestion's deleted
 * wording is what still stands until accepted.
 */
export function chooseAnchor(
  rev: { deleted?: string; inserted?: string },
  editorText: string,
  origin: 'user' | 'ai' | undefined,
): Anchor | null {
  const halves: { kind: 'ins' | 'del'; text?: string }[] =
    origin === 'ai'
      ? [
          { kind: 'del', text: rev.deleted },
          { kind: 'ins', text: rev.inserted },
        ]
      : [
          { kind: 'ins', text: rev.inserted },
          { kind: 'del', text: rev.deleted },
        ];
  for (const half of halves) {
    if (!half.text) continue;
    // diffs carry block-boundary whitespace (a trailing-paragraph edit
    // inserts "\nChecked…") that the editor textContent does not have;
    // anchor on the trimmed wording
    const needle = half.text.trim();
    if (!needle) continue;
    const index = editorText.indexOf(needle);
    if (index >= 0) return { kind: half.kind, text: needle, index };
  }
  return null;
}

/** Margin-note tops: anchored to their paragraph, pushed down only
 *  enough to never overlap the previous note. */
export function stackMarginTops(tops: number[], noteHeight: number, gap: number): number[] {
  const out: number[] = [];
  let floor = -Infinity;
  for (const top of tops) {
    const placed = Math.max(top, floor);
    out.push(placed);
    floor = placed + noteHeight + gap;
  }
  return out;
}

export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}
