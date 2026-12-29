// Wave 16 (kimi26): canvas loading silently truncated — readCanvas
// sliced nodes at 5000 / edges at 10000, readStrokes at 2000 strokes
// and 20000 points, unknown/duplicate/dangling items dropped, ids cut
// at 64 chars — and the next save wrote the truncated canvas back
// over the source file, so cards past the cap were lost for good.
// Same class on import: frontmatter cover never carried in, .canvas
// files in an archive never imported, unreferenced archive assets and
// >5M-char markdown dropped/truncated with no problem note. Each
// test was red before its fix (guards marked).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canvasDoc, canvasFromDoc, readCanvas, rebaseCanvas, writeCanvas } from '../core/canvas';
import { fileIdsInDoc, remapFileIds } from '../core/doc';
import { planArchiveImport, readImportedFile } from '../core/importer';
import { emptyWorkspace } from '../core/model';
import { planMarkdownImport, referencedFileIds } from '../core/portability';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const textNode = (id: string, text = id) => ({
  id,
  type: 'text' as const,
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  text,
});
const roundTrip = (raw: unknown) =>
  JSON.parse(
    writeCanvas(
      readCanvas(raw, () => null)!,
      () => null,
    ),
  ) as {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };

describe('canvas load caps keep what they cannot show', () => {
  it('nodes past 5000 survive a load/save round trip, doc attrs included', () => {
    const nodes = Array.from({ length: 5001 }, (_, i) => textNode(`n${i}`, `card ${i}`));
    const data = readCanvas({ nodes, edges: [] }, () => null)!;
    expect(data.nodes).toHaveLength(5000);
    const out = roundTrip({ nodes, edges: [] });
    expect(out.nodes).toHaveLength(5001);
    expect(out.nodes.some((node) => node.text === 'card 5000')).toBe(true);
    // through the doc (web storage / backup shape) and back
    const viaDoc = JSON.parse(writeCanvas(canvasFromDoc(canvasDoc(data)), () => null)) as typeof out;
    expect(viaDoc.nodes).toHaveLength(5001);
  });

  it('edges past 10000 and edges to kept cards survive', () => {
    const nodes = Array.from({ length: 5001 }, (_, i) => textNode(`n${i}`));
    const edges = Array.from({ length: 10001 }, (_, i) => ({
      id: `e${i}`,
      fromNode: 'n0',
      toNode: 'n1',
    }));
    edges.push({ id: 'to-kept', fromNode: 'n0', toNode: 'n5000' });
    const out = roundTrip({ nodes, edges });
    expect(out.edges).toHaveLength(10002);
    expect(out.edges.some((edge) => edge.id === 'to-kept')).toBe(true);
  });

  it('strokes past 2000 and points past 20000 survive', () => {
    const strokes = Array.from({ length: 2001 }, (_, i) => ({
      points: [i, i, i + 1, i + 1],
      width: 3,
    }));
    const longPoints = Array.from({ length: 40002 }, (_, i) => i);
    const out = roundTrip({
      nodes: [
        { id: 'ink', type: 'drawing', x: 0, y: 0, width: 10, height: 10, strokes },
        {
          id: 'line',
          type: 'drawing',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          strokes: [{ points: longPoints, width: 3 }],
        },
      ],
      edges: [],
    });
    const ink = out.nodes.find((node) => node.id === 'ink')!;
    expect((ink.strokes as unknown[]).length).toBe(2001);
    const line = out.nodes.find((node) => node.id === 'line')!;
    const points = (line.strokes as Array<{ points: number[] }>)[0]!.points;
    expect(points).toHaveLength(40002);
    expect(points[40001]).toBe(40001);
  });

  it('unknown node types, duplicate ids and dangling edges are kept verbatim', () => {
    const out = roundTrip({
      nodes: [
        textNode('a', 'first'),
        { id: 'u', type: 'future-widget', x: 1, y: 2, width: 3, height: 4, payload: { k: 1 } },
        textNode('a', 'second copy'),
      ],
      edges: [{ id: 'dangling', fromNode: 'a', toNode: 'nowhere' }],
    });
    expect(out.nodes).toHaveLength(3);
    expect(out.nodes.some((node) => node.type === 'future-widget')).toBe(true);
    expect(out.nodes.filter((node) => node.text === 'second copy')).toHaveLength(1);
    expect(out.edges.map((edge) => edge.id)).toEqual(['dangling']);
    // re-reading the written file is stable, nothing multiplies or vanishes
    const again = roundTrip(out);
    expect(again.nodes).toHaveLength(3);
    expect(again.edges).toHaveLength(1);
  });

  it('ids longer than 64 chars keep their identity and their edges', () => {
    const longId = 'x'.repeat(100);
    const data = readCanvas(
      {
        nodes: [textNode(longId), textNode('b')],
        edges: [{ id: 'e'.repeat(80), fromNode: longId, toNode: 'b' }],
      },
      () => null,
    )!;
    expect(data.nodes.map((node) => node.id)).toContain(longId);
    expect(data.edges).toHaveLength(1);
    expect(data.edges[0]!.fromNode).toBe(longId);
  });

  it('a kept file card still counts as a file reference and remaps', () => {
    const nodes = [
      ...Array.from({ length: 5000 }, (_, i) => textNode(`n${i}`)),
      { id: 'pic', type: 'file', file: 'attachments/exhibit.png', x: 0, y: 0, width: 9, height: 9 },
    ];
    const doc = canvasDoc(readCanvas({ nodes, edges: [] }, () => null)!);
    expect(fileIdsInDoc(doc)).toContain('attachments/exhibit.png');
    const remapped = remapFileIds(doc, new Map([['attachments/exhibit.png', 'fresh-id']]));
    expect(fileIdsInDoc(remapped)).toContain('fresh-id');
    expect(fileIdsInDoc(remapped)).not.toContain('attachments/exhibit.png');
    const state = { pages: {}, docs: { c: doc } };
    expect(referencedFileIds(state).has('attachments/exhibit.png')).toBe(true);
  });

  it('an external kept card is not dropped by a local rebase/save', () => {
    const many = Array.from({ length: 5000 }, (_, i) => textNode(`n${i}`));
    const base = readCanvas({ nodes: many, edges: [] }, () => null)!;
    const external = readCanvas(
      { nodes: [...many, textNode('outside', 'added elsewhere')], edges: [] },
      () => null,
    )!;
    const local = { ...base, nodes: [...base.nodes, textNode('mine', 'local card')] };
    const merged = rebaseCanvas(base, local, external);
    const out = JSON.parse(writeCanvas(merged, () => null)) as {
      nodes: Array<Record<string, unknown>>;
    };
    expect(out.nodes.some((node) => node.text === 'added elsewhere')).toBe(true);
    expect(out.nodes.some((node) => node.text === 'local card')).toBe(true);
  });

  it('vault load and the canvas view say when cards are kept unshown (wiring)', () => {
    expect(read('src/core/vault/load.ts')).toMatch(/keptNodes|keptEdges/);
    expect(read('src/app/components/CanvasView.tsx')).toMatch(/keptNodes|keptEdges/);
    // one-click-to-card must not drop kept cards when it appends
    expect(read('src/shell/canvasTabs.tsx')).toMatch(/\.\.\.data, nodes:/);
  });
});

