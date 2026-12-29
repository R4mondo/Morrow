// Minimal answer rendering model (2026-12-22 kimi26): the right rail
// used to print model answers as raw text, so **bold** and lists showed
// literally and [n] citations were dead characters. This parses just
// enough markdown — paragraphs, lists, bold/italic/code — plus [n]
// citation tokens bound to the sources actually sent. It produces a
// plain data tree rendered as React text nodes: model output can never
// inject markup or links, and a citation naming a source that does not
// exist stays inert text (validateCitations already strips those from
// model answers; the renderer does not resurrect them as buttons).

export type AnswerInline =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: AnswerInline[] }
  | { kind: 'italic'; children: AnswerInline[] }
  | { kind: 'code'; text: string }
  | { kind: 'cite'; n: number };

export type AnswerBlock =
  { kind: 'para'; children: AnswerInline[] } | { kind: 'list'; ordered: boolean; items: AnswerInline[][] };

const foldDigits = (raw: string): string => raw.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));

/** numbers a bracket group names, expanded only when every one exists */
function citationNumbers(inner: string, sourceCount: number): number[] | null {
  const folded = foldDigits(inner);
  const range = /^(\d+)\s*[-–—~]\s*(\d+)$/.exec(folded.trim());
  if (range) {
    const [a, b] = [Number(range[1]), Number(range[2])];
    if (a < 1 || b > sourceCount || a > b) return null;
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }
  const numbers = folded.match(/\d+/g)?.map(Number) ?? [];
  if (!numbers.length || numbers.some((n) => n < 1 || n > sourceCount)) return null;
  // only digits and separators may be inside, nothing smuggled alongside
  if (!/^[\d\s,，、]+$/.test(folded)) return null;
  return numbers;
}

/** source numbers the answer actually cites (valid ones only) */
export function citedSourceNumbers(text: string, sourceCount: number): Set<number> {
  const cited = new Set<number>();
  for (const match of text.matchAll(/(?:\[|\u3010)([^\]\u3011]{1,24})(?:\]|\u3011)/g)) {
    for (const n of citationNumbers(match[1]!, sourceCount) ?? []) cited.add(n);
  }
  return cited;
}

const INLINE_RE =
  /(\*\*[^*]+?\*\*|\*[^*\s][^*]*?[^*\s]\*|\*[^*\s]\*|`[^`]+`|(?:\[|\u3010)[^\]\u3011]{1,24}(?:\]|\u3011))/g;

function parseInline(text: string, sourceCount: number): AnswerInline[] {
  const out: AnswerInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    const token = match[0];
    const at = match.index;
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) });
    last = at + token.length;
    if (token.startsWith('**')) {
      out.push({ kind: 'bold', children: parseInline(token.slice(2, -2), sourceCount) });
    } else if (token.startsWith('`')) {
      out.push({ kind: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('*')) {
      out.push({ kind: 'italic', children: parseInline(token.slice(1, -1), sourceCount) });
    } else {
      const numbers = citationNumbers(token.slice(1, -1), sourceCount);
      if (numbers) {
        numbers.forEach((n, i) => {
          if (i > 0) out.push({ kind: 'text', text: ' ' });
          out.push({ kind: 'cite', n });
        });
      } else {
        out.push({ kind: 'text', text: token });
      }
    }
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

const LIST_ITEM = /^\s*(?:([-•*])|(\d+)[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;

/** paragraphs + lists; anything unrecognised stays literal text */
export function parseAnswer(text: string, sourceCount: number): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'para', children: parseInline(para.join('\n'), sourceCount) });
    para = [];
  };
  const flushList = () => {
    if (list) {
      blocks.push({
        kind: 'list',
        ordered: list.ordered,
        items: list.items.map((item) => parseInline(item, sourceCount)),
      });
    }
    list = null;
  };
  for (const line of text.split('\n')) {
    const item = LIST_ITEM.exec(line);
    const heading = HEADING.exec(line.trim());
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (item) {
      flushPara();
      const ordered = item[2] !== undefined;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(item[3]!);
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push({
        kind: 'para',
        children: [{ kind: 'bold', children: parseInline(heading[1]!, sourceCount) }],
      });
    } else if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += `\n${line.trim()}`;
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return blocks;
}
