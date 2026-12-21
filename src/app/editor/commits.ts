import type { Editor } from '@tiptap/core';
import { isMac } from '../platform/desktop';
import { stepProperties } from '../workspace';

// open editors register here so exports and shutdown can save the latest keystrokes first
// a commit may finish asynchronously (a pdf highlight is written by a worker
// and then to disk); callers about to reload or close await the returned
// promise, callers that cannot wait still start every commit synchronously
const pending = new Set<() => void | Promise<void>>();
let focused: Editor | null = null;

export function registerCommit(commit: () => void | Promise<void>): () => void {
  pending.add(commit);
  return () => pending.delete(commit);
}

export function commitEditors(): Promise<void> {
  // snapshot: an editor mounted by a commit during this flush waits for the
  // next one, and one unmounted mid-flush has already committed itself in
  // its cleanup. Every editor is attempted even when one throws, so a
  // broken editor cannot starve the others' keystrokes; the first error
  // still surfaces to the caller once all have run.
  let failure: unknown;
  let failed = false;
  const finishing: Promise<void>[] = [];
  for (const commit of [...pending]) {
    if (!pending.has(commit)) continue;
    try {
      const done = commit();
      if (done) finishing.push(done);
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
  }
  if (failed) {
    // async commits already started keep going; the sync error is the
    // caller's to see now, exactly as before async commits existed
    void Promise.allSettled(finishing);
    throw failure;
  }
  return Promise.all(finishing).then(() => undefined);
}

export function setFocusedEditor(editor: Editor | null, onlyIf?: Editor): void {
  // an unmounting editor clears focus only when it still holds it, never
  // the editor that took focus after it
  if (onlyIf && focused !== onlyIf) return;
  focused = editor;
}

export function focusedEditor(): Editor | null {
  return focused && !focused.isDestroyed ? focused : null;
}

// page editors by page id, so the Whoop shell can hand the open
// document's editor its tracked-revision anchor specs (decorations)
// without owning the editor instance. Last mount wins; unmount only
// clears its own registration.
const pageEditors = new Map<string, Editor>();

export function registerPageEditor(pageId: string, editor: Editor): () => void {
  pageEditors.set(pageId, editor);
  return () => {
    if (pageEditors.get(pageId) === editor) pageEditors.delete(pageId);
  };
}

export function pageEditor(pageId: string): Editor | null {
  const editor = pageEditors.get(pageId);
  return editor && !editor.isDestroyed ? editor : null;
}

// routes native menu undo and redo to the editor, or to a plain text field
export function undoRedo(direction: 'undo' | 'redo'): void {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    document.execCommand(direction);
    return;
  }
  // a canvas shown inside a page keeps its own history, the menu sends it the same keys
  const canvas = active instanceof HTMLElement ? active.closest('.canvas-view') : null;
  if (canvas) {
    canvas.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        shiftKey: direction === 'redo',
        bubbles: true,
        ...(isMac ? { metaKey: true } : { ctrlKey: true }),
      }),
    );
    return;
  }
  if (focused && !focused.isDestroyed && focused.view.dom.contains(active)) {
    if (direction === 'undo') focused.commands.undo();
    else focused.commands.redo();
    return;
  }
  // anywhere else, such as a property's menu, it steps back through property changes
  stepProperties(direction);
}

// true when ctrl+z belongs to whatever has focus, text being typed, the page editor or a canvas
export function ownsUndo(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !['checkbox', 'radio', 'button'].includes(target.type);
  if (target instanceof HTMLTextAreaElement) return true;
  return (
    target instanceof HTMLElement && (target.isContentEditable || target.closest('.canvas-view') !== null)
  );
}
