// Wave 14 (kimi26): fresh angle on the wave13 SyncedBlock composing
// path. While an IME composition is active, save() persists the merged
// slice but cannot write it back into the editor, so the old base is
// kept and the next save re-merges — against a slice that now already
// contains the local blocks. The re-merge read those blocks as fresh
// external changes and duplicated them on every composing save. Same
// duplication when both sides independently make the identical change
// (same insertion, or same rewrite plus different insertions): the
// identical block landed twice. Each test red first.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emptyWorkspace, newPageMeta } from '../core/model';
import type { DocNode } from '../core/model';
import { planArchiveImport } from '../core/importer';
import { workspaceMarkdownFiles } from '../core/portability';
import { mergeExternalDoc } from '../app/editor/externalSync';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const textsOf = (d: DocNode): string[] =>
  (d.content ?? []).map((block) => block.content?.[0]?.text ?? '');

describe('wave14 identical change on both sides lands once', () => {
  it('both sides insert the identical block plus their own: identical once', () => {
    const merged = mergeExternalDoc(
      doc('Clause 1.'),
      doc('Clause 1.', 'Shared annex.', 'Typed note.'),
      doc('Clause 1.', 'Shared annex.', 'External note.'),
    );
    expect(textsOf(merged).filter((t) => t === 'Shared annex.')).toHaveLength(1);
    expect(textsOf(merged)).toContain('Typed note.');
    expect(textsOf(merged)).toContain('External note.');
  });

  it('both sides rewrite a block identically and insert differently: rewrite once', () => {
    const merged = mergeExternalDoc(
      doc('Payment due.'),
      doc('Payment due in 30 days.', 'Typed note.'),
      doc('Payment due in 30 days.', 'External note.'),
    );
    expect(textsOf(merged).filter((t) => t === 'Payment due in 30 days.')).toHaveLength(1);
    expect(textsOf(merged)).toContain('Typed note.');
    expect(textsOf(merged)).toContain('External note.');
  });

  it('re-merge against the already-merged slice does not duplicate local blocks', () => {
    // composing save 1 persists merged; editor still shows only local,
    // base is still the pre-merge base, slice now equals merged
    const base = doc('Heading', 'Exhibit list.');
    const local = doc('Heading', 'Exhibit list, typed.');
    const external = doc('Heading', 'Exhibit list, external.');
    const merged = mergeExternalDoc(base, local, external);
    expect(textsOf(merged)).toEqual([
      'Heading',
      'Exhibit list, typed.',
      'Exhibit list, external.',
    ]);
    const again = mergeExternalDoc(base, local, merged);
    expect(textsOf(again)).toEqual(textsOf(merged));
  });

  it('guard: different rewrites of the same block still keep both versions', () => {
    const merged = mergeExternalDoc(
      doc('Payment due.'),
      doc('Payment due in 30 days.', 'Typed note.'),
      doc('Payment due in 60 days.', 'External note.'),
    );
    expect(textsOf(merged)).toContain('Payment due in 30 days.');
    expect(textsOf(merged)).toContain('Payment due in 60 days.');
  });

  it('guard: external inserts the same block twice, local once: twice total', () => {
    const merged = mergeExternalDoc(
      doc('Clause 1.'),
      doc('Clause 1.', 'Annex.'),
      doc('Clause 1.', 'Annex.', 'Annex.'),
    );
    expect(textsOf(merged).filter((t) => t === 'Annex.')).toHaveLength(2);
  });

  it('guard: local inserts the same block twice, external once: twice total', () => {
    const merged = mergeExternalDoc(
      doc('Clause 1.'),
      doc('Clause 1.', 'Annex.', 'Annex.'),
      doc('Clause 1.', 'Annex.'),
    );
    expect(textsOf(merged).filter((t) => t === 'Annex.')).toHaveLength(2);
  });
});

describe('wave14 re-attack: position pairing and composing chain', () => {
  it('position-paired chunk: identical rewrite of one block lands once', () => {
    const merged = mergeExternalDoc(
      doc('Clause 1.', 'Clause 2.'),
      doc('Clause 1, agreed.', 'Clause 2, typed.'),
      doc('Clause 1, agreed.', 'Clause 2, external.'),
    );
    expect(textsOf(merged).filter((t) => t === 'Clause 1, agreed.')).toHaveLength(1);
    expect(textsOf(merged)).toContain('Clause 2, typed.');
    expect(textsOf(merged)).toContain('Clause 2, external.');
  });

  it('composing chain: further typing re-merged against pre-merge external, no stale local', () => {
    const base = doc('Heading', 'Exhibit list.');
    const external = doc('Heading', 'Exhibit list, external.');
    // save 1 during composition persists this; editor keeps typing
    const persisted = mergeExternalDoc(base, doc('Heading', 'Exhibit list, typed.'), external);
    expect(textsOf(persisted)).toHaveLength(3);
    const again = mergeExternalDoc(
      base,
      doc('Heading', 'Exhibit list, typed more.'),
      external,
    );
    expect(textsOf(again)).toEqual([
      'Heading',
      'Exhibit list, typed more.',
      'Exhibit list, external.',
    ]);
  });
});

describe('wave14 SyncedBlock composing re-save merges against pre-merge external', () => {
  it('save() remembers the pre-merge slice when it cannot update the editor', () => {
    const source = read('src/app/editor/SyncedBlock.tsx');
    // when the current slice is exactly what the last composing save
    // persisted, the external side of the re-merge must be the slice
    // as it stood before that merge, not the merged result — otherwise
    // further typing during composition resurrects the stale local
    // version alongside the new one
    expect(source).toContain('pendingExternal');
  });
});

describe('wave14 archive import same stem, export depth (scout, kimi26)', () => {
  it('A.md and A.markdown both import, neither silently swallowed', () => {
    const encode = (s: string) => new TextEncoder().encode(s);
    let n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Bundle/Exhibit A.md', data: encode('# Exhibit A\n\nFirst version.') },
        { path: 'Bundle/Exhibit A.markdown', data: encode('# Exhibit A\n\nSecond version.') },
      ],
      null,
      () => `p${n++}`,
      5,
    );
    const bodies = plan.pages.map((page) => JSON.stringify(plan.docs[page.id]));
    expect(plan.pages).toHaveLength(2);
    expect(bodies.some((b) => b.includes('First version.'))).toBe(true);
    expect(bodies.some((b) => b.includes('Second version.'))).toBe(true);
    expect(plan.problems.length).toBeGreaterThan(0);
  });

  it('markdown export includes pages nested deeper than 32 levels', () => {
    const state = emptyWorkspace();
    const pages = state.pages as Record<string, ReturnType<typeof newPageMeta>>;
    const docs = state.docs as Record<string, DocNode>;
    let parentId: string | null = null;
    for (let depth = 0; depth < 40; depth++) {
      const id = `page-${depth}`;
      pages[id] = newPageMeta({
        id,
        parentId,
        title: `Level ${depth}`,
        order: 0,
        createdAt: depth,
      });
      docs[id] = doc(`Body ${depth}.`);
      parentId = id;
    }
    const { files } = workspaceMarkdownFiles(state);
    expect(files).toHaveLength(40);
    expect(files.some((f) => f.content.includes('Body 39.'))).toBe(true);
  });
});
