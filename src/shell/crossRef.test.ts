// Bidirectional cross-reference index (Raymond 2026-12-22, kimi26):
// file <-> body link / chronology source / revision annotation, derived
// in memory only. Attack first: a locked, unreadable or (in the default
// egress scope) L3 page must not appear in the results in either
// direction — not as source, not as target, not as an echoed title.
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { buildCrossRefIndex, referencedBy, referencesFrom } from './crossRef';
import type { DocRevisionState } from './revisionStore';
import { serializeRevision } from './trackchanges';

const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const text = (t: string): DocNode => ({ type: 'text', text: t });
const link = (id: string, label: string): DocNode => ({
  type: 'pageLink',
  attrs: { id, label },
});
const doc = (...blocks: DocNode[]): DocNode => ({ type: 'doc', content: blocks });
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode>): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs,
});
const synth = { synthetic: true };

/** synthetic vault (every page flagged -> L2): exhibit + chronology row
 *  citing it by [[source]], a note linking it in ¶2, a revision on it */
function demoState(): { state: WorkspaceState; revisions: Record<string, DocRevisionState> } {
  const chronDb = newPageMeta({
    id: 'chron', parentId: null, title: 'Chronology', kind: 'database', extra: synth,
    database: {
      properties: [{ id: 'source', name: 'Source', type: 'text', options: [] }],
      views: [],
    },
  });
  const pages = [
    chronDb,
    newPageMeta({
      id: 'row1', parentId: 'chron', title: '2025-02-14 Payment instructions received',
      extra: synth, properties: { source: '[[C-03 Email]]', date: '2025-02-14' },
    }),
    newPageMeta({ id: 'c03', parentId: null, title: 'C-03 Email', extra: synth }),
    newPageMeta({ id: 'note', parentId: null, title: 'Case Notes', extra: synth }),
  ];
  const docs = {
    c03: doc(para(text('Please remit to the new account.')), para(text('Effective immediately.'))),
    note: doc(
      para(text('Background.')),
      para(text('The instruction is in '), link('c03', 'C-03 Email'), text(' and see [[C-03 Email]] in prose.')),
    ),
    row1: doc(para(text('Received by email.'))),
  };
  const revisions: Record<string, DocRevisionState> = {
    c03: {
      marked:
        'Please remit to the new account.\n\n' +
        serializeRevision('zebradeleted wording', 'Effective immediately', {
          id: 'r1',
          note: 'check against [[Case Notes]]',
        }),
      pending: null,
      tracking: true,
    },
  };
  return { state: stateOf(pages, docs), revisions };
}

