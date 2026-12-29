// Whoop Whoop hybrid retrieval (M1, swarm lane ⑤).
//
// M0 decision (briefs/57 §5, briefs/58): hybrid retrieval first, vector
// store deferred. Arbitration questions turn on exact people, dates,
// bank accounts, amounts, exhibit numbers and wording, so this layer is
// lexical and exact-match-first:
//
//   - BM25-lite over paragraph/line/field chunks (Chinese bigrams +
//     English words), with a small arbitration synonym expansion
//     (bank account <-> bank details / beneficiary / 账户 …) at low weight;
//   - entity extraction (account / IBAN, date, amount, exhibit, person
//     or organisation name, quoted phrase) normalised across formats —
//     "14 Feb 2025" matches "2025-02-14", "C3" matches "C-03",
//     "GBP 1,250,000" matches "£1250000" — and weighted far above
//     ordinary term frequency;
//   - title matches weighted above body matches, and chronology /
//     timetable row fields (date, party, amount, source …) weighted
//     above prose, because those fields carry the facts;
//   - every hit is a citation that resolves back to the original:
//     docId + title + verbatim snippet + paragraph/line/field locator.
//     Nothing is paraphrased at this layer;
//   - answerGrounding() says "Not established in the available record"
//     when there are no hits, or when an exact entity in the question
//     (that account, that date) is matched by no citation — generic
//     keyword hits never dress up as proof of a specific fact.
//
// The Retriever interface is the seam brief 57 §5.3 asks for: a future
// local-embedding retriever implements the same search() and reuses the
// same citation, permission and disclosure machinery. search() is async
// for exactly that reason, even though this implementation is local
// and synchronous under the hood.
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { effectiveLevel, pageIsSynthetic } from './ai';
import type { DataLevel } from './ai';
import { docAttrText, docText, livePages, propLabel } from './data';
import { plainText } from './trackchanges';

// ---------------------------------------------------------------- types

export type RetrievalDocKind = 'document' | 'chronology' | 'timetable' | 'note' | string;

export interface RetrievalSection {
  /** heading the paragraphs sit under, when known */
  anchor?: string;
  text: string;
  /**
   * underlying paragraphs this section spans (a table row spans one
   * paragraph per cell). ¶ numbering advances by the span so merging
   * a row into one passage does not renumber what follows it.
   * Empty text with a span advances ¶ without emitting a passage
   * (a table header row, whose labels ride on each data row).
   */
  paragraphs?: number;
}

export interface RetrievalDoc {
  /** stable id the citation resolves to (page id in the vault) */
  id: string;
  title: string;
  kind?: RetrievalDocKind;
  /** plain body text; split into paragraph/line chunks for citation */
  text?: string;
  /** body with heading anchors preserved (preferred when available) */
  sections?: RetrievalSection[];
  /**
   * structured facts, e.g. a chronology row's date/party/amount/source.
   * Each field becomes its own citable chunk, weighted above prose.
   */
  fields?: Record<string, string | number | string[] | null | undefined>;
  /** passthrough for the caller (classification level, synthetic flag…) */
  metadata?: Record<string, unknown>;
}

export interface CitationLocator {
  kind: 'paragraph' | 'line' | 'field' | 'title';
  /** 1-based paragraph number within the document body */
  paragraph?: number;
  /** 1-based line number within the document body */
  line?: number;
  /** heading the passage sits under, when known */
  anchor?: string;
  /** field name, for kind === 'field' */
  field?: string;
}

export interface ScoreBreakdown {
  bm25: number;
  title: number;
  entity: number;
  /** quoted-phrase portion of `entity` */
  phrase: number;
  /** multiplier applied for chronology/field chunks (1 = plain prose) */
  fieldWeight: number;
}

export interface Citation {
  docId: string;
  title: string;
  kind?: RetrievalDocKind;
  /** verbatim extract from the original, centred on the match */
  snippet: string;
  locator: CitationLocator;
  score: number;
  breakdown: ScoreBreakdown;
  matchedTerms: string[];
  /** normalised entities matched exactly, e.g. "account:GB29…", "date:2025-02-14" */
  matchedEntities: string[];
  metadata?: Record<string, unknown>;
}

export interface SearchOptions {
  limit?: number;
  /** cap passages per document so one long exhibit cannot crowd out the rest */
  maxPerDoc?: number;
  minScore?: number;
  /** drop byte-identical passages repeated across documents (forward chains) */
  dedupe?: boolean;
  /**
   * minimum matched query terms (synonym-expansion matches included)
   * for a non-entity hit. Default: 2 once the
   * question has 4+ content terms, else 1 — so "…granted to either
   * party?" does not hit every document that says "party".
   */
  minMatchedTerms?: number;
}

export interface Retriever {
  /** 'hybrid-lexical' today; a future 'hybrid-vector' implements the same seam */
  readonly kind: string;
  search(question: string, options?: SearchOptions): Promise<Citation[]>;
}

export type GroundingReason = 'grounded' | 'no-results' | 'unmatched-entity' | 'below-threshold';

export interface AnswerGrounding {
  /** true when the record does not establish an answer — say so, invent nothing */
  notEstablished: boolean;
  reason: GroundingReason;
  /** exact wording to show when notEstablished */
  message: string;
  citations: Citation[];
  /** exact entities asked about that no citation matched, e.g. "account:…" */
  missingEntities: string[];
}

/** Level of everything that would leave with a retrieval-backed answer:
 *  the question's own level merged with every citation's. A citation with
 *  a missing or unparseable level fails closed at L3 — never silently
 *  dropped from the merge (the gateway must see the highest). */
