// @vitest-environment happy-dom
// Wave 12 (kimi26): external doc sync overwrote the editor's uncommitted
// 250ms keystrokes wholesale (assistant edit / task ticked elsewhere
// landing inside the commit window silently ate typing); backup restore
// skipped an identical child even when its parent restored as a copy, so
// the restored tree came back missing that child. Each test red first.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { planRestore } from '../core/portability';
import * as externalSync from '../app/editor/externalSync';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const textsOf = (d: DocNode): string[] =>
  (d.content ?? []).map((block) => block.content?.[0]?.text ?? '');

type Merge = (base: DocNode, local: DocNode, external: DocNode) => DocNode;
const merge = (externalSync as { mergeExternalDoc?: Merge }).mergeExternalDoc;

describe('wave12 external sync must not eat uncommitted keystrokes', () => {
  it('mergeExternalDoc exists', () => {
    expect(merge, 'mergeExternalDoc must exist').toBeTypeOf('function');
  });

  it('local edit to one block and external edit to another both survive', () => {
    const merged = merge!(
      doc('Award paragraph.', 'Costs paragraph.'),
      doc('Award paragraph, typed just now.', 'Costs paragraph.'),
      doc('Award paragraph.', 'Costs paragraph, ticked elsewhere.'),
    );
    expect(textsOf(merged)).toEqual([
      'Award paragraph, typed just now.',
      'Costs paragraph, ticked elsewhere.',
    ]);
  });

  it('both sides editing the same block keeps both versions, neither silently dropped', () => {
    const merged = merge!(
      doc('Vostrel paid late.'),
      doc('Vostrel paid late, per exhibit C-3.'),
      doc('Vostrel allegedly paid late.'),
    );
    expect(textsOf(merged)).toContain('Vostrel paid late, per exhibit C-3.');
    expect(textsOf(merged)).toContain('Vostrel allegedly paid late.');
  });

  it('local appended block survives an external edit; external append survives local edit', () => {
    const merged = merge!(
      doc('Base.'),
      doc('Base.', 'Typed in the last 250ms.'),
      doc('Base, externally revised.', 'External note.'),
    );
    expect(textsOf(merged)).toContain('Typed in the last 250ms.');
    expect(textsOf(merged)).toContain('Base, externally revised.');
    expect(textsOf(merged)).toContain('External note.');
  });

  it('local deletion vs external edit of same block keeps the external edit', () => {
    const merged = merge!(doc('Keep.', 'Doomed.'), doc('Keep.'), doc('Keep.', 'Doomed, revised.'));
    expect(textsOf(merged)).toEqual(['Keep.', 'Doomed, revised.']);
  });

  it('external deletion of an untouched block applies; identical changes do not duplicate', () => {
    const merged = merge!(
      doc('One.', 'Two.'),
      doc('One, typed.', 'Two.'),
      doc('One, typed.'),
    );
    expect(textsOf(merged)).toEqual(['One, typed.']);
  });

  it('PageEditor merges instead of replacing while a commit is pending', () => {
    const source = read('src/app/editor/PageEditor.tsx');
    expect(source).toContain('mergeExternalDoc');
  });
});

/* ------------------------------------------------- restore tree completeness */