describe('crossRef: both directions over body links, chronology sources, revisions', () => {
  it('file -> who references it: chronology row, body link with ¶, own revision', () => {
    const { state, revisions } = demoState();
    const index = buildCrossRefIndex(state, { revisions });
    const refs = referencedBy(index, 'c03');
    expect(refs.map((e) => `${e.kind}:${e.sourceId}`).sort()).toEqual([
      'body-link:note',
      'property:row1',
      'revision:c03',
    ]);
    const body = refs.find((e) => e.kind === 'body-link')!;
    expect(body.locator).toEqual({ kind: 'paragraph', paragraph: 2 });
    expect(body.context).toContain('The instruction is in');
    const prop = refs.find((e) => e.kind === 'property')!;
    expect(prop.locator).toEqual({ kind: 'field', field: 'source' });
    expect(prop.sourceTitle).toContain('Payment instructions');
  });

  it('reference -> source file ¶: outgoing edges carry the locator back', () => {
    const { state, revisions } = demoState();
    const index = buildCrossRefIndex(state, { revisions });
    const out = referencesFrom(index, 'note');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      targetId: 'c03',
      targetTitle: 'C-03 Email',
      locator: { kind: 'paragraph', paragraph: 2 },
    });
    // revision note [[Case Notes]] is an outgoing reference from c03,
    // anchored at the revision's paragraph in c03; deleted wording of
    // the revision never rides along as context
    const fromC03 = referencesFrom(index, 'c03');
    const noteEdge = fromC03.find((e) => e.targetId === 'note')!;
    expect(noteEdge.kind).toBe('revision');
    expect(noteEdge.locator.paragraph).toBe(2);
    expect(JSON.stringify(index.edges)).not.toContain('zebradeleted');
  });

  it('unresolvable [[title]] is reported missing, never invented', () => {
    const { state } = demoState();
    state.pages.row1!.properties.source = '[[No Such Exhibit]]';
    const index = buildCrossRefIndex(state);
    expect(referencedBy(index, 'c03').some((e) => e.sourceId === 'row1')).toBe(false);
    expect(index.unresolved).toEqual([
      { sourceId: 'row1', field: 'source', title: 'No Such Exhibit', reason: 'missing' },
    ]);
  });

  it('duplicate titles are ambiguous: no guess, in either scope', () => {
    const { state } = demoState();
    Object.assign(state.pages, { c03b: newPageMeta({ id: 'c03b', parentId: null, title: 'C-03 Email', extra: synth }) });
    for (const scope of ['egress', 'local'] as const) {
      const index = buildCrossRefIndex(state, { scope });
      expect(index.edges.some((e) => e.kind === 'property')).toBe(false);
      expect(index.unresolved.some((u) => u.reason === 'ambiguous')).toBe(scope === 'local');
    }
  });
});

