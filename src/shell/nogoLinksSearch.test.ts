// NO-GO 回收 S7 链接/图谱/搜索 (kimi26): links/graph had no
// encrypted/unreadable口径 (0712 P0-1/P1-1), deleted revision wording
// revived through canvas cards/attrs/properties/#tags (0432 D2), and
// UI search indexed unreadable retained docs (0432 D1 / 0912).
import { describe, expect, it } from 'vitest';
import { buildGraph, DEFAULT_GRAPH_OPTIONS } from '../core/graph';
import { backlinksTo, linkedBlockIds, unlinkedMentions } from '../core/links';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { wikiRenameUpdates } from '../core/renameLinks';
import { searchWorkspace } from '../core/search';
import { collectTags, inlineTags } from '../core/tags';
import { docAttrText } from './data';
import { docsFromWorkspace } from './retrieval';
import { finalDoc } from './trackchanges';

const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const text = (t: string): DocNode => ({ type: 'text', text: t });
const link = (id: string, label: string, anchor?: string): DocNode => ({
  type: 'pageLink',
  attrs: { id, label, ...(anchor ? { anchor } : {}) },
});
const doc = (...blocks: DocNode[]): DocNode => ({ type: 'doc', content: blocks });

function stateOf(pages: PageMeta[], docs: Record<string, DocNode>): WorkspaceState {
  return { pages: Object.fromEntries(pages.map((p) => [p.id, p])), docs };
}

// target + plain source + unlocked-encrypted source + unreadable source
function linkState(): { state: WorkspaceState; unreadable: Set<string> } {
  const pages = [
    newPageMeta({ id: 'target', parentId: null, title: 'Hearing Bundle' }),
    newPageMeta({ id: 'plain', parentId: null, title: 'Plain Notes' }),
    newPageMeta({ id: 'enc', parentId: null, title: 'Settlement Terms', encrypted: true }),
    newPageMeta({ id: 'corrupt', parentId: null, title: 'Corrupt Page' }),
    newPageMeta({ id: 'locked', parentId: null, title: 'Locked Vault', encrypted: true }),
  ];
  const docs = {
    plain: doc(para(text('see '), link('target', 'Hearing Bundle'), text(' for the plain chronology'))),
    enc: doc(
      para(text('Offer ceiling 4.2m, see '), link('target', 'Hearing Bundle'), text(' #privileged')),
      para(text('Hearing Bundle mentioned inside the encrypted page')),
    ),
    corrupt: doc(para(text('retained secret sentence, see '), link('target', 'Hearing Bundle', '^kept'))),
    plainMention: doc(),
  };
  return { state: stateOf(pages, docs), unreadable: new Set(['corrupt', 'locked']) };
}

describe('S7 backlinks/mentions exclude concealed sources and targets', () => {
  it('backlinksTo drops unlocked-encrypted and unreadable source contexts', () => {
    const { state, unreadable } = linkState();
    const backlinks = backlinksTo(state, 'target', unreadable);
    expect(backlinks.map((b) => b.source.id)).toEqual(['plain']);
    expect(JSON.stringify(backlinks)).not.toContain('4.2m');
    expect(JSON.stringify(backlinks)).not.toContain('retained secret');
  });

  it('a locked/unreadable target shows no backlinks or mentions before unlock', () => {
    const { state, unreadable } = linkState();
    const withLink = stateOf(Object.values(state.pages), {
      ...state.docs,
      plain: doc(para(text('Per Settlement Terms clause 9 caps liability, see '), link('locked', 'Locked Vault'))),
    });
    expect(backlinksTo(withLink, 'locked', unreadable)).toEqual([]);
    expect(unlinkedMentions(withLink, 'locked', 20, unreadable)).toEqual([]);
    expect(backlinksTo(withLink, 'corrupt', unreadable)).toEqual([]);
  });

  it('unlinkedMentions drops concealed sources; plain mentions still work', () => {
    const { state, unreadable } = linkState();
    const withMention = stateOf(Object.values(state.pages), {
      ...state.docs,
      plain: doc(para(text('Hearing Bundle is due Friday'))),
    });
    const mentions = unlinkedMentions(withMention, 'target', 20, unreadable);
    expect(mentions.map((m) => m.source.id)).toEqual(['plain']);
  });

  it('linkedBlockIds ignores concealed sources', () => {
    const { state, unreadable } = linkState();
    expect(linkedBlockIds(state, 'target', unreadable).size).toBe(0);
  });

  it('backlink context is the final view — deleted wording does not surface', () => {
    const pages = [
      newPageMeta({ id: 'target', parentId: null, title: 'Hearing Bundle' }),
      newPageMeta({ id: 'plain', parentId: null, title: 'Plain Notes' }),
    ];
    const state = stateOf(pages, {
      plain: doc(para(text('{--zebradeleted--}kept wording, see '), link('target', 'Hearing Bundle'))),
    });
    const backlinks = backlinksTo(state, 'target', new Set());
    expect(backlinks).toHaveLength(1);
    expect(backlinks[0]!.contexts[0]).toContain('kept wording');
    expect(backlinks[0]!.contexts[0]).not.toContain('zebradeleted');
  });
});

