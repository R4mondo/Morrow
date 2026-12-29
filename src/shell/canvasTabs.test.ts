import { describe, expect, it } from 'vitest';
import { canvasFromDoc, readCanvas } from '../core/canvas';
import type { CanvasData } from '../core/canvas';
import {
  addCardToCanvas,
  addCardToCanvasData,
  addTextCard,
  emptyCanvasData,
  emptyCanvasDoc,
  emptyCanvasJson,
  nextCanvasTitle,
  nextCardSpot,
  normalizeCanvasTitle,
  resolveCanvasRename,
  textCardHeight,
} from './canvasTabs';

describe('new canvas titles', () => {
  it('uses the default, then the smallest free suffix', () => {
    expect(nextCanvasTitle([])).toBe('Untitled canvas');
    expect(nextCanvasTitle(['Untitled canvas'])).toBe('Untitled canvas 2');
    expect(nextCanvasTitle(['Untitled canvas', 'Untitled canvas 3'])).toBe('Untitled canvas 2');
    expect(nextCanvasTitle(['Untitled canvas', 'Untitled canvas 2', 'Untitled canvas 3'])).toBe(
      'Untitled canvas 4',
    );
  });

  it('de-duplicates named canvases case-insensitively and trims', () => {
    expect(nextCanvasTitle(['Payment diversion'], ' payment diversion ')).toBe('payment diversion 2');
    expect(nextCanvasTitle(['WITNESS CREDIBILITY'], 'Witness credibility')).toBe(
      'Witness credibility 2',
    );
    expect(nextCanvasTitle([], '  Questions   for\nhearing ')).toBe('Questions for hearing');
    expect(nextCanvasTitle([], '   ')).toBe('Untitled canvas');
  });

  it('normalizes and caps titles', () => {
    expect(normalizeCanvasTitle('  a\t b\n c ')).toBe('a b c');
    expect(normalizeCanvasTitle('x'.repeat(200))).toHaveLength(120);
  });

  it('resolves renames: empty/unchanged cancel, collisions get a suffix', () => {
    const canvases = [
      { id: 'a', title: 'Payment diversion' },
      { id: 'b', title: 'Witness credibility' },
    ];
    expect(resolveCanvasRename(canvases, 'a', '  ')).toBeNull();
    expect(resolveCanvasRename(canvases, 'a', 'Payment diversion')).toBeNull();
    expect(resolveCanvasRename(canvases, 'a', 'Draft award reasoning')).toBe('Draft award reasoning');
    expect(resolveCanvasRename(canvases, 'a', 'witness credibility')).toBe('witness credibility 2');
    // renaming to a case variant of its own name is allowed through
    expect(resolveCanvasRename(canvases, 'a', 'PAYMENT DIVERSION')).toBe('PAYMENT DIVERSION');
  });
});

describe('empty canvas documents', () => {
  it('builds empty data, page doc and .canvas JSON the engine reads back', () => {
    expect(emptyCanvasData()).toEqual({ nodes: [], edges: [] });
    expect(canvasFromDoc(emptyCanvasDoc())).toEqual({ nodes: [], edges: [] });
    const json = emptyCanvasJson();
    expect(JSON.parse(json)).toEqual({ nodes: [], edges: [] });
    expect(readCanvas(JSON.parse(json), () => null)).toEqual({ nodes: [], edges: [] });
    // each call is a fresh object, safe to hand to page.create
    expect(emptyCanvasDoc()).not.toBe(emptyCanvasDoc());
  });
});