describe('import keeps covers, canvases and says what it drops', () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  let n = 0;
  const newId = () => `id${n++}`;

  it('frontmatter cover is carried in (gradient as-is)', () => {
    const parsed = readImportedFile('---\ncover: gradient-3\n---\n\nBody\n', 'T', {});
    expect(parsed.fields.cover).toBe('gradient-3');
  });

  it('archive cover pointing at an archived image imports that image as the cover', () => {
    n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Note.md', data: enc('---\ncover: images/hero.png\n---\n\nBody\n') },
        { path: 'images/hero.png', data: new Uint8Array([1, 2, 3]) },
      ],
      null,
      newId,
      5,
    );
    const page = plan.pages.find((p) => p.title === 'Note')!;
    expect(plan.files).toHaveLength(1);
    expect(page.cover).toBe(plan.files[0]!.meta.id);
  });

  it('archive cover pointing nowhere is dropped with a problem, not left dangling', () => {
    n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [{ path: 'Note.md', data: enc('---\ncover: images/gone.png\n---\n\nBody\n') }],
      null,
      newId,
      5,
    );
    const page = plan.pages.find((p) => p.title === 'Note')!;
    expect(page.cover).toBeNull();
    expect(plan.problems.join(' ')).toMatch(/cover/i);
  });

  it('single-file markdown import keeps a gradient cover, notes a path cover', () => {
    n = 0;
    const plan = planMarkdownImport(
      emptyWorkspace(),
      [
        { name: 'A.md', text: '---\ncover: gradient-2\n---\n\nA\n' },
        { name: 'B.md', text: '---\ncover: pics/b.png\n---\n\nB\n' },
      ],
      null,
      newId,
      5,
    );
    expect(plan.pages.find((p) => p.title === 'A')!.cover).toBe('gradient-2');
    expect(plan.pages.find((p) => p.title === 'B')!.cover).toBeNull();
    expect(plan.problems.join(' ')).toMatch(/cover/i);
  });

  it('.canvas files in an archive import as canvas pages with their cards', () => {
    n = 0;
    const canvas = JSON.stringify({
      nodes: [
        { id: 't', type: 'text', x: 0, y: 0, width: 9, height: 9, text: 'board card' },
        { id: 'f', type: 'file', file: 'Note.md', x: 0, y: 0, width: 9, height: 9 },
        { id: 'p', type: 'file', file: 'images/hero.png', x: 0, y: 0, width: 9, height: 9 },
      ],
      edges: [{ id: 'e', fromNode: 't', toNode: 'f' }],
    });
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Note.md', data: enc('# Note\n\nBody\n') },
        { path: 'Board.canvas', data: enc(canvas) },
        { path: 'images/hero.png', data: new Uint8Array([1]) },
      ],
      null,
      newId,
      5,
    );
    const board = plan.pages.find((p) => p.title === 'Board')!;
    expect(board).toBeTruthy();
    expect(board.kind).toBe('canvas');
    const data = canvasFromDoc(plan.docs[board.id]);
    expect(data.nodes).toHaveLength(3);
    const note = plan.pages.find((p) => p.title === 'Note')!;
    expect(data.nodes.some((node) => node.type === 'page' && node.pageId === note.id)).toBe(true);
    expect(plan.files).toHaveLength(1);
    expect(data.nodes.some((node) => node.type === 'file' && node.file === plan.files[0]!.meta.id)).toBe(
      true,
    );
  });

  it('unreferenced archive assets are reported, not silently dropped', () => {
    n = 0;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Note.md', data: enc('Body\n') },
        { path: 'loose.pdf', data: new Uint8Array([1]) },
      ],
      null,
      newId,
      5,
    );
    expect(plan.problems.join(' ')).toMatch(/loose\.pdf|not referenced|not imported/i);
  });

  it('markdown past the parse cap is noted as truncated on import', () => {
    n = 0;
    const big = `start\n\n${'a'.repeat(5_000_001)}`;
    const plan = planArchiveImport(emptyWorkspace(), [{ path: 'Big.md', data: enc(big) }], null, newId, 5);
    expect(plan.problems.join(' ')).toMatch(/truncat|first .* characters|too large/i);
  });
});