describe('S7 graph excludes concealed source edges and tags', () => {
  it('no edges or tag nodes from encrypted/unreadable sources; plain edges stay', () => {
    const { state, unreadable } = linkState();
    const graph = buildGraph(state, { ...DEFAULT_GRAPH_OPTIONS, tags: true, hierarchy: true }, unreadable);
    const edges = graph.links.map((l) => `${l.source}->${l.target}`);
    expect(edges).toContain('plain->target');
    expect(edges).not.toContain('enc->target');
    expect(edges).not.toContain('corrupt->target');
    expect(graph.nodes.map((n) => n.id)).not.toContain('#privileged');
    expect(JSON.stringify(graph)).not.toContain('privileged');
  });
});

describe('S7 deleted wording does not revive through search side channels', () => {
  const canvasDoc = doc({
    type: 'canvas',
    attrs: {
      nodes: [{ id: 'c1', type: 'text', text: 'card {--canvasdeleted--} tail', label: '{--labeldeleted--}kept' }],
      edges: [],
    },
  });

  it('canvas card text/label are final-view in search and finalDoc', () => {
    const pages = [newPageMeta({ id: 'cv', parentId: null, title: 'Board', kind: 'canvas' })];
    const state = stateOf(pages, { cv: canvasDoc });
    expect(searchWorkspace(state, 'canvasdeleted')).toEqual([]);
    expect(searchWorkspace(state, 'labeldeleted')).toEqual([]);
    expect(searchWorkspace(state, 'tail')).toHaveLength(1);
    const cleaned = JSON.stringify(finalDoc(canvasDoc));
    expect(cleaned).not.toContain('canvasdeleted');
    expect(cleaned).not.toContain('labeldeleted');
    expect(cleaned).toContain('kept');
  });

  it('attr-only text (image alt) is final-view for retrieval', () => {
    const d = doc({ type: 'image', attrs: { src: 'x.png', alt: 'photo {--attrdeleted--} caption' } });
    expect(docAttrText(d)).not.toContain('attrdeleted');
    expect(docAttrText(d)).toContain('caption');
  });

  it('property fields are final-view and stamp keys never index, any case', () => {
    const pages = [
      newPageMeta({
        id: 'row',
        parentId: null,
        title: 'Row',
        properties: {
          note: 'prop {--propdeleted--} tail',
          Classification: 'L2capword',
          Synthetic: 'true',
          party: 'Aldermere',
        },
      }),
    ];
    const docs = docsFromWorkspace(stateOf(pages, { row: doc(para(text('body'))) }));
    const fields = JSON.stringify(docs[0]!.fields);
    expect(fields).not.toContain('propdeleted');
    expect(fields).toContain('tail');
    expect(fields).not.toContain('L2capword');
    expect(fields).not.toContain('Synthetic');
    expect(fields).toContain('Aldermere');
  });

  it('a deleted #tag does not aggregate or match #tag search', () => {
    const d = doc(para(text('{--gone #zebratag--} kept #livetag')));
    expect(inlineTags(d)).toEqual(['livetag']);
    const pages = [newPageMeta({ id: 'p', parentId: null, title: 'Page' })];
    const state = stateOf(pages, { p: d });
    expect(collectTags(state).map((t) => t.tag)).toEqual(['livetag']);
    expect(searchWorkspace(state, '#zebratag')).toEqual([]);
    expect(searchWorkspace(state, '#livetag')).toHaveLength(1);
  });
});

describe('S7 rename propagation reaches unlocked encrypted holders (0712 P1-2)', () => {
  it('target-string link inside an unlocked encrypted page follows the rename', () => {
    const pages = [
      newPageMeta({ id: 'target', parentId: null, title: 'Hearing Bundle' }),
      newPageMeta({ id: 'enc', parentId: null, title: 'Settlement', encrypted: true }),
      newPageMeta({ id: 'locked', parentId: null, title: 'Locked', encrypted: true }),
    ];
    const holderDoc = doc(para({ type: 'pageLink', attrs: { target: 'Hearing Bundle', label: 'Hearing Bundle' } }));
    const prior = stateOf(pages, { enc: holderDoc });
    const next = stateOf(
      pages.map((p) => (p.id === 'target' ? { ...p, title: 'Final Bundle' } : p)),
      { enc: holderDoc },
    );
    const updates = wikiRenameUpdates(prior, next, ['target']);
    expect(updates.docs.map((u) => u.id)).toEqual(['enc']);
    expect(JSON.stringify(updates.docs[0]!.doc)).toContain('Final Bundle');
  });
});
