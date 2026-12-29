// S9 Canvas carrier / PageCard (patrol 0132 + 0512 B1, kimi26):
// canvas card wording was invisible to the carrier scan (docAttrText
// never descended into card arrays), so quoting a text card verbatim
// classified L1; vaultIsSynthetic excluded canvases outright, so a
// real text card inside a synthetic vault never broke the declaration;
// and the in-app PageCard showed a locked/trashed page's title and
// snippet (only the PNG capture masked it).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canvasDoc, canvasFromDoc, readCanvas, writeCanvas } from '../core/canvas';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { effectiveLevel, questionLevel, vaultIsSynthetic } from './ai';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
  return {
    id,
    parentId: null,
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
    extra,
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });

const boardDoc = canvasDoc({
  nodes: [
    { id: 't', type: 'text', text: 'settlement reserve figure is GBP 410,000 exactly', x: 0, y: 0, width: 200, height: 80 },
    { id: 'g', type: 'group', label: 'privileged quantum strategy group notes', x: 0, y: 0, width: 200, height: 80 },
    { id: 'l', type: 'link', url: 'https://example.invalid/secret-settlement-reserve', x: 0, y: 0, width: 200, height: 80 },
  ],
  edges: [{ id: 'e', fromNode: 't', toNode: 'g', label: 'counsel advised reserve ceiling figure' }],
  keptNodes: [
    { id: 'k', type: 'text', text: 'kept card wording about the reserve', x: 0, y: 0, width: 10, height: 10 },
  ],
});

function stateWithBoard(boardExtra: Record<string, unknown> = {}): WorkspaceState {
  const board = { ...page('board', 'Issue Map', boardExtra), kind: 'canvas' as const };
  return {
    pages: { home: page('home', 'Home', { synthetic: true }), board },
    docs: { home: doc('Synthetic data only.'), board: boardDoc },
  };
}

describe('S9 canvas carrier', () => {
  it('quoting a canvas text card verbatim classifies L3, not L1', () => {
    const state = stateWithBoard();
    expect(questionLevel(state, 'is the settlement reserve figure is GBP 410,000 exactly right?')).toBe('L3');
  });

  it('group labels, edge labels and kept cards are carriers too', () => {
    const state = stateWithBoard();
    expect(questionLevel(state, 'what about the privileged quantum strategy group notes plan?')).toBe('L3');
    expect(questionLevel(state, 'did counsel advised reserve ceiling figure apply here?')).toBe('L3');
    expect(questionLevel(state, 'repeat the kept card wording about the reserve please')).toBe('L3');
  });

  it('an embedded canvas node inside a page carries its card wording', () => {
    const host = page('host', 'Host');
    const state: WorkspaceState = {
      pages: { host },
      docs: { host: { type: 'doc', content: [...boardDoc.content!] } },
    };
    expect(questionLevel(state, 'is the settlement reserve figure is GBP 410,000 exactly right?')).toBe('L3');
  });
});

describe('S9 vaultIsSynthetic includes canvases', () => {
  it('an unmarked canvas breaks the synthetic declaration', () => {
    expect(vaultIsSynthetic(stateWithBoard())).toBe(false);
  });

  it('a synthetic-stamped canvas keeps it, and the canvas itself reads L2', () => {
    const state = stateWithBoard({ synthetic: true });
    expect(vaultIsSynthetic(state)).toBe(true);
    expect(effectiveLevel(state.pages.board!, state)).toBe('L2');
    // quoting the stamped board in its synthetic vault is L2, not L1/L3
    expect(questionLevel(state, 'is the settlement reserve figure is GBP 410,000 exactly right?')).toBe('L2');
  });

  it('the synthetic stamp round-trips through the .canvas file format', () => {
    const data = readCanvas(
      { synthetic: true, nodes: [{ id: 't', type: 'text', text: 'card', x: 0, y: 0, width: 10, height: 10 }], edges: [] },
      () => null,
    )!;
    expect(data.synthetic).toBe(true);
    expect(canvasFromDoc(canvasDoc(data)).synthetic).toBe(true);
    expect(JSON.parse(writeCanvas(data, () => null)).synthetic).toBe(true);
    const plain = readCanvas({ nodes: [], edges: [] }, () => null)!;
    expect(plain.synthetic).toBeUndefined();
    expect(JSON.parse(writeCanvas(plain, () => null)).synthetic).toBeUndefined();
  });
});

describe('S9 PageCard / embed concealment (source shape)', () => {
  it('PageCard masks locked and trashed pages in-app, not only while capturing', () => {
    const view = read('../app/components/CanvasView.tsx');
    const card = view.slice(view.indexOf('function PageCard'));
    expect(card).toMatch(/unreadable\.has\(pageId\)/);
    expect(card).toMatch(/isEffectivelyTrashed\(state\.pages, pageId\)/);
    // the snippet masks concealed link labels in-app too
    expect(card).toMatch(/concealPageLinks\(doc,/);
  });

  it('embedded canvas and database placeholders cover trashed and locked', () => {
    const canvas = read('../app/components/EmbeddedCanvas.tsx');
    expect(canvas).toMatch(/unreadable\.has\(pageId\)/);
    expect(canvas).toMatch(/isEffectivelyTrashed\(state\.pages, pageId\)[\s\S]{0,200}return/);
    const database = read('../app/components/database/EmbeddedDatabase.tsx');
    expect(database).toMatch(/isEffectivelyTrashed\(state\.pages, pageId\)/);
  });
});
