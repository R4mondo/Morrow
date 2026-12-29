// @vitest-environment happy-dom
// Wave 13 (kimi26): residuals from wave12 — the merge cap for very large
// docs silently left external deletions unapplied (deleted wording came
// back / stayed), and an external sync whose content was identical to
// the editor's still cleared the undo stack. Re-attack: SyncedBlock
// gated external sync on !isFocused, so an external change landing
// while the block was focused (even idle) was ignored and the next
// stale save overwrote it in the source page. Each test red first.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../core/model';
import { createExtensions } from '../app/editor/extensions';
import { mergeExternalDoc, syncExternalContent } from '../app/editor/externalSync';

vi.mock('../app/editor/bases', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  onPagesChange: () => () => {},
}));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const textsOf = (d: DocNode): string[] =>
  (d.content ?? []).map((block) => block.content?.[0]?.text ?? '');

/* ------------------------------------------- large-doc merge deletions */

describe('wave13 large-doc merge applies deletions past the old LCS cap', () => {
  // 2500 blocks: 2500 * 2500 > the old 4M quadratic cap, so the merge
  // used to keep every local block and only append external additions
  const N = 2500;
  const baseTexts = Array.from({ length: N }, (_, i) => `Block ${i}.`);

  it('external deletion applies while local typing edits another block', () => {
    const local = [...baseTexts];
    local[10] = 'Block 10, typed just now.';
    const external = baseTexts.filter((_, i) => i !== 2000);
    const merged = textsOf(mergeExternalDoc(doc(...baseTexts), doc(...local), doc(...external)));
    expect(merged).toHaveLength(N - 1);
    expect(merged).not.toContain('Block 2000.');
    expect(merged).toContain('Block 10, typed just now.');
    expect(merged[1999]).toBe('Block 1999.');
    expect(merged[2000]).toBe('Block 2001.');
  });

  it('local deletion applies while external edits another block', () => {
    const local = baseTexts.filter((_, i) => i !== 5);
    const external = [...baseTexts];
    external[2400] = 'Block 2400, revised elsewhere.';
    const merged = textsOf(mergeExternalDoc(doc(...baseTexts), doc(...local), doc(...external)));
    expect(merged).toHaveLength(N - 1);
    expect(merged).not.toContain('Block 5.');
    expect(merged).toContain('Block 2400, revised elsewhere.');
  });

  it('both sides delete different blocks in a large doc: both deletions apply', () => {
    const local = baseTexts.filter((_, i) => i !== 100);
    const external = baseTexts.filter((_, i) => i !== 2300);
    const merged = textsOf(mergeExternalDoc(doc(...baseTexts), doc(...local), doc(...external)));
    expect(merged).toHaveLength(N - 2);
    expect(merged).not.toContain('Block 100.');
    expect(merged).not.toContain('Block 2300.');
  });

  it('guard: duplicate-heavy huge doc still loses neither side (fallback, no silent eat)', () => {
    // every block identical: match count is quadratic in duplicates, so
    // the capped fallback may leave a deletion unapplied — but it must
    // never drop the local edit or the external addition
    const dup = Array.from({ length: N }, () => 'Same.');
    const local = [...dup];
    local[0] = 'Same, typed.';
    const external = [...dup.slice(1), 'External addition.'];
    const merged = textsOf(mergeExternalDoc(doc(...dup), doc(...local), doc(...external)));
    expect(merged).toContain('Same, typed.');
    expect(merged).toContain('External addition.');
    expect(merged.length).toBeGreaterThanOrEqual(N);
  });
});

/* ------------------------------------- identical sync keeps undo stack */

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function makeEditor(text: string): Editor {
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
    content: doc(text) as never,
  });
  return editor;
}

describe('wave13 identical external sync does not clear undo', () => {
  it('syncing the exact current content is a no-op: typing still undoes', () => {
    const ed = makeEditor('Vostrel paid late.');
    ed.commands.focus('end');
    ed.commands.insertContent(' Typing.');
    expect(ed.can().undo()).toBe(true);
    // an outside write that lands the identical doc (no-op assistant
    // edit, another view re-saving) must not wipe the undo stack
    syncExternalContent(ed, ed.getJSON());
    expect(ed.getText()).toBe('Vostrel paid late. Typing.');
    expect(ed.can().undo()).toBe(true);
    ed.commands.undo();
    expect(ed.getText()).toBe('Vostrel paid late.');
  });

  it('guard: a genuinely different external doc still becomes the new baseline', () => {
    const ed = makeEditor('Vostrel paid late.');
    ed.commands.focus('end');
    ed.commands.insertContent(' Typing.');
    syncExternalContent(ed, doc('Vostrel allegedly paid late.'));
    expect(ed.getText()).toBe('Vostrel allegedly paid late.');
    ed.commands.undo();
    expect(ed.getText()).toBe('Vostrel allegedly paid late.');
    expect(ed.can().undo()).toBe(false);
  });
});

