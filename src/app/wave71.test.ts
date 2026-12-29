import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawCanvas } from './canvasImage';
import type { CanvasData, CanvasNode } from '../core/canvas';

// wave71 attack surface: canvasImage text wrapping (wave69 uncertain ③,
// registered and evidenced but never attacked: drawBlocks splits on
// whitespace only, so a word wider than the card is drawn whole on one
// line and the card clip cuts its tail off the exported picture, while
// the canvas itself shows it whole under overflow-wrap: anywhere).
// The fake context measures ten pixels per grapheme, so a 128px card
// (14px padding each side) fits exactly ten graphemes a line.

interface Drawn {
  text: string;
  x: number;
  y: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (text: string) => [...segmenter.segment(text)].length;

function draw(nodes: CanvasNode[]): Drawn[] {
  const drawn: Drawn[] = [];
  const context = {
    scale() {},
    translate() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    arcTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    bezierCurveTo() {},
    lineTo() {},
    save() {},
    clip() {},
    restore() {},
    drawImage() {},
    measureText: (text: string) => ({ width: graphemes(text) * 10 }),
    fillText: (text: string, x: number, y: number) => drawn.push({ text, x, y }),
  };
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  });
  const data: CanvasData = { nodes, edges: [] };
  drawCanvas(data, {
    pageTitle: (id) => id,
    pageText: () => '',
    picture: () => null,
    dark: false,
  });
  return drawn;
}

const card = (partial: Partial<CanvasNode>): CanvasNode =>
  ({ id: 'a', type: 'text', text: '', x: 0, y: 0, width: 128, height: 400, ...partial }) as CanvasNode;

// every line inside the card's text area, and no character lost to the clip
function expectWhole(drawn: Drawn[], words: string) {
  for (const line of drawn) expect(graphemes(line.text)).toBeLessThanOrEqual(10);
  expect(
    drawn
      .map((line) => line.text)
      .join('')
      .replace(/\s+/g, ''),
  ).toBe(words.replace(/\s+/g, ''));
}

afterEach(() => vi.unstubAllGlobals());

describe('wave71 canvasImage long-word attacks', () => {
  it('breaks a long url in a text card instead of clipping its tail', () => {
    const url = 'https://example.com/some/very/long/path';
    expectWhole(draw([card({ text: url })]), url);
  });

  it('breaks a long word between short words and keeps what follows', () => {
    const word = 'antidisestablishmentarianism';
    expectWhole(draw([card({ text: `see ${word} now` })]), `see${word}now`);
  });

  it('breaks the url on a link card and the name on a file card', () => {
    const url = 'https://example.com/abcdefghijklmnopqrstuvwxyz';
    expectWhole(draw([card({ type: 'link', url } as Partial<CanvasNode>)]), url);
    const name = 'a-very-long-file-name-without-spaces.pdf';
    expectWhole(draw([card({ type: 'file', file: `docs/${name}` } as Partial<CanvasNode>)]), name);
  });

  it('breaks a long heading and a long bullet word', () => {
    const word = 'supercalifragilisticexpialidocious';
    expectWhole(draw([card({ text: `# ${word}` })]), word);
    expectWhole(draw([card({ text: `- ${word}` })]), `•${word}`);
  });

  it('breaks a spaceless cjk run the way the canvas does', () => {
    const text = '国际仲裁庭的管辖权异议与临时措施申请程序规则';
    expectWhole(draw([card({ text })]), text);
  });

  it('never splits a grapheme: combining marks and zwj emoji stay whole', () => {
    const combining = 'e\u0301'.repeat(14); // e + combining acute, one grapheme each
    expectWhole(draw([card({ text: combining })]), combining);
    const family = '👨‍👩‍👧‍👦'.repeat(12);
    expectWhole(draw([card({ text: family })]), family);
  });

  it('breaks a long rtl word and keeps it right-aligned whole', () => {
    const word = 'التحكيمالدوليالتجاريوالاستثماري';
    const drawn = draw([card({ text: word })]);
    expectWhole(drawn, word);
    for (const line of drawn) expect(line.x).toBe(114);
  });

  it('survives the narrowest card readCanvas admits without hanging', () => {
    // width 20 is the floor in core/canvas.ts, so the text area is
    // narrower than one grapheme; every grapheme still goes down whole
    const drawn = draw([card({ text: 'abcdefghij', width: 20, height: 4000 })]);
    expect(drawn.map((line) => line.text).join('')).toBe('abcdefghij');
  });

  it('breaks a long page title, and stops at the card height', () => {
    const title = 'a-page-title-without-any-spaces-at-all';
    const drawn: Drawn[] = [];
    const context = {
      scale() {},
      translate() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      arcTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      setLineDash() {},
      bezierCurveTo() {},
      lineTo() {},
      save() {},
      clip() {},
      restore() {},
      drawImage() {},
      measureText: (text: string) => ({ width: graphemes(text) * 10 }),
      fillText: (text: string, x: number, y: number) => drawn.push({ text, x, y }),
    };
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => context }),
    });
    drawCanvas(
      { nodes: [card({ type: 'page', pageId: 'p' } as Partial<CanvasNode>)], edges: [] },
      { pageTitle: () => title, pageText: () => '', picture: () => null, dark: false },
    );
    expectWhole(drawn, title);
    // a short card draws only the lines that fit its height
    const short = draw([card({ text: 'x'.repeat(100), height: 70 })]);
    expect(short.length).toBeLessThanOrEqual(3);
    for (const line of short) expect(line.y).toBeLessThan(70);
  });

  it('lets the remainder of a broken word share its line with the next word', () => {
    const drawn = draw([card({ text: `${'a'.repeat(14)} bb` })]);
    expect(drawn.map((line) => line.text)).toEqual(['a'.repeat(10), 'aaaa bb']);
  });

  it('leaves ordinary wrapping and an exactly-fitting word alone', () => {
    const drawn = draw([card({ text: 'one two three four five' })]);
    expect(drawn.map((line) => line.text)).toEqual(['one two', 'three four', 'five']);
    expect(draw([card({ text: '0123456789' })]).map((line) => line.text)).toEqual(['0123456789']);
  });
});