export function mergedCitationLevel(
  questionLevel: DataLevel,
  citations: Citation[],
): DataLevel {
  const rank: Record<DataLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
  let best: DataLevel = questionLevel;
  for (const c of citations) {
    const raw = c.metadata?.level;
    const level: DataLevel =
      raw === 'L0' || raw === 'L1' || raw === 'L2' || raw === 'L3' ? raw : 'L3';
    if (rank[level] > rank[best]) best = level;
  }
  return best;
}

export const NOT_ESTABLISHED = 'Not established in the available record.';

// ------------------------------------------------------------ tokenising

const STOP = new Set(
  (
    'the a an and or of to in on for with is are was were be by at from as it its this that what when who whom ' +
    'which how why did does do there their they he she we you i me my our your his her not no yes if but so than ' +
    'then into about over under between any all each per via'
  ).split(' '),
);

/** Chinese function bigrams that carry no retrieval signal on their own */
const STOP_BIGRAMS = new Set(['的是', '了的', '是在', '有什', '什么', '怎么', '是否', '请问', '一下', '这个', '那个']);

/**
 * Tokenise mixed Chinese/English text.
 * English: lower-cased words and numbers (exhibit codes keep their hyphen
 * form plus a normalised form, so "C-03" is findable as "c3").
 * Chinese: character bigrams (no dictionary segmenter needed; a phrase
 * query still partially matches reworded text through shared bigrams),
 * single characters for one-character runs.
 */