describe('crossRef attack: locked / unreadable / L3 never surface', () => {
  /** real vault: unmarked = L3. A synthetic-flagged L2 note and a
   *  chronology row cite an L3 exhibit, a locked page and each other;
   *  the locked/unreadable pages also link out. */
  function attackState() {
    const pages = [
      newPageMeta({ id: 'secret', parentId: null, title: 'Settlement Ceiling Memo' }),
      newPageMeta({ id: 'locked', parentId: null, title: 'Privileged Advice', encrypted: true }),
      newPageMeta({ id: 'corrupt', parentId: null, title: 'Corrupt Retained' }),
      newPageMeta({
        id: 'open', parentId: null, title: 'Open Note',
        extra: { classification: 'L1' },
        properties: { source: '[[Settlement Ceiling Memo]] [[Privileged Advice]] [[Corrupt Retained]]' },
      }),
    ];
    const docs = {
      secret: doc(para(text('ceiling 4.2m, see '), link('open', 'Open Note'))),
      // locked = encrypted with no doc in memory; corrupt = unreadable
      // with a retained doc that must never be read
      corrupt: doc(para(text('retained, see '), link('open', 'Open Note'))),
      open: doc(
        para(text('see '), link('secret', 'Settlement Ceiling Memo')),
        para(text('and '), link('locked', 'Privileged Advice')),
      ),
    };
    return { state: stateOf(pages, docs), unreadable: new Set(['corrupt']) };
  }

  it('default (egress) scope: L3/locked/unreadable absent both directions, titles not echoed', () => {
    const { state, unreadable } = attackState();
    const index = buildCrossRefIndex(state, { unreadable });
    expect(index.edges).toEqual([]);
    expect(index.unresolved).toEqual([]);
    const blob = JSON.stringify(index);
    for (const title of ['Settlement Ceiling Memo', 'Privileged Advice', 'Corrupt Retained'])
      expect(blob).not.toContain(title);
    expect(blob).not.toContain('4.2m');
  });

  it('local scope: owner sees L3 links, locked/unreadable still absent both directions', () => {
    const { state, unreadable } = attackState();
    const index = buildCrossRefIndex(state, { unreadable, scope: 'local' });
    // L3 <-> L1 body + property edges are the owner's own vault view
    expect(referencedBy(index, 'secret').map((e) => e.kind).sort()).toEqual(['body-link', 'property']);
    expect(referencesFrom(index, 'secret').map((e) => e.targetId)).toEqual(['open']);
    const blob = JSON.stringify(index);
    expect(blob).not.toContain('Privileged Advice');
    expect(blob).not.toContain('Corrupt Retained');
    expect(index.edges.some((e) => e.sourceId === 'locked' || e.targetId === 'locked')).toBe(false);
    expect(index.edges.some((e) => e.sourceId === 'corrupt' || e.targetId === 'corrupt')).toBe(false);
  });

  it('unlocked encrypted page: local target only (backlinksTo parity), never source, never egress', () => {
    const pages = [
      newPageMeta({ id: 'enc', parentId: null, title: 'Settlement Terms', encrypted: true }),
      newPageMeta({ id: 'open', parentId: null, title: 'Open Note', extra: { classification: 'L1' } }),
    ];
    const docs = {
      enc: doc(para(text('ceiling 4.2m, see '), link('open', 'Open Note'))),
      open: doc(para(text('see '), link('enc', 'Settlement Terms'))),
    };
    const state = stateOf(pages, docs);
    const local = buildCrossRefIndex(state, { scope: 'local' });
    expect(referencedBy(local, 'enc').map((e) => e.sourceId)).toEqual(['open']);
    expect(referencesFrom(local, 'enc')).toEqual([]);
    expect(JSON.stringify(local)).not.toContain('4.2m');
    const egress = buildCrossRefIndex(state);
    expect(egress.edges).toEqual([]);
    expect(JSON.stringify(egress)).not.toContain('Settlement Terms');
  });

  it('trashed-ancestor source contributes nothing; archived hidden in egress, linkable locally', () => {
    const { state, revisions } = demoState();
    Object.assign(state.pages, {
      folder: newPageMeta({ id: 'folder', parentId: null, title: 'Old Folder', extra: synth, trashedAt: 1 }),
    });
    state.pages.note!.parentId = 'folder';
    state.pages.row1!.archivedAt = 1;
    const egress = buildCrossRefIndex(state, { revisions });
    expect(egress.edges.some((e) => e.sourceId === 'note')).toBe(false);
    expect(egress.edges.some((e) => e.sourceId === 'row1')).toBe(false);
    const local = buildCrossRefIndex(state, { revisions, scope: 'local' });
    expect(local.edges.some((e) => e.sourceId === 'note')).toBe(false);
    expect(local.edges.some((e) => e.sourceId === 'row1')).toBe(true);
  });

  it('egress context scrubs a concealed title mentioned in an eligible sentence', () => {
    const pages = [
      newPageMeta({ id: 'secret', parentId: null, title: 'Settlement Ceiling Memo' }),
      newPageMeta({ id: 'a', parentId: null, title: 'Alpha', extra: { classification: 'L1' } }),
      newPageMeta({ id: 'b', parentId: null, title: 'Beta', extra: { classification: 'L1' } }),
    ];
    const docs = {
      b: doc(para(text('unlike Settlement Ceiling Memo, see '), link('a', 'Alpha'))),
    };
    const index = buildCrossRefIndex(stateOf(pages, docs));
    expect(index.edges).toHaveLength(1);
    expect(JSON.stringify(index)).not.toContain('Settlement Ceiling Memo');
    expect(index.edges[0]!.context).toContain('see Alpha');
  });

  it('explicit L2 in a real (non-synthetic) vault is withheld in egress, like summaryForLog', () => {
    const pages = [
      newPageMeta({ id: 'a', parentId: null, title: 'Alpha', extra: { classification: 'L2' } }),
      newPageMeta({ id: 'b', parentId: null, title: 'Beta', extra: { classification: 'L1' } }),
    ];
    const docs = { b: doc(para(text('see '), link('a', 'Alpha'))) };
    const index = buildCrossRefIndex(stateOf(pages, docs));
    expect(index.edges).toEqual([]);
    expect(JSON.stringify(index)).not.toContain('Alpha');
  });
});