describe('addTextCard', () => {
  it('adds a text card at the exact spot, immutably', () => {
    const before = emptyCanvasData();
    const after = addTextCard(before, 'Who authorised the payment change?', 120, -40, { id: 'c1' });
    expect(before.nodes).toEqual([]);
    expect(after.nodes).toEqual([
      {
        id: 'c1',
        type: 'text',
        text: 'Who authorised the payment change?',
        x: 120,
        y: -40,
        width: 250,
        height: 60,
      },
    ]);
    expect(after.edges).toEqual([]);
  });

  it('keeps existing nodes/edges and appends a source line', () => {
    const before: CanvasData = {
      nodes: [{ id: 'n1', type: 'text', text: 'old', x: 0, y: 0, width: 250, height: 60 }],
      edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n1' }],
    };
    const after = addTextCard(before, '“updated bank account”', 400, 0, {
      id: 'c2',
      sourceLabel: 'C-07 · Email ¶3',
    });
    expect(after.nodes[0]).toBe(before.nodes[0]);
    expect(after.edges).toEqual(before.edges);
    expect(after.nodes[1]).toMatchObject({ text: '“updated bank account”\n\n— C-07 · Email ¶3' });
  });

  it('auto-places clear of existing cards when x/y are omitted', () => {
    const before: CanvasData = {
      nodes: [{ id: 'n1', type: 'text', text: 'old', x: 0, y: 0, width: 250, height: 60 }],
      edges: [],
    };
    const after = addTextCard(before, 'new card');
    const placed = after.nodes[1]!;
    const overlaps =
      placed.x < 250 && placed.x + placed.width > 0 && placed.y < 60 && placed.y + placed.height > 0;
    expect(overlaps).toBe(false);
    expect(nextCardSpot(emptyCanvasData())).toEqual({ x: 0, y: 0 });
  });

  it('grows height for long excerpts, within a cap', () => {
    expect(textCardHeight('short')).toBe(60);
    expect(textCardHeight('word '.repeat(60))).toBeGreaterThan(60);
    expect(textCardHeight('word '.repeat(5000))).toBe(360);
    const after = addTextCard(emptyCanvasData(), 'word '.repeat(60), 0, 0);
    expect(after.nodes[0]!.height).toBeGreaterThan(60);
  });

  it('never reuses a node id', () => {
    const before: CanvasData = {
      nodes: [{ id: 'dup', type: 'text', text: 'old', x: 0, y: 0, width: 250, height: 60 }],
      edges: [],
    };
    const after = addTextCard(before, 'new', 0, 200, { id: 'dup' });
    expect(after.nodes[1]!.id).not.toBe('dup');
    const ids = new Set(addTextCard(after, 'third', 0, 400).nodes.map((n) => n.id));
    expect(ids.size).toBe(3);
  });

  it('empty text is a no-op returning the same data', () => {
    const before = emptyCanvasData();
    expect(addTextCard(before, '   ', 0, 0)).toBe(before);
  });

  it('works on .canvas file text, preserving unknown nodes and fields verbatim', () => {
    const file = JSON.stringify({
      nodes: [{ id: 'keep', type: 'future-thing', x: 1, y: 2, width: 10, height: 10, custom: true }],
      edges: [],
      appState: { zoom: 2 },
    });
    const out = addTextCard(file, 'excerpt', 50, 60, { id: 'c9' });
    const parsed = JSON.parse(out) as {
      nodes: Record<string, unknown>[];
      appState: unknown;
    };
    expect(parsed.appState).toEqual({ zoom: 2 });
    expect(parsed.nodes[0]).toMatchObject({ id: 'keep', type: 'future-thing', custom: true });
    expect(parsed.nodes[1]).toMatchObject({ id: 'c9', type: 'text', text: 'excerpt', x: 50, y: 60 });
    expect(out.endsWith('\n')).toBe(true);
    // and the engine can read the result back (unknown node dropped there, card kept)
    expect(readCanvas(JSON.parse(out), () => null)?.nodes.map((n) => n.id)).toEqual(['c9']);
  });

  it('refuses invalid JSON text instead of replacing the board', () => {
    expect(() => addTextCard('not json', 'x', 0, 0)).toThrow(/not valid JSON Canvas/);
    expect(() => addTextCard('[1,2]', 'x', 0, 0)).toThrow(/not valid JSON Canvas/);
    expect(addTextCard('not json', '   ', 0, 0)).toBe('not json');
  });
});

describe('addCardToCanvas (one-click from anywhere)', () => {
  it('adds text, page and link cards to a page doc', () => {
    let doc = addCardToCanvas(undefined, { kind: 'text', text: 'Attribution requires review' });
    doc = addCardToCanvas(doc, { kind: 'page', pageId: 'exhibit-c07' });
    doc = addCardToCanvas(doc, { kind: 'link', url: 'https://example.com/order' });
    const data = canvasFromDoc(doc);
    expect(data.nodes.map((n) => n.type)).toEqual(['text', 'page', 'link']);
    expect(data.nodes[1]).toMatchObject({ pageId: 'exhibit-c07', width: 400, height: 240 });
    // auto-placed cards do not sit on top of each other
    const [a, b] = [data.nodes[0]!, data.nodes[1]!];
    expect(a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y).toBe(
      false,
    );
  });

  it('invalid input returns the doc unchanged', () => {
    const doc = emptyCanvasDoc();
    expect(addCardToCanvas(doc, { kind: 'text', text: ' ' })).toBe(doc);
    expect(addCardToCanvas(doc, { kind: 'page', pageId: '' })).toBe(doc);
    expect(addCardToCanvas(doc, { kind: 'link', url: 'javascript:alert(1)' })).toBe(doc);
    const data = emptyCanvasData();
    expect(addCardToCanvasData(data, { kind: 'file', file: '' })).toBe(data);
  });
});