export function tokenize(text: string): string[] {
  const norm = text.normalize('NFKC').toLowerCase();
  const tokens: string[] = [];
  for (const m of norm.matchAll(/[a-z]{1,4}-\d{1,5}(?:-[a-z])?\b|[a-z]{1,3}-?\d{1,3}\b|[a-z]+(?:[-'][a-z]+)*|\d+(?:[.,]\d+)*/g)) {
    const t = m[0];
    const code = /^([a-z]{1,4})-?(\d+)(?:-([a-z]))?$/.exec(t);
    if (code) {
      tokens.push(t, `${code[1]}${Number(code[2])}${code[3] ?? ''}`);
    } else if (!STOP.has(t)) {
      tokens.push(t.replace(/,/g, ''));
    }
  }
  for (const m of norm.matchAll(/[㐀-鿿]+/g)) {
    const run = m[0];
    if (run.length === 1) tokens.push(run);
    else for (let i = 0; i + 1 < run.length; i++) {
      const bigram = run.slice(i, i + 2);
      if (!STOP_BIGRAMS.has(bigram)) tokens.push(bigram);
    }
  }
  return tokens;
}

/**
 * Small arbitration synonym expansion (brief 57 §5.1), applied to the
 * query only and at low weight: it widens recall across wording and
 * language, it never creates an exact-entity match.
 */
const EXPANSIONS: Record<string, string[]> = {
  account: ['bank', 'details', 'beneficiary', '收款', '账户'],
  bank: ['account', 'beneficiary', '银行'],
  beneficiary: ['account', 'bank', '收款'],
  payment: ['paid', '付款', '支付'],
  paid: ['payment', '付款'],
  change: ['changed', 'amended', '变更'],
  changed: ['change', 'amended', '变更'],
  first: ['earliest', '首次', '最早'],
  earliest: ['first', '首次'],
  notified: ['notice', 'informed', '通知'],
  notice: ['notified', '通知'],
  invoice: ['发票'],
  contract: ['agreement', '合同'],
  agreement: ['contract', '协议'],
  hearing: ['庭审', '听证'],
  witness: ['证人'],
  账户: ['account', 'bank', 'beneficiary', '收款'],
  收款: ['beneficiary', 'account', '账户'],
  银行: ['bank', 'account'],
  变更: ['change', 'changed', 'amended'],
  付款: ['payment', 'paid', '支付'],
  支付: ['payment', '付款'],
  首次: ['first', 'earliest'],
  通知: ['notice', 'notified'],
  发票: ['invoice'],
  合同: ['contract', 'agreement'],
  证人: ['witness'],
};

// ------------------------------------------------------- entity extraction

export type EntityKind = 'account' | 'date' | 'amount' | 'exhibit' | 'name' | 'phrase';

export interface Entity {
  kind: EntityKind;
  /** normalised value, comparable across formats */
  value: string;
  /** as written in the source text */
  raw: string;
  index: number;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const isoDate = (y: number, m: number, d: number): string | null => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${y}-${pad(m)}-${pad(d)}`;
};

const CURRENCIES: Record<string, string> = {
  '£': 'GBP', gbp: 'GBP', '英镑': 'GBP',
  $: 'USD', usd: 'USD', '美元': 'USD',
  '€': 'EUR', eur: 'EUR', '欧元': 'EUR',
  '¥': 'CNY', cny: 'CNY', rmb: 'CNY', '元': 'CNY', '人民币': 'CNY',
  hkd: 'HKD', '港币': 'HKD', sgd: 'SGD',
};

const amountValue = (currency: string, num: string, multiplier = 1): string => {
  const n = Number(num.replace(/,/g, '')) * multiplier;
  return `${currency}:${Number.isInteger(n) ? n : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`;
};

/**
 * Extract the exact-match entities arbitration questions turn on.
 * Values are normalised so the same fact written differently still
 * matches exactly; raw + index let snippets centre on the original.
 */
// fullwidth forms (ＧＢＰ １，２５０ / Ｃ－３ / ２０２５年) fold 1:1 to ASCII
// so indices still align with the original text for raw/snippet use.
const foldFullwidth = (s: string): string =>
  s.replace(/[\u3000\uff01-\uff5e\uffe0\uffe1\uffe5\uffe6]/g, (c) => {
    const code = c.charCodeAt(0);
    if (code === 0x3000) return ' ';
    if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0);
    return { '\uffe0': '\u00a2', '\uffe1': '\u00a3', '\uffe5': '\u00a5', '\uffe6': '\u20a9' }[c] ?? c;
  });

export function extractEntities(original: string): Entity[] {
  const text = foldFullwidth(original);
  const out: Entity[] = [];
  const seen = new Set<string>();
  const push = (kind: EntityKind, value: string, raw: string, index: number) => {
    const key = `${kind}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, value, raw: original.slice(index, index + raw.length), index });
  };

  // IBAN (spaced or compact)
  for (const m of text.matchAll(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g)) {
    const value = m[0].replace(/ /g, '');
    if (value.length >= 15 && value.length <= 34) push('account', value, m[0], m.index);
  }
  // account numbers: long digit runs (grouped or compact). Shorter runs
  // only count with account wording nearby, so dates/amounts stay out.
  for (const m of text.matchAll(/\b\d(?:[ -]?\d){5,24}\b/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(m[0])) continue; // ISO date, handled below
    const near = text.slice(Math.max(0, m.index - 28), m.index + m[0].length + 12).toLowerCase();
    const accountContext = /account|sort code|账号|帐号|账户|收款/.test(near);
    if (digits.length >= 9 || (digits.length >= 6 && accountContext)) {
      push('account', digits, m[0], m.index);
    }
  }

  // dates: ISO, 14 Feb 2025, February 14, 2025, 2025年2月14日, 2025/2/14
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    const v = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (v) push('date', v, m[0], m.index);
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?\s+(\d{4})\b/g)) {
    const month = MONTHS[(m[2] ?? '').toLowerCase()];
    const v = month ? isoDate(Number(m[3]), month, Number(m[1])) : null;
    if (v) push('date', v, m[0], m.index);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    const month = MONTHS[(m[1] ?? '').toLowerCase()];
    const v = month ? isoDate(Number(m[3]), month, Number(m[2])) : null;
    if (v) push('date', v, m[0], m.index);
  }
  for (const m of text.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
    const v = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (v) push('date', v, m[0], m.index);
  }
  for (const m of text.matchAll(/\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b/g)) {
    const v = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (v) push('date', v, m[0], m.index);
  }
  // dd/mm/yyyy (tribunal/UK order; never mm/dd)
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) {
    const v = isoDate(Number(m[3]), Number(m[2]), Number(m[1]));
    if (v) push('date', v, m[0], m.index);
  }

  // amounts with an explicit currency (bare numbers are not amounts)
  for (const m of text.matchAll(/(£|\$|€|¥|\b(?:GBP|USD|EUR|CNY|RMB|HKD|SGD)\b)\s?(\d[\d,]{0,24}(?:\.\d{1,6})?)/gi)) {
    const cur = CURRENCIES[(m[1] ?? '').toLowerCase()] ?? CURRENCIES[m[1] ?? ''];
    if (cur && m[2]) push('amount', amountValue(cur, m[2]), m[0], m.index);
  }
  for (const m of text.matchAll(/(\d[\d,]{0,24}(?:\.\d{1,6})?)\s*(万|亿)?\s*(英镑|美元|欧元|人民币|港币|元)/g)) {
    const cur = CURRENCIES[m[3] ?? ''];
    const mult = m[2] === '万' ? 10_000 : m[2] === '亿' ? 100_000_000 : 1;
    if (cur && m[1]) push('amount', amountValue(cur, m[1], mult), m[0], m.index);
  }
  for (const m of text.matchAll(/(\d[\d,]{0,24}(?:\.\d{1,6})?)\s*(GBP|USD|EUR|CNY|RMB|HKD|SGD)\b/g)) {
    const cur = CURRENCIES[(m[2] ?? '').toLowerCase()];
    if (cur && m[1]) push('amount', amountValue(cur, m[1]), m[0], m.index);
  }

  // exhibit / document codes: C-03 / C3 / Exhibit C-3 all normalise to
  // C3; invoice-style codes too (INV-1041, PO-2201, and INV-1041-R is a
  // different document from INV-1041 — the suffix is part of the code)
  for (const m of text.matchAll(/\b([A-Za-z]{1,4})-(\d{1,5})(?:-([A-Za-z]))?\b/g)) {
    push('exhibit', `${(m[1] ?? '').toUpperCase()}${Number(m[2])}${(m[3] ?? '').toUpperCase()}`, m[0], m.index);
  }
  for (const m of text.matchAll(/\bexhibit\s+([A-Za-z]{1,2})-?(\d{1,3})\b/gi)) {
    push('exhibit', `${(m[1] ?? '').toUpperCase()}${Number(m[2])}`, m[0], m.index);
  }
  for (const m of text.matchAll(/\b([A-Z])(\d{1,3})\b/g)) {
    if (m[1] === 'L' && Number(m[2]) <= 3) continue; // classification, not an exhibit
    push('exhibit', `${m[1]}${Number(m[2])}`, m[0], m.index);
  }

  // quoted wording — the exact phrase is the point of the question
  for (const m of text.matchAll(/["“「『]([^"”」』]{2,80})["”」』]/g)) {
    const phrase = (m[1] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (phrase) push('phrase', phrase, m[0], m.index);
  }

  // person / organisation names: capitalised sequences (Aldermere
  // Components Ltd, Dr Miriam Hart, Vostrel Automation GmbH)
  for (const m of text.matchAll(
    /\b(?:[A-Z][a-z]+|[A-Z]{2,})(?:\s+(?:[A-Z][a-z]+|[A-Z]{2,}|Ltd|GmbH|LLP|LLC|plc|Inc\.?|Co\.?))+\b/g,
  )) {
    let raw = m[0].trim();
    let index = m.index;
    // "Did Miriam Hart verify…" — the sentence-initial verb is not part
    // of the name; strip leading function words, keep the rest
    const lead = /^(?:Did|Does|Do|When|What|Who|Whom|Which|How|Why|The|This|That|Is|Are|Was|Were|In|On|At|To|From)\s+/.exec(raw);
    if (lead && raw.slice(lead[0].length).includes(' ')) {
      index += lead[0].length;
      raw = raw.slice(lead[0].length);
    }
    if (!raw.includes(' ')) continue;
    push('name', raw.toLowerCase().replace(/\s+/g, ' '), raw, index);
  }

  return out;
}

const ENTITY_WEIGHT: Record<EntityKind, number> = {
  account: 14,
  date: 9,
  amount: 9,
  exhibit: 9,
  phrase: 8,
  name: 6,
};

// ----------------------------------------------------------------- chunks

interface Chunk {
  doc: RetrievalDoc;
  text: string;
  locator: CitationLocator;
  tf: Map<string, number>;
  length: number;
  entities: Entity[];
  fieldWeight: number;
}

/** chronology/timetable fields carry the facts; weight them over prose */
const FIELD_WEIGHTS: Record<string, number> = {
  date: 2.4, due: 2.4, amount: 2.4,
  party: 2.0, parties: 2.0, from: 2.0, to: 2.0, sender: 2.0, recipient: 2.0,
  exhibit: 2.0, account: 2.4,
  event: 1.8, title: 1.8, description: 1.8, status: 1.6,
};

/** a value that is only wikilinks points at evidence; it is not evidence */
const LINK_ONLY = /^(\[\[[^\]]+\]\][\s·,;]*)+$/;

