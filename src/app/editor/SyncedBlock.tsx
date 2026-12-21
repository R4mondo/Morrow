import { EditorContent, useEditor } from '@tiptap/react';
import { RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { anchorSlice, isBlockAnchor, replaceAnchorSlice } from '../../core/anchors';
import { inlineText } from '../../core/doc';
import { displayTitle } from '../../core/model';
import type { DocNode, PageId } from '../../core/model';
import { findPagesByTitle, pageIdByTitle, resolveLinkTarget } from '../../core/search';
import { t } from '../i18n';
import { createPage, openToday } from '../operations';
import { navigate, openPage } from '../router';
import { getSession, getState, run } from '../workspace';
import { createExtensions } from './extensions';
import { mergeExternalDoc, syncExternalContent } from './externalSync';

const SAVE_AFTER_MS = 400;

// a block or a heading's section of another page, edited right where it is shown. what is typed is written
// into that page, so every page showing the same block shows the change, the way notion's synced blocks do
export function SyncedBlock({
  sourceId,
  anchor,
  setAnchor,
}: {
  sourceId: PageId;
  anchor: string;
  setAnchor: (anchor: string | null) => void;
}) {
  const anchorRef = useRef(anchor);
  // the anchor can change when its heading is renamed, the latest one is read when saving
  useEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);
  const writing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // wave12: the slice as last committed here, so an external change
  // landing inside the save window can merge with pending typing
  // instead of replacing it (blur + sync ate the keystrokes, and the
  // timer then saved the external slice over them)
  const committed = useRef<DocNode>(
    anchorSlice(getState().docs[sourceId] ?? { type: 'doc' }, anchor) ?? { type: 'doc', content: [] },
  );
  // wave14: a composing save persists the merged slice but cannot write
  // it back into the editor, so the next save re-merges with the old
  // base. The slice it re-reads already contains the local blocks;
  // merging against it resurrects the stale local version next to any
  // further typing. Remember the pre-merge external slice and merge
  // against that while the stored slice is exactly what we persisted.
  const pendingExternal = useRef<{ persisted: string; external: DocNode } | null>(null);

  const editor = useEditor({
    extensions: createExtensions({
      pageId: sourceId,
      getTitle: (id) => (getState().pages[id] ? displayTitle(getState().pages[id]) : null),
      getIcon: (id) => getState().pages[id]?.icon ?? null,
      subscribe: (listener) => getSession().subscribe(listener),
      open: (id, target) => openPage(id, null, target),
      findPages: (query) =>
        findPagesByTitle(getState(), query, 8, getSession().unreadable).map((page) => ({
          id: page.id,
          title: displayTitle(page),
          path: '',
        })),
      createPage: (title) => createPage({ parentId: sourceId, title, open: false }),
      resolveTarget: (target) => resolveLinkTarget(getState(), target),
      createFromTarget: (target) => createPage({ title: target.split('/').pop() || target, open: false }),
      openTag: (tag) => navigate({ name: 'tag', tag }),
      // a synced block never shows other pages inside itself, so embeds can't go round in a loop
      renderEmbed: () => null,
      createChild: () => null,
      openDate: (date) => openToday(date),
      onBlockMenu: () => {},
      resolvePage: (title) => pageIdByTitle(getState(), title),
    }),
    content: anchorSlice(getState().docs[sourceId] ?? { type: 'doc' }, anchor) ?? {
      type: 'doc',
      content: [],
    },
    editorProps: { attributes: { class: 'prose synced-block-body', 'aria-label': t('editor.synced.label') } },
    onUpdate: ({ editor: current }) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        save((current.getJSON().content ?? []) as DocNode[]);
      }, SAVE_AFTER_MS);
    },
  });

  const save = (blocks: DocNode[], updateEditor = true) => {
    const source = getState().docs[sourceId];
    if (!source) return;
    // wave13: an external change that arrived while this block was
    // focused/composing was gated out of the sync below, so replacing
    // the slice with the stale editor content silently overwrote it in
    // the source page. Merge against the slice as it stands now.
    const slice = anchorSlice(source, anchorRef.current);
    const externalSide =
      slice &&
      pendingExternal.current &&
      JSON.stringify(slice.content ?? []) === pendingExternal.current.persisted
        ? pendingExternal.current.external
        : slice;
    const merged = externalSide
      ? mergeExternalDoc(committed.current, { type: 'doc', content: blocks }, externalSide)
      : { type: 'doc', content: blocks };
    const mergedBlocks = merged.content ?? [];
    const next = replaceAnchorSlice(source, anchorRef.current, mergedBlocks);
    if (!next) return;
    writing.current = true;
    run({ type: 'page.setDoc', id: sourceId, doc: next, now: Date.now() });
    writing.current = false;
    if (JSON.stringify(mergedBlocks) === JSON.stringify(blocks)) {
      committed.current = merged;
      pendingExternal.current = null;
    } else if (updateEditor && editor && !editor.isDestroyed && !editor.view.composing) {
      // the editor must show the merged slice: leaving it stale would
      // make the next save read the external blocks as locally deleted
      committed.current = merged;
      pendingExternal.current = null;
      syncExternalContent(editor, merged);
    } else if (externalSide) {
      // while composing the old base is kept, so the next save re-merges
      // instead of treating the external blocks as a local deletion —
      // against the pre-merge external slice (wave14), since the stored
      // slice now already contains the local blocks
      pendingExternal.current = {
        persisted: JSON.stringify(mergedBlocks),
        external: externalSide,
      };
    }
    // a heading renamed here is still the part shown, the link follows its new name
    if (!isBlockAnchor(anchorRef.current)) {
      const heading = mergedBlocks[0];
      const name = heading?.type === 'heading' ? inlineText(heading).trim() : '';
      if (name && name !== anchorRef.current) setAnchor(name);
    }
  };

  // changes made to the block elsewhere show here. Wave13: focus alone
  // no longer gates this — an external change landing while the block
  // was focused-but-idle used to be ignored, then overwritten by the
  // next stale save. Pending typing merges (below); only an active IME
  // composition defers, and save() merges that case instead.
  useEffect(() => {
    if (!editor) return;
    return getSession().subscribe(() => {
      if (writing.current || editor.isDestroyed || editor.view.composing) return;
      const slice = anchorSlice(getState().docs[sourceId] ?? { type: 'doc' }, anchorRef.current);
      if (!slice) return;
      if (JSON.stringify(slice.content ?? []) === JSON.stringify(editor.getJSON().content ?? []))
        return;
      if (
        timer.current &&
        pendingExternal.current &&
        JSON.stringify(slice.content ?? []) === pendingExternal.current.persisted
      )
        // our own composing-merged slice: the pending save re-merges
        // against the pre-merge external side, syncing here would
        // resurrect the stale local version (wave14)
        return;
      pendingExternal.current = null;
      if (timer.current) {
        // typing is still inside its save window: merge, and let the
        // pending timer persist the merged slice
        const base = committed.current;
        committed.current = slice;
        syncExternalContent(editor, mergeExternalDoc(base, editor.getJSON() as DocNode, slice));
      } else {
        committed.current = slice;
        syncExternalContent(editor, slice);
      }
    });
  }, [editor, sourceId]);

  // wave12: unmounting inside the save window used to drop the typing;
  // flush it into the source page instead
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        if (editor && !editor.isDestroyed)
          save((editor.getJSON().content ?? []) as DocNode[], false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor],
  );

  return (
    <div className="synced-block" title={t('editor.synced.hint')}>
      <span className="synced-block-mark" aria-hidden="true">
        <RefreshCw size={11} /> {t('editor.synced.label')}
      </span>
      <EditorContent editor={editor} />
    </div>
  );
}