function page(id: string, title: string, parentId: string | null = null): PageMeta {
  return {
    id,
    parentId,
    title,
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 0,
    updatedAt: 0,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags: [],
    properties: {},
    extra: {},
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

describe('wave12 restore keeps the restored tree whole', () => {
  it('identical child of a copied parent is copied under the copy, not left only under the original', () => {
    const existing: WorkspaceState = {
      pages: { p: page('p', 'Case'), c: page('c', 'Exhibit', 'p') },
      docs: { p: doc('Current parent.'), c: doc('Same exhibit.') },
    };
    const backup = {
      pages: [page('p', 'Case'), page('c', 'Exhibit', 'p')],
      docs: { p: doc('Backup parent, differs.'), c: doc('Same exhibit.') },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(existing, backup, () => `copy${n++}`);
    expect(plan.skipped).toBe(0);
    expect(plan.pages).toHaveLength(2);
    const parentCopy = plan.pages.find((p) => p.title.startsWith('Case'))!;
    const childCopy = plan.pages.find((p) => p.title.startsWith('Exhibit'))!;
    expect(childCopy.parentId).toBe(parentCopy.id);
    expect(JSON.stringify(plan.docs[childCopy.id])).toContain('Same exhibit.');
  });

  it('identical grandchild follows through an identical child of a copied parent', () => {
    const existing: WorkspaceState = {
      pages: {
        p: page('p', 'Case'),
        c: page('c', 'Exhibit', 'p'),
        g: page('g', 'Annex', 'c'),
      },
      docs: { p: doc('Current.'), c: doc('Same.'), g: doc('Same annex.') },
    };
    const backup = {
      pages: [page('p', 'Case'), page('c', 'Exhibit', 'p'), page('g', 'Annex', 'c')],
      docs: { p: doc('Backup differs.'), c: doc('Same.'), g: doc('Same annex.') },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(existing, backup, () => `copy${n++}`);
    expect(plan.skipped).toBe(0);
    expect(plan.pages).toHaveLength(3);
    const byTitle = (t: string) => plan.pages.find((p) => p.title.startsWith(t))!;
    expect(byTitle('Exhibit').parentId).toBe(byTitle('Case').id);
    expect(byTitle('Annex').parentId).toBe(byTitle('Exhibit').id);
  });

  it('guard: fully identical tree still skips everything', () => {
    const existing: WorkspaceState = {
      pages: { p: page('p', 'Case'), c: page('c', 'Exhibit', 'p') },
      docs: { p: doc('Same.'), c: doc('Same exhibit.') },
    };
    const backup = {
      pages: [page('p', 'Case'), page('c', 'Exhibit', 'p')],
      docs: { p: doc('Same.'), c: doc('Same exhibit.') },
      files: [],
      problems: [],
    };
    const plan = planRestore(existing, backup, () => 'copyX');
    expect(plan.skipped).toBe(2);
    expect(plan.pages).toHaveLength(0);
  });

  it('cyclic parent chain in backup terminates and still copies under the remapped ancestor', () => {
    const existing: WorkspaceState = {
      pages: { a: page('a', 'A', 'b'), b: page('b', 'B', 'a') },
      docs: { a: doc('Current A.'), b: doc('Same B.') },
    };
    const backup = {
      pages: [page('a', 'A', 'b'), page('b', 'B', 'a')],
      docs: { a: doc('Backup A differs.'), b: doc('Same B.') },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(existing, backup, () => `copy${n++}`);
    expect(plan.pages).toHaveLength(2);
  });
});

describe('wave12 re-attack: merge edges and SyncedBlock window', () => {
  it('duplicate identical blocks: local edits the second, external edits the first', () => {
    const merged = merge!(
      doc('Same.', 'Same.'),
      doc('Same.', 'Same, typed.'),
      doc('Same, external.', 'Same.'),
    );
    expect(textsOf(merged)).toEqual(['Same, external.', 'Same, typed.']);
  });

  it('local inserts in the middle while external edits the last block', () => {
    const merged = merge!(
      doc('One.', 'Three.'),
      doc('One.', 'Inserted typing.', 'Three.'),
      doc('One.', 'Three, external.'),
    );
    expect(textsOf(merged)).toEqual(['One.', 'Inserted typing.', 'Three, external.']);
  });

  it('local deletes everything while external edits: the edit is not silently eaten', () => {
    const merged = merge!(doc('One.', 'Two.'), doc(), doc('One, external.', 'Two.'));
    expect(textsOf(merged)).toContain('One, external.');
  });

  it('external deletes everything while local edits: typing survives', () => {
    const merged = merge!(doc('One.', 'Two.'), doc('One, typed.', 'Two.'), doc());
    expect(textsOf(merged)).toContain('One, typed.');
  });

  it('SyncedBlock merges a pending save against an external slice and flushes on unmount', () => {
    const source = read('src/app/editor/SyncedBlock.tsx');
    expect(source).toContain('mergeExternalDoc');
    // unmount must save pending typing, not just clear the timer
    expect(source).toMatch(/save\(.*getJSON/);
  });

  it('restored child copy links point at the parent copy, not the original', () => {
    const linkDoc: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'pageLink', attrs: { id: 'p', label: 'Case' } }],
        },
      ],
    };
    const existing: WorkspaceState = {
      pages: { p: page('p', 'Case'), c: page('c', 'Exhibit', 'p') },
      docs: { p: doc('Current.'), c: linkDoc },
    };
    const backup = {
      pages: [page('p', 'Case'), page('c', 'Exhibit', 'p')],
      docs: { p: doc('Backup differs.'), c: linkDoc },
      files: [],
      problems: [],
    };
    let n = 0;
    const plan = planRestore(existing, backup, () => `copy${n++}`);
    const parentCopy = plan.pages.find((p) => p.title.startsWith('Case'))!;
    const childCopy = plan.pages.find((p) => p.title.startsWith('Exhibit'))!;
    expect(JSON.stringify(plan.docs[childCopy.id])).toContain(parentCopy.id);
    expect(JSON.stringify(plan.docs[childCopy.id])).not.toContain('"id":"p"');
  });
});
