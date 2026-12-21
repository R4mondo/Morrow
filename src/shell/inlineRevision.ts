// Inline revision anchoring for the habit writing surface
// (2026-12-20 23:59, habits-decision.md; N1 fix 2026-12-21).
//
// The vault document holds only one half of a pending revision —
// final text for the typist's own edit, original text while an AI
// suggestion waits — and the marked full text lives in the revision
// sidecar. That half is drawn in place inside the editor (a
// ProseMirror decoration, see revisionDecorations.ts); the other
// half rides in the margin note.
//
// N1 (kimi26 review 2026-12-21): the old anchor took
// editorText.indexOf(needle) — the FIRST occurrence. In legal text
// shall/must/alleged and party names repeat constantly, so the mark
// landed on an unedited word while the real edit showed nothing.
// The fix derives the occurrence ordinal from the marked text
// itself (the single source of truth, so it can never go stale the
// way a stored offset in pending would after coalescing or a
// partial decision): walk the marked segments to the revision's
// offset in the side the editor holds, count which occurrence of
// the needle that is, and resolve the same ordinal in the editor
// text, verified against the surrounding context. Any mismatch
// degrades to margin-note-only — an absent mark is honest, a mark
// on the wrong word is not.

import { parseSegments } from './trackchanges';
import type { Revision } from './trackchanges';

export interface Anchor {
  kind: 'ins' | 'del';
  text: string;
  /** offset into the editor plain text the anchor resolved against */
  index: number;
  /** 1-based occurrence ordinal of `text` that was edited */
  occurrence: number;
}

/** Everything needed to find the edited occurrence in editor text,
 *  derived from the marked text; the editor plugin resolves these
 *  against the live ProseMirror document. */
export interface AnchorSpec {
  revId: string;
  kind: 'ins' | 'del';
  text: string;
  occurrence: number;
  /** whitespace-stripped context immediately before/after the needle
   *  in the marked side text; resolution must match both */
  before: string;
  after: string;
}

const CONTEXT = 32;
const stripWs = (s: string) => s.replace(/\s+/g, '');

/** A needle too short or punctuation-only is not anchored inline:
 *  the margin note still carries the revision. Marking the nth comma
 *  would be correct on paper and unreadable in practice, and any
 *  editor drift makes it the first thing to lie. */
function anchorable(needle: string): boolean {
  return needle.length >= 3 && /[\p{L}\p{N}]/u.test(needle);
}

function occurrenceAt(haystack: string, needle: string, offset: number): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1 || at > offset) return count;
    count++;
    if (at === offset) return count;
    from = at + 1;
  }
}

/**
 * Anchor specs for one revision. Origin decides which half the
 * editor holds: 'user' typing already landed (final text, inserted
 * half), 'ai' suggestion still waits (original text, deleted half).
 * The other half is NEVER anchored — a pure user deletion or pure
 * AI insertion has nothing in the editor to mark, and falling back
 * to the absent half struck/underlined an unrelated occurrence.
 * Multi-block halves yield one spec per block.
 */
export function anchorSpecs(marked: string, rev: Revision, origin: 'user' | 'ai' | undefined): AnchorSpec[] {
  const side: 'ins' | 'del' = (origin ?? rev.source ?? 'ai') === 'ai' ? 'del' : 'ins';
  const half = side === 'ins' ? rev.inserted : rev.deleted;
  if (!half) return [];

  // Rebuild the side text the editor holds and locate this
  // revision's half inside it, segment by segment.
  let sideText = '';
  let halfOffset = -1;
  for (const seg of parseSegments(marked)) {
    const inSide = seg.type === 'plain' || seg.type === side;
    if (!inSide) continue;
    if (
      halfOffset === -1 &&
      seg.type === side &&
      seg.start >= rev.start &&
      seg.end <= rev.end &&
      seg.text === half
    ) {
      halfOffset = sideText.length;
    }
    sideText += seg.text;
  }
  if (halfOffset === -1 || sideText.slice(halfOffset, halfOffset + half.length) !== half) {
    return [];
  }

  const specs: AnchorSpec[] = [];
  // split the half into blocks, keeping offsets into the half
  let cursor = 0;
  for (const part of half.split(/\n+/)) {
    const partStart = half.indexOf(part, cursor);
    cursor = partStart + part.length;
    const needle = part.trim();
    if (!anchorable(needle)) continue;
    const offset = halfOffset + partStart + (part.length - part.trimStart().length);
    if (sideText.slice(offset, offset + needle.length) !== needle) continue;
    const occurrence = occurrenceAt(sideText, needle, offset);
    if (occurrence === 0) continue;
    specs.push({
      revId: rev.id,
      kind: side,
      text: needle,
      occurrence,
      before: stripWs(sideText.slice(Math.max(0, offset - 64), offset)).slice(-CONTEXT),
      after: stripWs(sideText.slice(offset + needle.length, offset + needle.length + 64)).slice(0, CONTEXT),
    });
  }
  return specs;
}

/** Resolve a spec against editor plain text: the nth occurrence,
 *  and only when the surrounding context still matches — uncommitted
 *  typing that shifted ordinals degrades to no anchor instead of
 *  marking the wrong word. */