function fieldWeight(doc: RetrievalDoc, field: string, value: string): number {
  // 2026-12-22 (kimi26): `source: [[C-4 …]]` fragments were 40/178 of
  // eval top5 passages. Pointer fields rank below prose; the row's
  // fact fields (date/party/status) still carry the row.
  if (field.toLowerCase() === 'source' || LINK_ONLY.test(value.trim())) return 0.5;
  const base = FIELD_WEIGHTS[field.toLowerCase()] ?? 1.4;
  const structured = doc.kind === 'chronology' || doc.kind === 'timetable';
  return structured ? base : Math.min(base, 1.5);
}

/** split one markdown table row line into trimmed cells, or null */
function tableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const cells = trimmed.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  return cells.length >= 2 ? cells : null;
}

const isTableSeparator = (cells: string[]): boolean =>
  cells.every((c) => /^:?-{2,}:?$/.test(c));

/** header labels ride on the row: "Item: Total principal | Amount: GBP 500,000" */
function rowText(header: string[] | null, cells: string[]): string {
  return cells
    .map((cell, i) => {
      const label = header?.[i];
      return label && label !== cell && cell ? `${label}: ${cell}` : cell;
    })
    .filter(Boolean)
    .join(' | ');
}

function chunkDoc(doc: RetrievalDoc): Chunk[] {
  const chunks: Chunk[] = [];
  const add = (
    text: string, locator: CitationLocator, weight = 1, indexText?: string, indexOffset?: number,
  ) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    // field chunks display the whole row but only the field's own value
    // is searchable — the label must not match a question about "either
    // party", and a neighbouring field must not lend its terms/entities
    const indexed = (indexText ?? clean).replace(/\s+/g, ' ').trim();
    const offset = indexOffset ?? Math.max(clean.indexOf(indexed), 0);
    const tokens = tokenize(indexed);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    chunks.push({
      doc, text: clean, locator, tf,
      length: Math.max(tokens.length, 1),
      entities: extractEntities(indexed).map((e) => ({ ...e, index: e.index + offset })),
      fieldWeight: weight,
    });
  };

  // 2026-12-22 (kimi26): a field passage carries its whole row
  // (date · party · status · source), indexed by its own value only.
  // Lone `source: [[…]]` fragments filled 40/178 eval top5 slots and
  // told the model nothing; the row does.
  const fieldEntries = Object.entries(doc.fields ?? {}).filter(
    ([, value]) => value !== null && value !== undefined && value !== '',
  );
  const shownOf = (value: string | number | string[]): string =>
    Array.isArray(value) ? value.join(', ') : String(value);
  const row = fieldEntries
    .map(([field, value]) => `${field}: ${shownOf(value as string | number | string[])}`)
    .join(' · ');
  for (const [field, value] of fieldEntries) {
    const shown = shownOf(value as string | number | string[]);
    const segmentAt = row.indexOf(`${field}: ${shown}`);
    add(
      row, { kind: 'field', field }, fieldWeight(doc, field, shown), shown,
      segmentAt >= 0 ? segmentAt + field.length + 2 : undefined,
    );
  }

  const sections: RetrievalSection[] =
    doc.sections ?? (doc.text ? [{ text: doc.text }] : []);
  interface Block { text: string; paragraph: number; anchor?: string }
  const blocks: Block[] = [];
  let paragraph = 0;
  let line = 0;
  for (const section of sections) {
    const rawBlocks = section.text.split(/\n\s*\n/).filter((b) => b.trim());
    if (!rawBlocks.length) {
      // span-only section (table header): advance ¶, emit nothing
      paragraph += section.paragraphs ?? 0;
      continue;
    }
    rawBlocks.forEach((block, blockIndex) => {
      const blockLines = block.split('\n').filter((l) => l.trim());
      paragraph += 1;
      const at = paragraph;
      if (blockIndex === 0 && (section.paragraphs ?? 1) > 1) {
        paragraph += (section.paragraphs ?? 1) - 1;
      }
      // markdown table: each data row is one passage with its header
      // labels, never a lone cell ("Amount", "Total principal")
      const rows = blockLines.map(tableCells);
      if (rows.length > 1 && rows.every((r) => r !== null)) {
        const header = rows[0] ?? null;
        rows.forEach((cells, i) => {
          line += 1;
          if (i === 0 || !cells || isTableSeparator(cells)) return;
          add(rowText(header, cells), {
            kind: 'line', line, paragraph: at, anchor: section.anchor,
          });
        });
        return;
      }
      // a multi-line block (email header) cites by line;
      // ordinary prose cites by paragraph
      if (blockLines.length > 1 && blockLines.every((l) => l.length <= 160)) {
        for (const l of blockLines) {
          line += 1;
          add(l, { kind: 'line', line, paragraph: at, anchor: section.anchor });
        }
      } else {
        line += blockLines.length;
        blocks.push({ text: block, paragraph: at, anchor: section.anchor });
      }
    });
  }
  // adjacent short paragraphs under one heading merge into a single
  // answer-bearing passage (index entries, chronology body lines);
  // the merged passage cites the first ¶ it spans
  const SHORT = 160;
  const TARGET = 140;
  for (let i = 0; i < blocks.length;) {
    const group = [blocks[i]!];
    let length = group[0]!.text.replace(/\s+/g, ' ').trim().length;
    while (
      length < TARGET && group.length < 3 && i + group.length < blocks.length
    ) {
      const next = blocks[i + group.length]!;
      const nextLength = next.text.replace(/\s+/g, ' ').trim().length;
      if (next.anchor !== group[0]!.anchor || nextLength >= SHORT) break;
      if (group[0]!.text.replace(/\s+/g, ' ').trim().length >= SHORT) break;
      group.push(next);
      length += nextLength + 1;
    }
    const mergedText = group.map((b) => b.text).join('\n');
    const navFooter =
      (group[0]!.anchor && /^related$/i.test(group[0]!.anchor.trim())) ||
      /^\s*back to\b/i.test(mergedText);
    add(
      mergedText,
      { kind: 'paragraph', paragraph: group[0]!.paragraph, anchor: group[0]!.anchor },
      navFooter ? 0.15 : 1,
    );
    i += group.length;
  }
  return chunks;
}

