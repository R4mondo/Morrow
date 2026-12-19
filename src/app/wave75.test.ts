import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawCanvas } from './canvasImage';
import type { CanvasData, CanvasNode } from '../core/canvas';

// wave75 attack surface: plainText and the right-to-left first-letter
// test in canvasImage (wave69 uncertain ⑥, registered but never
// attacked). plainText says markdown marks are left off so the picture
// reads cleanly, yet an image drew as "!alt", escaped marks kept their
// backslash and still acted as marks, a link destination with balanced
// parentheses left a stray ")", code-span contents lost the marks they
// quote, single-asterisk italics kept their marks while intraword
// underscores (snake_case, not emphasis) were eaten. The canvas itself
// sets dir="auto" per line, whose first strong character can be a
// bidi mark or a letter of a right-to-left script past the old ranges
// (Adlam, Hanifi Rohingya); the picture left-aligned those lines.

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

const card = (text: string, width = 600): CanvasNode =>
  ({ id: 'a', type: 'text', text, x: 0, y: 0, width, height: 400 }) as CanvasNode;

// the words the picture shows for a one-line card, spacing normalised
const shown = (text: string) =>
  draw([card(text)])
    .map((line) => line.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

// where a line starts: a 300-wide card pads 14 each side, so left is
// 14 and right-aligned starts at 286
const startsAt = (text: string) => draw([card(text, 300)])[0]!.x;

afterEach(() => vi.unstubAllGlobals());

describe('wave75 canvasImage plainText attacks', () => {
  it('shows an image by its alt text, not a stray bang', () => {
    expect(shown('see ![the chart](chart.png) here')).toBe('see the chart here');
    expect(shown('see ![](chart.png) here')).toBe('see here');
    expect(shown('see ![[chart.png]] here')).toBe('see chart.png here');
    // an embed size is not a caption
    expect(shown('see ![[chart.png|200x100]] here')).toBe('see chart.png here');
    expect(shown('see ![[Annex|the annex]] here')).toBe('see the annex here');
  });

  it('leaves no tail from a link destination', () => {
    expect(shown('[wiki](https://example.com/Foo_(bar)) end')).toBe('wiki end');
    expect(shown('[wiki](https://example.com "the title") end')).toBe('wiki end');
    expect(shown('[wiki](<https://example.com/a b>) end')).toBe('wiki end');
    expect(shown('[a [b] c](https://example.com) end')).toBe('a [b] c end');
  });

  it('shows escaped marks as the literal characters they are', () => {
    expect(shown(String.raw`\*\*not bold\*\*`)).toBe('**not bold**');
    expect(shown(String.raw`\[not a link](https://example.com)`)).toBe('[not a link](https://example.com)');
    expect(shown(String.raw`cost \!\[sic\]`)).toBe('cost ![sic]');
  });

  it('keeps the marks a code span quotes', () => {
    expect(shown('run `**x** and [y](z)` now')).toBe('run **x** and [y](z) now');
    expect(shown('run ``a `tick` b`` now')).toBe('run a `tick` b now');
  });

  it('drops italic marks but keeps marks that are not emphasis', () => {
    expect(shown('*italic* and _also_ and ***both***')).toBe('italic and also and both');
    // intraword underscores are a name, not emphasis
    expect(shown('a__b__c and a_b_c')).toBe('a__b__c and a_b_c');
    // spaced markers are arithmetic and comparison, not emphasis
    expect(shown('2 ** 3 ** 4 and a == b == c')).toBe('2 ** 3 ** 4 and a == b == c');
  });

  it('reads an autolink as its address, not its brackets', () => {
    expect(shown('see <https://example.com/a> or <team@example.com>')).toBe(
      'see https://example.com/a or team@example.com',
    );
  });

  it('unwraps marks nested in each other', () => {
    expect(shown('[![the chart](chart.png)](https://example.com)')).toBe('the chart');
    expect(shown('[**bold** link](https://example.com) and **[bold link](https://x.example)**')).toBe(
      'bold link and bold link',
    );
    expect(shown('**bold *italic* end** and **a** and **b**')).toBe('bold italic end and a and b');
  });

  it('keeps a literal backslash and sentinel-shaped text intact', () => {
    // an escaped backslash is one literal backslash, then bold is bold
    expect(shown(String.raw`\\**bold**`)).toBe(String.raw`\bold`);
    expect(shown('mark \ue0000\ue001 and `code`')).toBe('mark \ue0000\ue001 and code');
    // an unclosed backtick is a character, not a mark
    expect(shown('a `tick')).toBe('a `tick');
  });

  it('still strips the plain marks it always stripped', () => {
    expect(shown('**bold** ~~gone~~ ==marked== [[Page|alias]] [text](https://x.example)')).toBe(
      'bold gone marked alias text',
    );
  });
});

describe('wave75 canvasImage right-to-left attacks', () => {
  it('right-aligns modern right-to-left scripts past the old ranges', () => {
    // Adlam and Hanifi Rohingya, both living scripts dir="auto" reads
    // from the right
    expect(startsAt('𞤀𞤁𞤂 word')).toBe(286);
    expect(startsAt('𐴀𐴁𐴂 word')).toBe(286);
  });

  it('lets a leading bidi mark set the direction, as dir="auto" does', () => {
    expect(startsAt('\u200Fhello')).toBe(286);
    expect(startsAt('\u061Chello')).toBe(286);
    expect(startsAt('\u200Eمرحبا')).toBe(14);
  });

  it('keeps the directions it already had', () => {
    expect(startsAt('مرحبا بالعالم')).toBe(286);
    expect(startsAt('שלום עולם')).toBe(286);
    expect(startsAt('hello مرحبا')).toBe(14);
    // digits are weak: the first strong character decides
    expect(startsAt('123 مرحبا')).toBe(286);
    expect(startsAt('- مرحبا')).toBe(286);
  });

  it('finds the first strong character past weak prefixes and in headings', () => {
    expect(startsAt('123 𞤀𞤁')).toBe(286);
    expect(startsAt('- 𐴀𐴁')).toBe(286);
    expect(startsAt('# مرحبا')).toBe(286);
    expect(startsAt('**مرحبا**')).toBe(286);
  });
});
