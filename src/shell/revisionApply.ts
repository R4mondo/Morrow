/**
 * Revision write-back guard (Lane E, S52; GLM P1-8).
 *
 * The old path rebuilt the whole document from a component-local plain
 * text snapshot and overwrote the vault with page.setDoc: edits made in
 * the editor while a revision was pending were silently lost, and
 * headings/lists/marks were flattened to paragraphs.
 *
 * This module applies an accepted revision as a single phrase
 * replacement inside the *current* vault document tree:
 * - the phrase must occur exactly once in a single text node of the
 *   latest doc, otherwise the write is refused (conflict), never
 *   guessed;
 * - only that text node's string changes; node types, attrs, marks and
 *   every other node are preserved by construction;
 * - a request for another document, or one whose base version is
 *   missing, is rejected before anything is touched.
 * The caller compares `baseVersion` with the page's current
 * `updatedAt` to report that the document moved on, but a moved-on
 * document still applies cleanly when the phrase is intact — that is
 * the concurrent-edit case this exists for.
 */
import type { DocNode } from '../core/model';

export interface RevisionRequest {
  requestId: string;
  documentId: string;
  /** page.updatedAt when the suggestion was made */
  baseVersion: number;
  actor: 'ai' | 'user';
  from: string;
  to: string;
}

export type RevisionApplyResult =
  | { status: 'applied'; doc: DocNode; versionMoved: boolean }
  | { status: 'conflict'; reason: string }
  | { status: 'rejected'; reason: string };

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    count += 1;
    // overlapping occurrences are distinct places the phrase could
    // mean ("the the" in "the the the"): count them, refuse to guess
    at = haystack.indexOf(needle, at + 1);
  }
  return count;
}

/**
 * The doc flattened the way docText() (shell/data.ts) presented it when
 * the suggestion was made: text nodes joined directly (a phrase split
 * by a mark boundary or hardBreak reads as one phrase there), with a
 * newline before each paragraph/heading/list item. An occurrence
 * visible in that text but split across nodes is still an occurrence
 * the arbitrator saw — it must count against exact-once even though
 * only a within-node occurrence can be replaced.
 */
function flatText(node: DocNode, parts: string[] = []): string {
  if (typeof node.text === 'string') parts.push(node.text);
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem') parts.push('\n');
  node.content?.forEach((child) => flatText(child, parts));
  return parts.join('');
}

/** every text node in the tree, in document order */
function textNodes(node: DocNode, out: DocNode[] = []): DocNode[] {
  if (typeof node.text === 'string') out.push(node);
  node.content?.forEach((child) => textNodes(child, out));
  return out;
}

/** deep copy with the single phrase occurrence replaced in its node */
function replaceInTree(node: DocNode, from: string, to: string, state: { done: boolean }): DocNode {
  if (!state.done && typeof node.text === 'string' && node.text.includes(from)) {
    state.done = true;
    return { ...node, text: node.text.replace(from, to) };
  }
  if (!node.content) return node;
  return { ...node, content: node.content.map((child) => replaceInTree(child, from, to, state)) };
}

export function applyRevision(
  currentDoc: DocNode | undefined,
  currentVersion: number,
  request: RevisionRequest,
  openDocumentId: string,
): RevisionApplyResult {
  if (request.documentId !== openDocumentId)
    return { status: 'rejected', reason: 'Revision belongs to a different document.' };
  if (!Number.isFinite(request.baseVersion))
    return { status: 'rejected', reason: 'Revision has no base version; refusing to apply.' };
  if (!request.from || request.from === request.to)
    return { status: 'rejected', reason: 'Revision changes nothing.' };
  if (!currentDoc) return { status: 'conflict', reason: 'Document is no longer available.' };

  const nodes = textNodes(currentDoc);
  const withinNode = nodes.reduce((n, node) => n + countOccurrences(node.text ?? '', request.from), 0);
  const occurrences = countOccurrences(flatText(currentDoc), request.from);
  if (occurrences === 0)
    return {
      status: 'conflict',
      reason: 'The text this revision targets has changed since it was suggested. Nothing was written.',
    };
  if (occurrences > 1 || withinNode !== 1)
    return {
      status: 'conflict',
      reason: `The targeted text now occurs ${occurrences} times; refusing to guess which one. Nothing was written.`,
    };
  // exactly one occurrence in the presented text and it sits inside a
  // single text node: the only case that can be replaced safely. A
  // lone occurrence split across nodes (mark boundary) lands above as
  // withinNode 0 and is refused, as before.
  const doc = replaceInTree(currentDoc, request.from, request.to, { done: false });
  return { status: 'applied', doc, versionMoved: currentVersion !== request.baseVersion };
}