function snippetAround(text: string, at: number, span = 150): string {
  if (text.length <= span * 2 + 40) return text;
  let start = Math.max(0, Math.min(at - span, text.length - span * 2));
  let end = Math.min(text.length, start + span * 2);
  // snap to word boundaries so excerpts never begin or end mid-word ("l pay each invo")
  if (start > 0 && /[A-Za-z0-9]/.test(text[start] ?? '') && /[A-Za-z0-9]/.test(text[start - 1] ?? '')) {
    const nextSpace = text.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < end - 20) start = nextSpace + 1;
  }
  if (end < text.length && /[A-Za-z0-9]/.test(text[end - 1] ?? '') && /[A-Za-z0-9]/.test(text[end] ?? '')) {
    const prevSpace = text.lastIndexOf(' ', end);
    if (prevSpace > start + 20) end = prevSpace;
  }
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

// ------------------------------------------------------------- retriever

const TITLE_WEIGHT = 3;
const EXPANSION_WEIGHT = 0.45;
const FIRST_INTENT = /\b(first|earliest)\b|首次|最早|第一次/;

export class HybridRetriever implements Retriever {
  readonly kind = 'hybrid-lexical';
  private chunks: Chunk[] = [];
  private docs: RetrievalDoc[] = [];
  private idf = new Map<string, number>();
  private avgLength = 1;
  private titleTf = new Map<string, Map<string, number>>();
  private titleEntities = new Map<string, Entity[]>();

  constructor(docs: RetrievalDoc[] = []) {
    this.setDocuments(docs);
  }

