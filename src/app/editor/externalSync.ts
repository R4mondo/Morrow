import type { Editor } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';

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