export function resolveAnchor(spec: AnchorSpec, editorText: string): Anchor | null {
  let from = 0;
  let index = -1;
  for (let n = 0; n < spec.occurrence; n++) {
    index = editorText.indexOf(spec.text, from);
    if (index === -1) return null;
    from = index + 1;
  }
  const before = stripWs(editorText.slice(Math.max(0, index - 96), index));
  const after = stripWs(editorText.slice(index + spec.text.length, index + spec.text.length + 96));
  if (spec.before && !before.endsWith(spec.before)) return null;
  if (spec.after && !after.startsWith(spec.after)) return null;
  return { kind: spec.kind, text: spec.text, index, occurrence: spec.occurrence };
}

/** All inline anchors for one revision in the given editor text. */
export function chooseAnchors(
  marked: string,
  rev: Revision,
  editorText: string,
  origin: 'user' | 'ai' | undefined,
): Anchor[] {
  return anchorSpecs(marked, rev, origin)
    .map((spec) => resolveAnchor(spec, editorText))
    .filter((a): a is Anchor => a !== null);
}

/** Margin-note tops: anchored to their paragraph, pushed down only
 *  enough to never overlap the previous note. Heights are the notes'
 *  real rendered heights (a long AI note is far taller than a short
 *  typing note; a fixed guess overlapped them), and `floor` keeps
 *  the first note below the in-flow outline block. */
export function stackMarginTops(
  tops: number[],
  noteHeight: number | number[],
  gap: number,
  floor = -Infinity,
): number[] {
  const out: number[] = [];
  let next = floor;
  tops.forEach((top, i) => {
    const placed = Math.max(top, next);
    out.push(placed);
    const h = Array.isArray(noteHeight) ? (noteHeight[i] ?? 92) : noteHeight;
    next = placed + h + gap;
  });
  return out;
}

/** Outline index -> DOM heading index. The outline lists only
 *  non-empty headings (all levels); the DOM holds every heading, so
 *  indexing one list by the other landed on the wrong heading
 *  whenever an empty heading came first. -1 when out of range. */
export function headingJumpIndex(domTexts: string[], outlineIndex: number): number {
  let seen = -1;
  for (let i = 0; i < domTexts.length; i++) {
    if (!domTexts[i]?.trim()) continue;
    seen++;
    if (seen === outlineIndex) return i;
  }
  return -1;
}

interface OutlineNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: OutlineNode[];
  text?: string;
}

/**
 * Patrol 1122 P2 (kimi26): outline and DOM from one source. The
 * outline used to collect only top-level headings and only their
 * text nodes, while the DOM jump counted every rendered h1-h6 —
 * a heading nested in a callout/blockquote, or made only of a page
 * link / inline math, shifted every later outline item by one.
 * Walk the whole doc tree in document order (the order the editor
 * renders), take inline text plus the label/target/latex a
 * non-text node renders as, and drop headings with no visible
 * text — exactly the set headingJumpIndex counts in the DOM.
 */
export function outlineHeadings(
  doc: OutlineNode | undefined,
): { level: number; text: string }[] {
  const out: { level: number; text: string }[] = [];
  const inlineText = (node: OutlineNode): string => {
    if (node.text) return node.text;
    // patrol 1152 P2: link/date mentions render as chips with text,
    // and a pageLink with an empty label falls back to its target —
    // all three were dropped, shifting every later outline item
    const firstText = (...values: unknown[]) =>
      values.find((value) => typeof value === 'string' && value.trim());
    const rendered =
      node.type === 'pageLink'
        ? firstText(node.attrs?.label, node.attrs?.alias, node.attrs?.target)
        : node.type === 'inlineMath'
          ? node.attrs?.latex
          : node.type === 'linkMention'
            ? firstText(node.attrs?.title, node.attrs?.href)
            : node.type === 'dateMention'
              ? // patrol 1512 P2: the DOM chip renders String(date)
                // whatever it is ([object Object], digits, null);
                // dropping a non-string date here shifted every
                // later outline jump by one heading
                (() => {
                  const date = node.attrs?.date;
                  const base = typeof date === 'string' ? date : String(date ?? '');
                  const time = node.attrs?.time;
                  const text =
                    typeof time === 'string' && time.trim() ? `${base} ${time}` : base;
                  return text.trim() ? text : '@';
                })()
              : undefined;
    const own = typeof rendered === 'string' ? rendered : '';
    return own + (node.content ?? []).map(inlineText).join('');
  };
  const walk = (node: OutlineNode) => {
    if (node.type === 'heading') {
      const text = (node.content ?? []).map(inlineText).join('').trim();
      if (text) {
        const level = Number(node.attrs?.level ?? 1);
        out.push({ level: Number.isFinite(level) ? Math.min(6, Math.max(1, Math.floor(level))) : 1, text });
      }
      return;
    }
    node.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return out;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Status-bar count, Word-style: CJK characters count individually
 *  （字数）, the rest by whitespace-separated word. A Chinese paragraph
 *  previously read as "1 words". */
export function wordCount(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  // patrol 1712: CJK punctuation separates latin words too
  // (Aldermere，Vostrel is two words, not one token)
  const rest = text.replace(CJK, ' ').replace(/[，。、；：！？…·「」『』（）【】]/g, ' ').trim();
  const words = rest
    ? rest.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length
    : 0;
  return cjk + words;
}