  /** (re)build the in-memory index; call when the vault changes */
  setDocuments(docs: RetrievalDoc[]): void {
    this.docs = docs;
    this.chunks = docs.flatMap(chunkDoc);
    const df = new Map<string, number>();
    for (const chunk of this.chunks) {
      for (const term of chunk.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    }
    const n = Math.max(this.chunks.length, 1);
    this.idf = new Map(
      [...df].map(([term, count]) => [term, Math.log(1 + (n - count + 0.5) / (count + 0.5))]),
    );
    this.avgLength = this.chunks.length
      ? this.chunks.reduce((sum, c) => sum + c.length, 0) / this.chunks.length
      : 1;
    this.titleTf = new Map();
    this.titleEntities = new Map();
    for (const doc of docs) {
      const tf = new Map<string, number>();
      for (const t of tokenize(doc.title)) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.titleTf.set(doc.id, tf);
      this.titleEntities.set(doc.id, extractEntities(doc.title));
    }
  }

  get documentCount(): number {
    return this.docs.length;
  }

  async search(question: string, options: SearchOptions = {}): Promise<Citation[]> {
    return this.searchSync(question, options);
  }

  searchSync(question: string, options: SearchOptions = {}): Citation[] {
    return this.searchDetailed(question, options).citations;
  }

  /** wave11: candidates the limit/maxPerDoc/dedupe left out are counted,
   *  so a subset never passes itself off as the whole record */
  searchDetailed(
    question: string,
    options: SearchOptions = {},
  ): { citations: Citation[]; omitted: number; matched: number } {
    const limit = Math.max(1, options.limit ?? 5);
    const minMatched = options.minMatchedTerms;
    const maxPerDoc = Math.max(1, options.maxPerDoc ?? 2);
    const minScore = options.minScore ?? 0;

    const queryTokens = [...new Set(tokenize(question))];
    const queryEntities = extractEntities(question);
    if (!queryTokens.length && !queryEntities.length) return { citations: [], omitted: 0, matched: 0 };

    // query term weights: asked terms 1, synonym expansions lower
    const weights = new Map<string, number>();
    for (const t of queryTokens) weights.set(t, 1);
    for (const t of queryTokens) {
      for (const syn of EXPANSIONS[t] ?? []) {
        for (const st of tokenize(syn)) {
          if (!weights.has(st)) weights.set(st, EXPANSION_WEIGHT);
        }
      }
    }

    const requiredMatches = minMatched ?? (queryTokens.length >= 4 ? 2 : 1);
    const coverageOk = (matched: string[], entityScore: number): boolean => {
      if (entityScore > 0) return true;
      return new Set(matched).size >= requiredMatches;
    };

    const k1 = 1.2;
    const b = 0.75;
    const bm25 = (tf: Map<string, number>, length: number, matched: string[]): number => {
      let score = 0;
      for (const [term, weight] of weights) {
        const freq = tf.get(term);
        if (!freq) continue;
        matched.push(term);
        const idf = this.idf.get(term) ?? Math.log(1 + this.chunks.length);
        score += weight * idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * length) / this.avgLength)));
      }
      return score;
    };

    const entityHits = (
      entities: Entity[],
      text = '',
    ): { score: number; phrase: number; matched: string[]; at: number } => {
      let score = 0;
      let phrase = 0;
      let at = -1;
      const matched: string[] = [];
      const lower = text.toLowerCase();
      for (const q of queryEntities) {
        const hit = entities.find((e) => e.kind === q.kind && e.value === q.value);
        // quoted wording / names match verbatim even when the original
        // does not itself quote or capitalise them the same way
        const verbatim =
          !hit && (q.kind === 'phrase' || q.kind === 'name') ? lower.indexOf(q.value) : -1;
        if (!hit && verbatim === -1) continue;
        score += ENTITY_WEIGHT[q.kind];
        if (q.kind === 'phrase') phrase += ENTITY_WEIGHT[q.kind];
        matched.push(`${q.kind}:${q.value}`);
        const index = hit ? hit.index : verbatim;
        if (at === -1 || index < at) at = index;
      }
      return { score, phrase, matched, at };
    };

    interface Candidate extends Citation { dateKey: string }
    const candidates: Candidate[] = [];
    const docDate = (doc: RetrievalDoc): string => {
      const field = doc.fields?.date ?? doc.fields?.due;
      if (typeof field === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(field)) return field;
      return extractEntities(doc.title).find((e) => e.kind === 'date')?.value ?? '9999-12-31';
    };

    const titleScoreOf = (doc: RetrievalDoc): { score: number; matched: string[]; entities: string[] } => {
      const matched: string[] = [];
      const tf = this.titleTf.get(doc.id) ?? new Map<string, number>();
      const score = bm25(tf, Math.max([...tf.values()].reduce((a, c) => a + c, 0), 1), matched) * TITLE_WEIGHT;
      const ent = entityHits(this.titleEntities.get(doc.id) ?? [], doc.title);
      // an exhibit/date named in the title IS that document; the same
      // entity merely referenced in another row's source field is not
      return { score: score + ent.score * 1.6, matched, entities: ent.matched };
    };

    for (const chunk of this.chunks) {
      const matchedTerms: string[] = [];
      const body = bm25(chunk.tf, chunk.length, matchedTerms);
      const ent = entityHits(chunk.entities, chunk.text);
      if (body <= 0 && ent.score <= 0) continue;
      const title = titleScoreOf(chunk.doc);
      if (!coverageOk([...matchedTerms, ...title.matched], ent.score + (title.entities.length ? 1 : 0))) continue;
      const breakdown: ScoreBreakdown = {
        bm25: body,
        title: title.score,
        entity: ent.score,
        phrase: ent.phrase,
        fieldWeight: chunk.fieldWeight,
      };
      // demoted navigation footers and pointer fields (fieldWeight < 1) must not
      // outrank substantive clauses via unscaled entity hits
      const score = body * chunk.fieldWeight + ent.score * Math.min(chunk.fieldWeight, 1) + title.score;
      if (score <= minScore) continue;
      const lower = chunk.text.toLowerCase();
      let at = ent.at;
      if (at === -1) {
        for (const term of matchedTerms) {
          const i = lower.indexOf(term);
          if (i !== -1 && (at === -1 || i < at)) at = i;
        }
      }
      candidates.push({
        docId: chunk.doc.id,
        title: chunk.doc.title,
        kind: chunk.doc.kind,
        snippet: snippetAround(chunk.text, Math.max(at, 0)),
        locator: chunk.locator,
        score,
        breakdown,
        matchedTerms: [...new Set([...matchedTerms, ...title.matched])],
        matchedEntities: [...new Set([...ent.matched, ...title.entities])],
        metadata: chunk.doc.metadata,
        dateKey: docDate(chunk.doc),
      });
    }

    // title-only hits (exhibit named in the question, body silent)
    const citedDocs = new Set(candidates.map((c) => c.docId));
    for (const doc of this.docs) {
      if (citedDocs.has(doc.id)) continue;
      const title = titleScoreOf(doc);
      if (title.score <= minScore) continue;
      if (!coverageOk(title.matched, title.entities.length ? 1 : 0)) continue;
      candidates.push({
        docId: doc.id,
        title: doc.title,
        kind: doc.kind,
        snippet: doc.title,
        locator: { kind: 'title' },
        score: title.score,
        breakdown: { bm25: 0, title: title.score, entity: 0, phrase: 0, fieldWeight: 1 },
        matchedTerms: title.matched,
        matchedEntities: title.entities,
        metadata: doc.metadata,
        dateKey: docDate(doc),
      });
    }

    const firstIntent = FIRST_INTENT.test(question.toLowerCase());
    candidates.sort(
      (a, b2) =>
        b2.score - a.score ||
        (firstIntent ? a.dateKey.localeCompare(b2.dateKey) : 0) ||
        a.title.localeCompare(b2.title),
    );

    // best passage per document first, then fill — one long exhibit
    // must not crowd out every other source (same rule as ai.retrieve)
    const picked: Candidate[] = [];
    const perDoc = new Map<string, number>();
    const seenText = new Map<string, Candidate>();
    const levelRank = (c: Candidate) => {
      const raw = c.metadata?.level;
      return raw === 'L0' ? 0 : raw === 'L1' ? 1 : raw === 'L2' ? 2 : 3;
    };
    const take = (c: Candidate, cap: number): boolean => {
      const key = c.snippet.toLowerCase().replace(/\s+/g, ' ');
      const seen = options.dedupe !== false ? seenText.get(key) : undefined;
      if (seen) {
        // wave6: identical text at a higher level must not dedupe
        // away — the surviving citation carries the highest level
        if (levelRank(c) > levelRank(seen)) {
          const at = picked.indexOf(seen);
          if (at >= 0) picked[at] = c;
          seenText.set(key, c);
        }
        return false;
      }
      if (picked.length >= limit) return false;
      if ((perDoc.get(c.docId) ?? 0) >= cap) return false;
      seenText.set(key, c);
      perDoc.set(c.docId, (perDoc.get(c.docId) ?? 0) + 1);
      picked.push(c);
      return true;
    };
    // 2026-12-22 (kimi26): prose floor — field/title fragments must
    // not crowd every answer-bearing paragraph out of the top5.
    // Reserve slots for the best prose passages first (only ones
    // scoring within reach of the top hit, so a barely-matching
    // paragraph never displaces a strong field fact).
    const proseFloor = limit >= 5 ? 2 : limit >= 3 ? 1 : 0;
    const topScore = candidates[0]?.score ?? 0;
    let proseTaken = 0;
    for (const c of candidates) {
      if (proseTaken >= proseFloor) break;
      if (c.locator.kind !== 'paragraph' && c.locator.kind !== 'line') continue;
      if (c.score < topScore * 0.2) continue;
      if (take(c, 1)) proseTaken += 1;
    }
    for (const c of candidates) {
      if (!picked.includes(c)) take(c, 1);
    }
    for (const c of candidates) {
      if (!picked.includes(c)) take(c, maxPerDoc);
    }
    const citations = picked
      .sort((a, b2) => b2.score - a.score || (firstIntent ? a.dateKey.localeCompare(b2.dateKey) : 0))
      .map(({ dateKey: _dateKey, ...citation }) => citation);
    return { citations, omitted: candidates.length - citations.length, matched: candidates.length };
  }
}

