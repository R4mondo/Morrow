import { describe, expect, it } from 'vitest';
import { pdfTextToMarkdown } from './pdfText';
import type { PdfTextItem } from './pdfText';
import { markdownToDoc } from './markdown/parse';
import type { DocNode } from './model';

// one pdf line as a single piece, body size unless said
const line = (y: number, text: string, size = 10): PdfTextItem[] => [
  { text, x: 72, y, width: text.length * size * 0.5, height: size },
];

// what the imported page holds: every node type, mark and word, in order
const shape = (node: DocNode): string => {
  const marks = (node.marks ?? []).map((mark) => `:${mark.type}`).join('');
  const own = node.type === 'text' ? `${node.text ?? ''}${marks}` : node.type;
  const kids = (node.content ?? []).map(shape).join('|');
  return kids ? `${own}(${kids})` : own;
};
const imported = (pages: PdfTextItem[][]) => shape(markdownToDoc(pdfTextToMarkdown(pages)));

describe('wave87: pdf words stay literal text, not markdown formatting', () => {
  it('A1 ~~ in the pdf is not strikethrough', () => {
    expect(imported([line(700, 'The ~~old price~~ was crossed out in print.')])).toBe(
      'doc(paragraph(The ~~old price~~ was crossed out in print.))',
    );
  });

  it('A2 == in the pdf is not a highlight', () => {
    expect(imported([line(700, 'Mark ==this part== in the margin.')])).toBe(
      'doc(paragraph(Mark ==this part== in the margin.))',
    );
  });

  it('A3 $...$ in the pdf is not a formula', () => {
    expect(imported([line(700, 'Write $x+y$ on the board.')])).toBe(
      'doc(paragraph(Write $x+y$ on the board.))',
    );
  });

  it('A4 a line of dashes is words on the page, not a horizontal rule', () => {
    const page = [...line(720, 'Before the break.'), ...line(690, '---'), ...line(660, 'After it.')];
    expect(imported([page])).toBe('doc(paragraph(Before the break.)|paragraph(---)|paragraph(After it.))');
  });

  it('A5 an entity spelled out in the pdf stays spelled out', () => {
    expect(imported([line(700, 'Use &copy; and &amp; as written.')])).toBe(
      'doc(paragraph(Use &copy; and &amp; as written.))',
    );
  });

  it('B1 stars, underscores and brackets were already literal', () => {
    expect(imported([line(700, 'A *star* and _under_ and [link](x) here.')])).toBe(
      'doc(paragraph(A *star* and _under_ and [link](x) here.))',
    );
  });

  it('B2 prices stay prices', () => {
    expect(imported([line(700, 'It cost $5 and then $10 more.')])).toBe(
      'doc(paragraph(It cost $5 and then $10 more.))',
    );
  });

  it('B3 headings and bullets still read as structure', () => {
    const page = [
      ...line(760, 'Field notes', 24),
      ...line(720, 'Words that fill the body of the page so the size is plain.'),
      ...line(690, '• Boots'),
      ...line(675, '• A map'),
    ];
    expect(imported([page])).toBe(
      'doc(heading(Field notes)|paragraph(Words that fill the body of the page so the size is plain.)' +
        '|bulletList(listItem(paragraph(Boots))|listItem(paragraph(A map))))',
    );
  });

  it('C1 $$...$$ and a fence of tildes stay literal', () => {
    expect(imported([line(700, '$$x+y$$')])).toBe('doc(paragraph($$x+y$$))');
    const page = [...line(720, 'Before.'), ...line(690, '~~~'), ...line(660, 'After.')];
    expect(imported([page])).toBe('doc(paragraph(Before.)|paragraph(~~~)|paragraph(After.))');
  });

  it('C2 formatting spelled in a heading, bullet and numbered item stays literal', () => {
    const page = [
      ...line(760, 'The ~~old~~ title', 24),
      ...line(720, 'Words that fill the body of the page so the size is plain.'),
      ...line(690, '• Pay $x$ now'),
      ...line(660, '1. Mark ==this== first'),
    ];
    expect(imported([page])).toBe(
      'doc(heading(The ~~old~~ title)|paragraph(Words that fill the body of the page so the size is plain.)' +
        '|bulletList(listItem(paragraph(Pay $x$ now)))' +
        '|orderedList(listItem(paragraph(Mark ==this== first))))',
    );
  });

  it('C3 a numeric entity and a bare ampersand and dollar', () => {
    expect(imported([line(700, 'Fish & chips, &#169; 2026, cost $')])).toBe(
      'doc(paragraph(Fish & chips, &#169; 2026, cost $))',
    );
  });

  it('C4 equals and pipes on their own lines do not become structure', () => {
    const page = [
      ...line(740, 'Before.'),
      ...line(710, '==='),
      ...line(680, '| a | b |'),
      ...line(650, '|---|---|'),
    ];
    expect(imported([page])).toBe(
      'doc(paragraph(Before.)|paragraph(===)|paragraph(| a | b |)|paragraph(|---|---|))',
    );
  });
});