describe('wave16 second attack angle', () => {
  const enc = (text: string) => new TextEncoder().encode(text);

  it('repeated load/save cycles neither multiply nor shrink kept items', () => {
    const nodes = Array.from({ length: 5002 }, (_, i) => textNode(`n${i}`));
    const strokes = Array.from({ length: 2002 }, (_, i) => ({
      points: [i, i, i + 1, i + 1],
      width: 3,
    }));
    let raw: unknown = {
      nodes: [...nodes, { id: 'ink', type: 'drawing', x: 0, y: 0, width: 9, height: 9, strokes }],
      edges: [{ id: 'dangling', fromNode: 'n0', toNode: 'ghost' }],
    };
    for (let cycle = 0; cycle < 3; cycle++) {
      const data = readCanvas(raw, () => null)!;
      // doc round trip in between, the web-storage shape
      raw = JSON.parse(writeCanvas(canvasFromDoc(canvasDoc(data)), () => null));
    }
    const out = raw as { nodes: Array<Record<string, unknown>>; edges: unknown[] };
    expect(out.nodes).toHaveLength(5003);
    expect(out.edges).toHaveLength(1);
    const ink = out.nodes.find((node) => node.id === 'ink')!;
    expect((ink.strokes as unknown[]).length).toBe(2002);
  });

  it('a canvas sharing a stem with a note imports both, said aloud', () => {
    let n = 100;
    const plan = planArchiveImport(
      emptyWorkspace(),
      [
        { path: 'Board.md', data: enc('# Board\n') },
        {
          path: 'Board.canvas',
          data: enc(JSON.stringify({ nodes: [textNode('t', 'on board')], edges: [] })),
        },
        { path: 'Broken.canvas', data: enc('{not json') },
      ],
      null,
      () => `id${n++}`,
      5,
    );
    expect(plan.pages.filter((p) => p.kind === 'canvas')).toHaveLength(2);
    expect(plan.pages.some((p) => p.title === 'Board' && p.kind !== 'canvas')).toBe(true);
    expect(plan.problems.join(' ')).toMatch(/same name/i);
    expect(plan.problems.join(' ')).toMatch(/Broken\.canvas/);
  });

  it('site export renders kept cards instead of a silent subset', async () => {
    const { buildSite } = await import('../core/site');
    const { newPageMeta } = await import('../core/model');
    const nodes = [
      ...Array.from({ length: 5000 }, (_, i) => textNode(`n${i}`)),
      textNode('kept-card', 'kept card words'),
    ];
    const doc = canvasDoc(readCanvas({ nodes, edges: [] }, () => null)!);
    const page = newPageMeta({
      id: 'board',
      parentId: null,
      title: 'Board',
      kind: 'canvas',
      order: 0,
      createdAt: 0,
    });
    const site = buildSite({ pages: { board: page }, docs: { board: doc } }, { rootId: null, title: 'Site' });
    expect(site.files.map((file) => file.content).join(' ')).toContain('kept card words');
  });

  it('canvas editing constructions carry kept items (wiring)', () => {
    const view = read('src/app/components/CanvasView.tsx');
    expect(view).toMatch(/keptStrokes/);
    expect(view).not.toMatch(/commit\(\{\s*\n\s*nodes:/);
    expect(view).not.toMatch(/const next = \{\s*\n\s*nodes,/);
  });
});