// -------------------------------------------------------------- grounding

/**
 * Decide whether retrieved citations actually establish an answer.
 * No citations, only sub-threshold citations, or an exact entity in the
 * question (account/date/amount/exhibit) that no citation matched all
 * mean: Not established in the available record. The caller must show
 * that wording instead of generating around the gap.
 */
export function answerGrounding(
  question: string,
  results: Citation[],
  options: { minScore?: number } = {},
): AnswerGrounding {
  const minScore = options.minScore ?? 0;
  const usable = results.filter((r) => r.score > minScore);
  if (!results.length) {
    return { notEstablished: true, reason: 'no-results', message: NOT_ESTABLISHED, citations: [], missingEntities: [] };
  }
  if (!usable.length) {
    return { notEstablished: true, reason: 'below-threshold', message: NOT_ESTABLISHED, citations: [], missingEntities: [] };
  }
  const matched = new Set(usable.flatMap((r) => r.matchedEntities));
  const missingEntities = extractEntities(question)
    .filter((e) => e.kind === 'account' || e.kind === 'date' || e.kind === 'amount' || e.kind === 'exhibit')
    .map((e) => `${e.kind}:${e.value}`)
    .filter((key) => !matched.has(key));
  if (missingEntities.length) {
    return {
      notEstablished: true,
      reason: 'unmatched-entity',
      message: NOT_ESTABLISHED,
      citations: usable,
      missingEntities: [...new Set(missingEntities)],
    };
  }
  return { notEstablished: false, reason: 'grounded', message: '', citations: usable, missingEntities: [] };
}

// -------------------------------------------------------- vault adapter

const RETRIEVAL_LEVEL_RANK: Record<DataLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

/**
 * Clean prose text for retrieval sections, preserving inline [[pageLink]]
 * labels when the linked target is live, readable, and no higher-classified
 * than the host page (so sentences never lose linked exhibit/party names
 * while concealment boundaries remain strict).
 */
function sectionNodeText(
  node: DocNode | undefined,
  state: WorkspaceState,
  hostLevel: DataLevel,
  unreadable: ReadonlySet<string>,
): string {
  if (!node) return '';
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    if (n.text) parts.push(n.text);
    if (n.type === 'pageLink') {
      const id = typeof n.attrs?.id === 'string' ? n.attrs.id : null;
      const alias = typeof n.attrs?.alias === 'string' ? n.attrs.alias.trim() : '';
      if (id) {
        const target = state.pages[id];
        if (
          target &&
          !target.encrypted &&
          target.trashedAt === null &&
          target.archivedAt === null &&
          !unreadable.has(id) &&
          RETRIEVAL_LEVEL_RANK[effectiveLevel(target, state)] <= RETRIEVAL_LEVEL_RANK[hostLevel]
        ) {
          const shown = alias || displayTitle(target);
          if (shown) parts.push(shown);
        }
      } else {
        const label = alias || String(n.attrs?.label ?? n.attrs?.target ?? '').trim();
        if (label) parts.push(label);
      }
      return;
    }
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') parts.push('\n');
    n.content?.forEach(walk);
  };
  walk(node);
  return plainText(parts.join('')).replace(/\n{3,}/g, '\n\n').trim();
}