/* --------------------------- SyncedBlock focused external change window */

describe('wave13 SyncedBlock external change while focused is not overwritten by stale save', () => {
  it('merge sequence: focused-idle external edit + later typing both survive the save', () => {
    // base slice as committed here; external edit lands while focused
    // (previously gated out); user then types in the stale editor and
    // the save must merge against the current slice, not replace it
    const base = doc('Heading', 'Exhibit list.');
    const local = doc('Heading', 'Exhibit list, typed.');
    const currentSlice = doc('Heading', 'Exhibit list.', 'External annex note.');
    const merged = mergeExternalDoc(base, local, currentSlice);
    expect(textsOf(merged)).toContain('Exhibit list, typed.');
    expect(textsOf(merged)).toContain('External annex note.');
  });

  it('second save after a merged save does not read external blocks as locally deleted', () => {
    const merged = doc('Heading', 'Exhibit list, typed.', 'External annex note.');
    const localAgain = doc('Heading', 'Exhibit list, typed more.', 'External annex note.');
    const again = mergeExternalDoc(merged, localAgain, merged);
    expect(textsOf(again)).toEqual([
      'Heading',
      'Exhibit list, typed more.',
      'External annex note.',
    ]);
  });

  it('SyncedBlock no longer gates sync on focus and merges at save time', () => {
    const source = read('src/app/editor/SyncedBlock.tsx');
    expect(source).not.toContain('editor.isFocused');
    // save() re-reads the current slice and three-way merges, so a
    // change that arrived while composing/focused cannot be clobbered
    expect(source).toMatch(/anchorSlice\(source/);
    expect(source).toContain('mergeExternalDoc(committed.current');
  });
});

/* ------------------------------------------------------- re-attack wave */

describe('wave13 re-attack: key order, large-doc move/same-block/embedded duplicates', () => {
  it('identical sync with different key order still preserves undo', () => {
    const ed = makeEditor('Vostrel paid late.');
    ed.commands.focus('end');
    ed.commands.insertContent(' Typing.');
    const current = ed.getJSON() as { type: string; content: unknown[] };
    // same doc, keys written in the opposite order by another writer
    const reordered = { content: current.content, type: current.type };
    syncExternalContent(ed, reordered);
    expect(ed.can().undo()).toBe(true);
    ed.commands.undo();
    expect(ed.getText()).toBe('Vostrel paid late.');
  });

  const N = 2500;
  const baseTexts = Array.from({ length: N }, (_, i) => `Block ${i}.`);

  it('large doc: both sides edit the same block, both versions kept', () => {
    const local = [...baseTexts];
    local[1234] = 'Block 1234, typed.';
    const external = [...baseTexts];
    external[1234] = 'Block 1234, external.';
    const merged = textsOf(mergeExternalDoc(doc(...baseTexts), doc(...local), doc(...external)));
    expect(merged).toContain('Block 1234, typed.');
    expect(merged).toContain('Block 1234, external.');
    expect(merged).toHaveLength(N + 1);
  });

  it('large doc: external moves a block while local edits elsewhere, block appears once', () => {
    const local = [...baseTexts];
    local[10] = 'Block 10, typed.';
    const external = [...baseTexts];
    const [moved] = external.splice(2000, 1);
    external.splice(100, 0, moved!);
    const merged = textsOf(mergeExternalDoc(doc(...baseTexts), doc(...local), doc(...external)));
    expect(merged.filter((t) => t === 'Block 2000.')).toHaveLength(1);
    expect(merged).toContain('Block 10, typed.');
    expect(merged).toHaveLength(N);
  });

  it('large doc with an embedded duplicate pair: neither duplicate edit is lost', () => {
    const base = [...baseTexts.slice(0, 1250), 'Same.', 'Same.', ...baseTexts.slice(1250)];
    const local = [...base];
    local[1251] = 'Same, typed.';
    const external = [...base];
    external[1250] = 'Same, external.';
    const merged = textsOf(mergeExternalDoc(doc(...base), doc(...local), doc(...external)));
    expect(merged).toContain('Same, typed.');
    expect(merged).toContain('Same, external.');
  });
});
