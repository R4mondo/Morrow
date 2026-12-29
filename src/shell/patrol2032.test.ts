// @vitest-environment happy-dom
// patrol 2032 (kimi26): stepFind into a folded toggle threw
// RangeError (selection built on the pre-reveal doc); searching a
// read-only page dispatched a doc transaction opening the toggle,
// which the commit chain then persisted; a reminder whose ancestor
// was trashed still notified title + body and rescheduled forever.
import { describe, expect, it } from 'vitest';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const folded = {
  type: 'doc',
  content: [
    p('intro needle'),
    {
      type: 'details',
      attrs: { open: false },
      content: [
        { type: 'detailsSummary', content: [{ type: 'text', text: 'Title' }] },
        { type: 'detailsContent', content: [p('hidden needle')] },
      ],
    },
  ],
};

async function makeEditor(editable: boolean) {
  const { Editor } = await import('@tiptap/core');
  const { createExtensions } = await import('../app/editor/extensions');
  return new Editor({
    element: document.createElement('div'),
    editable,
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
    content: structuredClone(folded),
  });
}

const detailsOpen = (editor: { state: { doc: { toJSON: () => unknown } } }) =>
  (editor.state.doc.toJSON() as { content: { attrs?: { open?: boolean } }[] }).content[1]!.attrs?.open;

describe('patrol2032 find in folded toggles', () => {
  it('stepping from an outside match into a folded one opens it, no throw', async () => {
    const { getFindState, setFindQuery, stepFind } = await import('../app/editor/Blocks');
    const editor = await makeEditor(true);
    setFindQuery(editor.state, editor.view.dispatch, 'needle', false, false, true);
    expect(getFindState(editor.state).current).toBe(0);
    expect(detailsOpen(editor)).toBe(false);
    stepFind(editor.state, editor.view.dispatch, 1, true);
    expect(getFindState(editor.state).current).toBe(1);
    expect(detailsOpen(editor)).toBe(true);
    expect(editor.state.selection.from).toBe(getFindState(editor.state).matches[1]!.from);
    editor.destroy();
  });

  it('read-only search never mutates the doc (query, range, step)', async () => {
    const { getFindState, setFindQuery, setFindRange, stepFind } = await import('../app/editor/Blocks');
    const editor = await makeEditor(false);
    const before = JSON.stringify(editor.state.doc.toJSON());
    setFindQuery(editor.state, editor.view.dispatch, 'needle', false, false, false);
    expect(getFindState(editor.state).matches).toHaveLength(2);
    stepFind(editor.state, editor.view.dispatch, 1, false);
    expect(getFindState(editor.state).current).toBe(1);
    setFindRange(editor.state, editor.view.dispatch, { first: 2, last: 2 }, false);
    expect(JSON.stringify(editor.state.doc.toJSON())).toBe(before);
    expect(detailsOpen(editor)).toBe(false);
    editor.destroy();
  });

  it('read-only first match inside the toggle also leaves the doc alone', async () => {
    const { setFindQuery } = await import('../app/editor/Blocks');
    const editor = await makeEditor(false);
    const before = JSON.stringify(editor.state.doc.toJSON());
    setFindQuery(editor.state, editor.view.dispatch, 'hidden', false, false, false);
    expect(JSON.stringify(editor.state.doc.toJSON())).toBe(before);
    editor.destroy();
  });
});

describe('patrol2032 reminder under a trashed ancestor', () => {
  it('is skipped and its repeat is not rescheduled', async () => {
    const { newPageMeta } = await import('../core/model');
    const { dueReminderPlan } = await import('../app/reminders');
    const parent = newPageMeta({ id: 'parent', parentId: null, title: 'Folder', trashedAt: 1 });
    const child = newPageMeta({ id: 'child', parentId: 'parent', title: 'Secret Settlement' });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const pages = { parent, child, open };
    const now = Date.now();
    const due = [
      { id: 'r1', pageId: 'child', date: '2026-12-22', at: now - 1, repeat: 'every week' },
      { id: 'r2', pageId: 'open', date: '2026-12-22', at: now - 1, repeat: 'every week' },
      { id: 'r3', pageId: 'gone', date: '2026-12-22', at: now - 1, repeat: 'every week' },
    ];
    const plan = dueReminderPlan(pages, due, now);
    expect(plan.notify.map((item) => item.id)).toEqual(['r2']);
    expect(plan.again.map((item) => item.pageId)).toEqual(['open']);
  });
});