function docSections(
  doc: DocNode | undefined,
  state: WorkspaceState,
  hostLevel: DataLevel,
  unreadable: ReadonlySet<string>,
): RetrievalSection[] {
  const sections: RetrievalSection[] = [];
  let heading = '';
  const textOf = (n: DocNode) => sectionNodeText(n, state, hostLevel, unreadable);
  // paragraphs a cell spans, as the old per-cell walk counted them
  const cellParagraphs = (node: DocNode): number => {
    let count = 0;
    const visit = (n: DocNode) => {
      if ((n.type === 'paragraph' || n.type === 'listItem') && (textOf(n).trim() || docText(n).trim())) count += 1;
      else n.content?.forEach(visit);
    };
    visit(node);
    return count;
  };
  const walk = (node: DocNode) => {
    if (node.type === 'heading') {
      heading = textOf(node).trim();
      return;
    }
    // 2026-12-22 (kimi26): a table row is one passage with its header
    // labels — cells cited alone ("Amount") are not answer-bearing.
    // The header row emits no passage of its own; its span still
    // advances ¶ so later paragraphs keep their numbers.
    if (node.type === 'table' || node.type === 'tableRow') {
      const rows = node.type === 'table'
        ? (node.content ?? []).filter((n) => n.type === 'tableRow')
        : [node];
      let header: string[] | null = null;
      for (const rowNode of rows) {
        const cells = rowNode.content ?? [];
        const texts = cells.map((c) => textOf(c).replace(/\s+/g, ' ').trim());
        const span = cells.reduce((sum, c) => sum + cellParagraphs(c), 0);
        const isHeader = cells.length > 0 && cells.every((c) => c.type === 'tableHeader');
        if (isHeader) {
          header = texts;
          sections.push({ anchor: heading || undefined, text: '', paragraphs: span });
          continue;
        }
        const text = rowText(header, texts);
        if (text) sections.push({ anchor: heading || undefined, text, paragraphs: Math.max(span, 1) });
        else if (span) sections.push({ anchor: heading || undefined, text: '', paragraphs: span });
      }
      return;
    }
    if (node.type === 'paragraph' || node.type === 'listItem') {
      const text = textOf(node).replace(/\s+/g, ' ').trim();
      if (text) sections.push({ anchor: heading || undefined, text });
      return;
    }
    // parity with ai.retrieve (wave5): attr-only nodes (bookmark/image/
    // attachment/math) are retrievable sections too, at the page's level
    const attrText = docAttrText(node).replace(/\s+/g, ' ').trim();
    if (attrText && !node.content?.length) {
      sections.push({ anchor: heading || node.type, text: attrText });
      return;
    }
    node.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return sections;
}

/**
 * Adapt the vault to retrieval documents: chronology/timetable rows
 * become structured docs whose fields are weighted, other pages become
 * prose with heading anchors. Classification is always present in
 * metadata — effectiveLevel/pageIsSynthetic by default, so a caller
 * reading metadata.level never gets undefined (which the gateway would
 * treat as L3, but only if the caller remembers to ask). `classify`
 * may add fields or raise the level; it cannot downgrade the level
 * or forge synthetic (wave7).
 */
export function docsFromWorkspace(
  state: WorkspaceState,
  classify?: (page: PageMeta) => Record<string, unknown>,
  unreadable: ReadonlySet<string> = new Set(),
): RetrievalDoc[] {
  const pages = livePages(state);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out: RetrievalDoc[] = [];
  for (const page of pages) {
    if (page.kind === 'canvas') continue;
    // wave27: same encrypted-page rule as retrieve() — the index must
    // not hold what assistant search and every export withhold.
    // P1-2 (2026-12-21 kimi26): unreadable pages keep a retained doc
    // in state after external corruption; the index must not hold
    // that either, whatever level its frontmatter claims.
    if (page.encrypted || unreadable.has(page.id)) continue;
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    const parentTitle = parent ? displayTitle(parent).toLowerCase() : '';
    const kind =
      parentTitle === 'chronology' ? 'chronology'
      : parentTitle === 'timetable' ? 'timetable'
      : page.kind;
    const fields: RetrievalDoc['fields'] = {};
    for (const [key, value] of Object.entries(page.properties)) {
      // S7 (0432 D2c/U1): stamp keys never index under any case, and
      // property wording is final-view — deleted revision wording in
      // a property must not revive as a retrieval passage
      if (value === null || value === '' || value === false || /^(classification|synthetic)$/i.test(key))
        continue;
      const raw =
        typeof value === 'string' || Array.isArray(value)
          ? propLabel(page, parent, key) || (Array.isArray(value) ? value.join(', ') : value)
          : typeof value === 'number'
            ? value
            : String(value);
      fields[key] = typeof raw === 'string' ? plainText(raw) : raw;
    }
    const ownLevel = effectiveLevel(page, state);
    out.push({
      id: page.id,
      title: displayTitle(page),
      kind,
      sections: docSections(state.docs[page.id], state, ownLevel, unreadable),
      fields,
      metadata: (() => {
        const extra = classify?.(page) ?? {};
        const metadata: Record<string, unknown> = {
          parentTitle: parent ? displayTitle(parent) : undefined,
          ...extra,
        };
        // wave7: classify may add fields or RAISE the level, never
        // downgrade it or forge synthetic — those two are the egress
        // verdict, and a callback returning L0/true for an L3 page
        // used to launder it straight past the gateway
        const own = effectiveLevel(page, state);
        const claimed = extra.level;
        const rank: Record<string, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
        metadata.level =
          typeof claimed === 'string' && claimed.toUpperCase() in rank && rank[claimed.toUpperCase()]! > rank[own]!
            ? claimed.toUpperCase()
            : own;
        metadata.synthetic = pageIsSynthetic(page) && extra.synthetic !== false;
        return metadata;
      })(),
    });
  }
  return out;
}
