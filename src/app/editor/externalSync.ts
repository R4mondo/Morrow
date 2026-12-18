import type { Editor } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import type { DocNode } from '../../core/model';

/**
 * Replace the editor content with a doc that changed outside this editor
 * (revision accepted, assistant edit, task ticked in another view, a
 * synced block's source page edited elsewhere) — wave10.
 *
 * A plain setContent records the whole-doc replace as one undo step, so
 * the next ctrl+z rolled the external change back wholesale and the
 * commit that followed persisted the resurrection (deleted revision
 * wording back, external edits lost; through SyncedBlock, another
 * page's slice). The external doc is a new baseline instead: state is
 * recreated around it, which clears the undo stack, so undo can only
 * ever reach typing done after the sync. No update event fires, so the
 * sync itself never commits back to the store.
 */
export function syncExternalContent(editor: Editor, content: unknown): void {
  if (editor.isDestroyed) return;
  editor.chain().setMeta('addToHistory', false).setContent(content as never, { emitUpdate: false }).run();
  const { doc, selection, plugins } = editor.state;
  editor.view.updateState(EditorState.create({ doc, selection, plugins }));
}

/**
 * Wave12: three-way merge at top-level-block granularity for the case an
 * external doc lands while the editor still holds uncommitted keystrokes
 * (the 250ms commit window). Replacing wholesale ate the typing; flushing
 * first would have overwritten the external change in the store instead —
 * either order silently lost one side. Blocks changed on only one side
 * take that side; a block changed on both sides keeps both versions
 * (local first) so nothing is silently dropped and the duplication is
 * visible for the user to resolve. A deletion against an edit keeps the
 * edit, for the same no-silent-loss reason.
 */
export function mergeExternalDoc(base: DocNode, local: DocNode, external: DocNode): DocNode {
  const baseBlocks = base.content ?? [];
  const localBlocks = local.content ?? [];
  const externalBlocks = external.content ?? [];
  const key = (block: DocNode) => JSON.stringify(block);
  // LCS is quadratic in block count; past a cap keep every local block and
  // append external blocks that are new against both base and local —
  // deletions go unapplied rather than either side being silently eaten
  if (baseBlocks.length * Math.max(localBlocks.length, externalBlocks.length) > 4_000_000) {
    const known = new Set([...baseBlocks, ...localBlocks].map(key));
    return {
      ...external,
      type: 'doc',
      content: [...localBlocks, ...externalBlocks.filter((block) => !known.has(key(block)))],
    };
  }
  const localMatch = lcsMatches(baseBlocks.map(key), localBlocks.map(key));
  const externalMatch = lcsMatches(baseBlocks.map(key), externalBlocks.map(key));

  const merged: DocNode[] = [];
  let b = 0;
  let l = 0;
  let e = 0;
  const same = (a: DocNode[], c: DocNode[]) =>
    a.length === c.length && a.every((block, i) => key(block) === key(c[i]!));
  const emitChunk = (baseSlice: DocNode[], localSlice: DocNode[], externalSlice: DocNode[]) => {
    if (same(localSlice, baseSlice)) merged.push(...externalSlice);
    else if (same(externalSlice, baseSlice) || same(localSlice, externalSlice))
      merged.push(...localSlice);
    else if (
      baseSlice.length > 1 &&
      localSlice.length === baseSlice.length &&
      externalSlice.length === baseSlice.length
    ) {
      // no stable anchor, but both sides edited in place (same block
      // count), so position pairs the blocks: edits to different blocks
      // then resolve per block, in order, instead of duplicating the chunk
      for (let i = 0; i < baseSlice.length; i++)
        emitChunk(baseSlice.slice(i, i + 1), localSlice.slice(i, i + 1), externalSlice.slice(i, i + 1));
    } else {
      // insertions/deletions in the chunk: drop blocks each side merely
      // kept from base (the other side's version of them is already in
      // its slice), then keep both sides' actual changes
      const changedOnly = (slice: DocNode[]) => {
        const kept = new Map<string, number>();
        for (const block of baseSlice) kept.set(key(block), (kept.get(key(block)) ?? 0) + 1);
        return slice.filter((block) => {
          const count = kept.get(key(block)) ?? 0;
          if (count === 0) return true;
          kept.set(key(block), count - 1);
          return false;
        });
      };
      const localChanged = changedOnly(localSlice);
      const externalChanged = changedOnly(externalSlice);
      if (same(localChanged, externalChanged)) merged.push(...localChanged);
      else merged.push(...localChanged, ...externalChanged);
    }
  };

  while (b < baseBlocks.length) {
    // next base block matched unchanged on both sides is a stable anchor
    let anchor = b;
    while (
      anchor < baseBlocks.length &&
      (localMatch.get(anchor) === undefined || externalMatch.get(anchor) === undefined)
    )
      anchor++;
    if (anchor >= baseBlocks.length) break;
    emitChunk(
      baseBlocks.slice(b, anchor),
      localBlocks.slice(l, localMatch.get(anchor)!),
      externalBlocks.slice(e, externalMatch.get(anchor)!),
    );
    merged.push(baseBlocks[anchor]!);
    b = anchor + 1;
    l = localMatch.get(anchor)! + 1;
    e = externalMatch.get(anchor)! + 1;
  }
  emitChunk(baseBlocks.slice(b), localBlocks.slice(l), externalBlocks.slice(e));
  return { ...external, type: 'doc', content: merged };
}

/** LCS alignment as base-index -> other-index for identical blocks. */
function lcsMatches(base: string[], other: string[]): Map<number, number> {
  const n = base.length;
  const m = other.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = base[i] === other[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const matches = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (base[i] === other[j]) {
      matches.set(i, j);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return matches;
}
