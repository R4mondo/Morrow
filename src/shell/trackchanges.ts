// Word-style track changes for the Whoop Whoop shell — pure logic layer.
//
// A revision lives inside the document text itself as lightweight markup
// (CriticMarkup-inspired), so it survives in the vault .md / DocNode text
// without a sidecar file and can be diffed, searched and exported as-is:
//
//   {--[id=r1;author=AI%20(Demo);ts=2026-12-16T15%3A49%3A00.000Z;src=ai]Vostrel--}
//   {++[id=r1;author=AI%20(Demo);ts=...;src=ai]An email purporting to be from Vostrel++}
//
// - `{--deleted--}` is a deletion, `{++inserted++}` an insertion. The
//   bracketed metadata is optional; hand-written `{--foo--}` parses too
//   (it gets a positional synthetic id, author unknown).
// - A deletion immediately followed by an insertion carrying the SAME id
//   is one "replace" revision — one Accept/Reject decision, the way an
//   arbitrator treats an AI wording suggestion. Adjacent revisions with
//   different ids stay separate decisions.
// - Metadata values are encodeURIComponent'd; keys: id, author, ts
//   (ISO 8601), src ('ai' | 'user'), note (the AI's rationale, shown in
//   the revision bar).
// - Escapes: `\{`, `\}` and `\\` are literal characters. The serializer
//   only escapes where the literal text would otherwise be misparsed
//   (`{--`, `{++`, `--}`, `++}`, a backslash before one of those), so
//   ordinary prose stays readable in the raw file. The price of the
//   syntax: in a document that contains revisions, a hand-typed `\{`
//   reads back as `{`. A document with NO revisions is never rewritten —
//   plainText/acceptAll return it byte-for-byte.
// - Nesting is not supported: inside a revision, only its own closing
//   delimiter ends it; any inner markup is literal text of that revision.
//   Generated revisions escape their content, so they always round-trip.
//   But plainText 'final' — the export/AI/search read path — recursively
//   strips UNESCAPED nested deletion markers inside a kept insertion, so
//   hand-written/pasted/imported nesting cannot leak deleted wording to
//   consumers; escaped generated content is untouched.
// - An unclosed opener (`{--abc` with no `--}`) and an empty revision
//   (`{----}`) are plain literal text, never a revision — a malformed
//   marker must not swallow the rest of a draft award in the editor.
//   plainText 'final' still fails closed on them: an unclosed deletion
//   withholds the rest of the text from consumers, empty markers vanish.
// - A `[...]` prefix is metadata only when it carries a recognised
//   key=value pair; `{--[redacted]--}` deletes the literal "[redacted]",
//   it does not eat it as metadata and leak as an empty revision.
//
// Every mutation returns a RevisionEvent shaped for the disclosure log:
// `log.append(event.actor, event.kind, event.summary)`. Accepting or
// rejecting is the tribunal's decision and is logged as the user; an AI
// suggestion landing is logged as the AI. Nothing here writes anywhere —
// callers own persistence (DocScreen state / vault) and the log append.

import type { DocNode } from '../core/model';

export type RevisionKind = 'insert' | 'delete' | 'replace';
export type RevisionSource = 'ai' | 'user';
/** Word's display modes: All Markup / No Markup (final) / Original. */
export type RevisionDisplayMode = 'markup' | 'final' | 'original';

export interface Revision {
  id: string;
  /** True when the markup carried no id and this one is positional
   *  (`rev-1`, `rev-2`, …) — stable only within this text snapshot. */
  idSynthetic: boolean;
  kind: RevisionKind;
  /** Text removed by this revision (delete/replace). */
  deleted?: string;
  /** Text added by this revision (insert/replace). */
  inserted?: string;
  author?: string;
  /** ISO 8601 timestamp of when the revision was made. */
  ts?: string;
  source?: RevisionSource;
  /** Rationale, e.g. why the AI proposes this wording. */
  note?: string;
  /** Offsets of the whole revision markup in the marked text. */
  start: number;
  end: number;
}

export type Segment =
  | { type: 'plain'; text: string; start: number; end: number }
  | {
      type: 'del' | 'ins';
      text: string;
      revisionId: string;
      author?: string;
      ts?: string;
      source?: RevisionSource;
      note?: string;
      start: number;
      end: number;
    };

export interface RevisionEvent {
  /** e.g. 'revision.suggested', 'revision.accepted', 'revision.tracking-off' */
  kind: string;
  actor: RevisionSource;
  /** Human-readable line for the disclosure log. */
  summary: string;
  revisionIds: string[];
  author?: string;
  ts: string;
}

// ---------------------------------------------------------------- escapes

const ESCAPABLE = new Set(['{', '}', '\\']);

/** Escape only what the parser would otherwise misread. */
export function escapeRevisionText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1] ?? '';
    const prev2 = text.slice(Math.max(0, i - 2), i);
    if (ch === '\\' && ESCAPABLE.has(next)) out += '\\\\';
    else if (ch === '{' && (next === '-' || next === '+') && text[i + 2] === next) out += '\\{';
    else if (ch === '}' && (prev2 === '--' || prev2 === '++')) out += '\\}';
    else out += ch;
  }
  return out;
}

export function unescapeRevisionText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\\' && ESCAPABLE.has(text[i + 1] ?? '')) {
      out += text[i + 1];
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

// ---------------------------------------------------------------- parsing

interface Meta {
  id?: string;
  author?: string;
  ts?: string;
  source?: RevisionSource;
  note?: string;
}

function parseMeta(raw: string): Meta {
  const meta: Meta = {};
  for (const pair of raw.split(';')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    let value: string;
    try {
      value = decodeURIComponent(pair.slice(eq + 1));
    } catch {
      value = pair.slice(eq + 1);
    }
    if (key === 'id') meta.id = value;
    else if (key === 'author') meta.author = value;
    else if (key === 'ts') meta.ts = value;
    else if (key === 'note') meta.note = value;
    else if (key === 'src' && (value === 'ai' || value === 'user')) meta.source = value;
  }
  return meta;
}

/** Metadata only when a recognised key carries a value — otherwise a
 *  bracketed prefix (`[redacted]`, `[see annex]`) is revision content. */
function isRecognizedMeta(raw: string): boolean {
  for (const pair of raw.split(';')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!value) continue;
    if (key === 'id' || key === 'author' || key === 'ts' || key === 'note') return true;
    if (key === 'src' && (value === 'ai' || value === 'user')) return true;
  }
  return false;
}

/** The `[meta]` at contentStart, when it is recognised metadata closing
 *  before the revision's own closing delimiter; null when the bracket
 *  is content. */
function readMeta(
  text: string,
  contentStart: number,
  close: string,
): { meta: Meta; contentStart: number } | null {
  if (text[contentStart] !== '[') return null;
  const bracket = text.indexOf(']', contentStart);
  const firstClose = text.indexOf(close, contentStart);
  if (bracket === -1 || (firstClose !== -1 && bracket > firstClose)) return null;
  const raw = text.slice(contentStart + 1, bracket);
  if (!isRecognizedMeta(raw)) return null;
  return { meta: parseMeta(raw), contentStart: bracket + 1 };
}

function serializeMeta(meta: Meta): string {
  const pairs: string[] = [];
  if (meta.id) pairs.push(`id=${encodeURIComponent(meta.id)}`);
  if (meta.author) pairs.push(`author=${encodeURIComponent(meta.author)}`);
  if (meta.ts) pairs.push(`ts=${encodeURIComponent(meta.ts)}`);
  if (meta.source) pairs.push(`src=${meta.source}`);
  if (meta.note) pairs.push(`note=${encodeURIComponent(meta.note)}`);
  return pairs.length ? `[${pairs.join(';')}]` : '';
}

/** One revision as marked text (del half then ins half, same meta). */
export function serializeRevision(
  deleted: string | undefined,
  inserted: string | undefined,
  meta: Meta,
): string {
  return (
    (deleted ? markup('del', deleted, meta) : '') +
    (inserted ? markup('ins', inserted, meta) : '')
  );
}

function markup(kind: 'del' | 'ins', content: string, meta: Meta): string {
  const open = kind === 'del' ? '{--' : '{++';
  const close = kind === 'del' ? '--}' : '++}';
  return `${open}${serializeMeta(meta)}${escapeRevisionText(content)}${close}`;
}

/**
 * Split marked text into plain / deleted / inserted segments for
 * rendering. Segment text is unescaped (display-ready); start/end are
 * offsets into the marked text. Adjacent plain runs are merged.
 */
export function parseSegments(text: string): Segment[] {
  const segments: Segment[] = [];
  let plain = '';
  let plainStart = 0;
  const flushPlain = (end: number) => {
    if (plain) segments.push({ type: 'plain', text: plain, start: plainStart, end });
    plain = '';
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && ESCAPABLE.has(text[i + 1] ?? '')) {
      if (!plain) plainStart = i;
      plain += text[i + 1];
      i += 2;
      continue;
    }
    const isDel = text.startsWith('{--', i);
    const isIns = !isDel && text.startsWith('{++', i);
    if (isDel || isIns) {
      const close = isDel ? '--}' : '++}';
      let contentStart = i + 3;
      let meta: Meta = {};
      const read = readMeta(text, contentStart, close);
      if (read) {
        meta = read.meta;
        contentStart = read.contentStart;
      }
      // scan for the closing delimiter, honouring escapes; an inner
      // opener is literal content (no nesting)
      let k = contentStart;
      let closeAt = -1;
      while (k < text.length) {
        if (text[k] === '\\' && ESCAPABLE.has(text[k + 1] ?? '')) {
          k += 2;
          continue;
        }
        if (text.startsWith(close, k)) {
          closeAt = k;
          break;
        }
        k++;
      }
      const rawContent = closeAt === -1 ? '' : text.slice(contentStart, closeAt);
      if (closeAt !== -1 && rawContent !== '') {
        flushPlain(i);
        segments.push({
          type: isDel ? 'del' : 'ins',
          text: unescapeRevisionText(rawContent),
          revisionId: meta.id ?? '',
          author: meta.author,
          ts: meta.ts,
          source: meta.source,
          note: meta.note,
          start: i,
          end: closeAt + 3,
        });
        i = closeAt + 3;
        continue;
      }
      // unclosed or empty: literal text, keep scanning after the brace
      if (!plain) plainStart = i;
      plain += ch;
      i++;
      continue;
    }
    if (!plain) plainStart = i;
    plain += ch;
    i++;
  }
  flushPlain(text.length);
  return segments;
}

/**
 * The pending revisions in document order. An adjacent deletion +
 * insertion pair sharing an id collapses into one 'replace' revision.
 */
export function parseRevisions(text: string): Revision[] {
  const segments = parseSegments(text);
  const revisions: Revision[] = [];
  const seenIds = new Map<string, number>();
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s]!;
    if (seg.type === 'plain') continue;
    const next = segments[s + 1];
    const paired =
      next !== undefined &&
      next.type !== 'plain' &&
      next.type !== seg.type &&
      seg.revisionId !== '' &&
      next.revisionId === seg.revisionId &&
      next.start === seg.end;
    const del = seg.type === 'del' ? seg : paired && next.type === 'del' ? next : undefined;
    const ins = seg.type === 'ins' ? seg : paired && next.type === 'ins' ? next : undefined;
    const end = paired ? next.end : seg.end;
    // duplicate ids in hand-written/pasted markup must not resolve to
    // the first match: later duplicates get a unique suffixed id so
    // accept/reject targets the revision the user actually clicked
    const rawId = seg.revisionId || `rev-${revisions.length + 1}`;
    const seen = seenIds.get(rawId) ?? 0;
    seenIds.set(rawId, seen + 1);
    revisions.push({
      id: seen === 0 ? rawId : `${rawId}#${seen + 1}`,
      idSynthetic: seg.revisionId === '',
      kind: del && ins ? 'replace' : del ? 'delete' : 'insert',
      deleted: del?.text,
      inserted: ins?.text,
      author: seg.author,
      ts: seg.ts,
      source: seg.source,
      note: seg.note,
      start: seg.start,
      end,
    });
    if (paired) s++;
  }
  return revisions;
}

export function hasRevisions(text: string): boolean {
  return parseSegments(text).some((s) => s.type !== 'plain');
}

/** Any unescaped revision opener left in raw text — in a plain run that
 *  means an unclosed or empty marker parseSegments left literal. */
function hasResidualMarker(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && ESCAPABLE.has(raw[i + 1] ?? '')) i++;
    else if (raw.startsWith('{--', i) || raw.startsWith('{++', i)) return true;
  }
  return false;
}

/**
 * Clean a plain raw run for 'final' consumers, honouring escapes (an
 * escaped `\{--` is literal prose, never stripped). Empty markers
 * vanish; an unclosed insertion keeps its wording minus the opener; an
 * unclosed deletion withholds the rest — `truncated` tells the caller
 * to withhold following segments too, fail-closed.
 */
function stripResidualFinal(raw: string): { text: string; truncated: boolean } {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '\\' && ESCAPABLE.has(raw[i + 1] ?? '')) {
      out += raw[i + 1];
      i += 2;
      continue;
    }
    // stray closers: the tail of a revision whose opener was consumed
    // inside another revision (first closing delimiter wins). Text
    // before a stray '--}' in this run is deletion tail — withhold it;
    // a stray '++}' only loses the marker, insertion wording is kept.
    if (raw.startsWith('--}', i)) {
      out = '';
      i += 3;
      continue;
    }
    if (raw.startsWith('++}', i)) {
      i += 3;
      continue;
    }
    const isDel = raw.startsWith('{--', i);
    const isIns = !isDel && raw.startsWith('{++', i);
    if (isDel || isIns) {
      const close = isDel ? '--}' : '++}';
      let rest = i + 3;
      const read = readMeta(raw, rest, close);
      if (read) rest = read.contentStart;
      if (raw.startsWith(close, rest)) {
        i = rest + 3; // empty revision: marker only, nothing to keep
        continue;
      }
      if (isDel) return { text: out, truncated: true };
      i = rest; // unclosed insertion: drop opener/meta, keep the wording
      continue;
    }
    out += raw[i];
    i++;
  }
  return { text: out, truncated: false };
}

/** Raw (still-escaped) content of a del/ins segment, so finalText can
 *  tell generated escaped markup text from hand-written nesting. */
function rawSegmentContent(text: string, seg: Segment): string {
  if (seg.type === 'plain') return text.slice(seg.start, seg.end);
  const close = seg.type === 'del' ? '--}' : '++}';
  let contentStart = seg.start + 3;
  const read = readMeta(text, contentStart, close);
  if (read) contentStart = read.contentStart;
  return text.slice(contentStart, seg.end - 3);
}

function finalText(text: string, verbatimIfClean: boolean, depth: number): { text: string; truncated: boolean } {
  // pathological hand-nesting: stop recursing and fail closed on the
  // remaining raw run rather than overflowing on crafted imports
  if (depth >= 32) return stripResidualFinal(text);
  const segments = parseSegments(text);
  if (!segments.some((s) => s.type !== 'plain')) {
    if (!hasResidualMarker(text)) {
      return { text: verbatimIfClean ? text : unescapeRevisionText(text), truncated: false };
    }
    return stripResidualFinal(text);
  }
  let out = '';
  let withholding = false;
  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx]!;
    if (withholding) {
      // deletion tail cut by a segment boundary: drop everything until
      // the stray closer in a plain run, then resume after it
      if (seg.type !== 'plain') continue;
      const raw = text.slice(seg.start, seg.end);
      const close = raw.indexOf('--}');
      if (close < 0) continue;
      const stripped = stripResidualFinal(raw.slice(close + 3));
      out += stripped.text;
      withholding = stripped.truncated;
      continue;
    }
    if (seg.type === 'del') continue;
    if (seg.type === 'ins') {
      const inner = finalText(rawSegmentContent(text, seg), false, depth + 1);
      out += inner.text;
      withholding = inner.truncated;
      continue;
    }
    const stripped = stripResidualFinal(text.slice(seg.start, seg.end));
    out += stripped.text;
    withholding = stripped.truncated;
  }
  return { text: out, truncated: withholding };
}

/**
 * The document as clean text: 'final' keeps insertions and drops
 * deletions (Word's No Markup), 'original' the reverse. Text without
 * revisions is returned byte-for-byte, escapes and all — except that
 * 'final' fails closed on residual markers (nested/unclosed/empty
 * deletions) so deleted wording cannot reach export/AI/search.
 */
export function plainText(text: string, mode: 'final' | 'original' = 'final'): string {
  if (mode === 'final') return finalText(text, true, 0).text;
  const segments = parseSegments(text);
  if (!segments.some((s) => s.type !== 'plain')) return text;
  return segments
    .map((s) => (s.type === 'plain' || s.type === 'del' ? s.text : ''))
    .join('');
}

// string attrs that can carry wording out of the vault (same carrier
// list as shell/data.ts docAttrText, plus generic title/name)
const FINAL_ATTR_KEYS = ['alt', 'title', 'name', 'label', 'description', 'latex', 'text', 'href', 'src', 'date'];

/**
 * wave8: the whole document in No-Markup final view, for exporters
 * that serialise DocNodes directly (Morrow md/html/docx/zip/site).
 * Those paths used to carry `{--deleted--}` segments verbatim — the
 * shell export gate never covered swapping shells. Text nodes, text-
 * bearing attrs and mark hrefs all go through plainText('final');
 * the vault doc is not mutated. Backup deliberately does not use
 * this: a backup is a faithful vault copy, revisions included.
 */
export function finalDoc(doc: DocNode): DocNode {
  const out: DocNode = { ...doc };
  if (typeof doc.text === 'string') out.text = plainText(doc.text);
  if (doc.attrs) {
    const attrs = { ...doc.attrs };
    for (const key of FINAL_ATTR_KEYS) {
      if (typeof attrs[key] === 'string') attrs[key] = plainText(attrs[key] as string);
    }
    // S7 (0432 D2a): wording also lives nested in attrs — canvas
    // card text/label/url under attrs.nodes[] revived deleted
    // revision wording in search/export. Deep-clean nested strings;
    // plainText is byte-for-byte on text without revision markup.
    const clean = (value: unknown): unknown => {
      if (typeof value === 'string') return plainText(value);
      if (Array.isArray(value)) return value.map(clean);
      if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
      return value;
    };
    for (const [key, value] of Object.entries(attrs))
      if (value && typeof value === 'object') attrs[key] = clean(value);
    out.attrs = attrs;
  }
  if (doc.marks) {
    out.marks = doc.marks.map((mark) => {
      const href = (mark as { attrs?: Record<string, unknown> }).attrs?.href;
      if (typeof href !== 'string') return mark;
      return { ...mark, attrs: { ...(mark as { attrs: Record<string, unknown> }).attrs, href: plainText(href) } } as typeof mark;
    });
  }
  if (doc.content) out.content = doc.content.map(finalDoc);
  return out;
}

// ---------------------------------------------------------------- events

const snippet = (s: string | undefined, max = 60): string => {
  if (!s) return '';
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function describe(rev: Revision): string {
  if (rev.kind === 'replace') return `"${snippet(rev.deleted)}" -> "${snippet(rev.inserted)}"`;
  if (rev.kind === 'delete') return `delete "${snippet(rev.deleted)}"`;
  return `insert "${snippet(rev.inserted)}"`;
}

function makeEvent(
  kind: string,
  actor: RevisionSource,
  summary: string,
  revisionIds: string[],
  author?: string,
): RevisionEvent {
  return { kind, actor, summary, revisionIds, author, ts: new Date().toISOString() };
}

// ---------------------------------------------------------------- applying

export interface ApplySuggestionOptions {
  /** Stable id for the revision; generated when omitted. With
   *  occurrence:'all', later revisions get `-2`, `-3`, … suffixes. */
  id?: string;
  ts?: string;
  /** Rationale shown in the revision bar (e.g. the AI's reason). */
  note?: string;
  source?: RevisionSource;
  /** 1-based occurrence to revise when `find` matches several times,
   *  or 'all'. Omitted + several matches = ambiguous error: in a draft
   *  award, silently revising the first "Vostrel" is not acceptable. */
  occurrence?: number | 'all';
  /** Insertion offset (marked-text coordinates) when `find` is ''. */
  at?: number;
  /** The track-changes switch. False = edit lands directly with no
   *  markup (still returned as a disclosure event — turning tracking
   *  off must not make edits invisible to the log). Default true. */
  tracking?: boolean;
  /** The caller declares `text` is clean document wording, not marked
   *  text: any `{--…--}` / `{++…++}` in it is literal prose the author
   *  typed, never a pending revision. Closed literal markup is
   *  indistinguishable from a hand-written revision inside this
   *  function, so only the caller (which knows whether a marked sidecar
   *  exists) can make that call. With cleanBase the surroundings are
   *  escaped into the marked text, so Accept/Reject/Accept-all/
   *  Reject-all restore the literal wording byte-for-byte instead of
   *  plainText swallowing it as a deletion/insertion. Default false:
   *  `text` is marked text and existing markup is real revisions. */
  cleanBase?: boolean;
}

export type ApplySuggestionResult =
  | { ok: true; text: string; revisions: Revision[]; event: RevisionEvent }
  | {
      ok: false;
      error:
        | 'not-found'
        | 'ambiguous'
        | 'occurrence-out-of-range'
        | 'overlap'
        | 'no-op'
        | 'empty'
        | 'anchor-required'
        | 'duplicate-id';
      /** Match count, for 'ambiguous'. */
      count?: number;
    };

let idCounter = 0;
function generateId(existing: Set<string>): string {
  let id: string;
  do {
    id = `r${Date.now().toString(36)}${(++idCounter).toString(36)}`;
  } while (existing.has(id));
  return id;
}

function findOccurrences(text: string, find: string): number[] {
  const starts: number[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(find, from);
    if (at === -1) return starts;
    starts.push(at);
    from = at + 1; // step by one so overlapping matches count as ambiguous
  }
}

/**
 * Land a suggestion as a tracked revision: `find` becomes a deletion,
 * `replace` an insertion, sharing one revision id. Pure insertion:
 * find='' with opts.at. Pure deletion: replace=''.
 */
export function applySuggestion(
  text: string,
  find: string,
  replace: string,
  author: string,
  opts: ApplySuggestionOptions = {},
): ApplySuggestionResult {
  const source: RevisionSource = opts.source ?? 'user';
  const tracking = opts.tracking ?? true;
  if (find === '' && replace === '') return { ok: false, error: 'empty' };
  if (find !== '' && find === replace) return { ok: false, error: 'no-op' };

  const cleanBase = opts.cleanBase ?? false;
  // clean base: literal markup in the wording is not a revision, so it
  // neither blocks the suggestion as overlap nor reserves its ids
  const existing = cleanBase ? [] : parseRevisions(text);
  const existingIds = new Set(existing.map((r) => r.id));

  // resolve target ranges [start, end) in the marked text
  let ranges: { start: number; end: number }[];
  if (find === '') {
    if (opts.at === undefined) return { ok: false, error: 'anchor-required' };
    if (opts.at < 0 || opts.at > text.length) return { ok: false, error: 'occurrence-out-of-range' };
    ranges = [{ start: opts.at, end: opts.at }];
  } else {
    const starts = findOccurrences(text, find);
    if (starts.length === 0) return { ok: false, error: 'not-found' };
    if (opts.occurrence === 'all') {
      // drop overlaps (keep the first of each overlapping run)
      ranges = [];
      let coveredUntil = -1;
      for (const start of starts) {
        if (start >= coveredUntil) {
          ranges.push({ start, end: start + find.length });
          coveredUntil = start + find.length;
        }
      }
    } else if (opts.occurrence !== undefined) {
      const start = starts[opts.occurrence - 1];
      if (start === undefined) return { ok: false, error: 'occurrence-out-of-range', count: starts.length };
      ranges = [{ start, end: start + find.length }];
    } else if (starts.length > 1) {
      return { ok: false, error: 'ambiguous', count: starts.length };
    } else {
      ranges = [{ start: starts[0]!, end: starts[0]! + find.length }];
    }
  }

  // never revise across / inside an existing revision's markup
  for (const range of ranges) {
    for (const rev of existing) {
      const intersects =
        range.start === range.end
          ? range.start > rev.start && range.start < rev.end
          : range.start < rev.end && rev.start < range.end;
      if (intersects) return { ok: false, error: 'overlap' };
    }
  }

  if (!tracking) {
    let out = text;
    for (const range of [...ranges].reverse()) {
      // clean base stays clean wording: the replacement lands verbatim,
      // literal markup and all; marked text needs it escaped so it
      // cannot be misread as a revision
      out =
        out.slice(0, range.start) +
        (cleanBase ? replace : escapeRevisionText(replace)) +
        out.slice(range.end);
    }
    const event = makeEvent(
      'revision.untracked-edit',
      source,
      `Untracked edit by ${author} (track changes off): "${snippet(find)}" -> "${snippet(replace)}"`,
      [],
      author,
    );
    return { ok: true, text: out, revisions: [], event };
  }

  const baseId = opts.id ?? generateId(existingIds);
  const ids = ranges.map((_, i) => (i === 0 ? baseId : `${baseId}-${i + 1}`));
  if (ids.some((id) => existingIds.has(id))) return { ok: false, error: 'duplicate-id' };

  const ts = opts.ts ?? new Date().toISOString();
  const replacementFor = (i: number): string => {
    const meta: Meta = { id: ids[i], author, ts, source, note: opts.note };
    return (
      (find !== '' ? markup('del', find, meta) : '') +
      (replace !== '' ? markup('ins', replace, meta) : '')
    );
  };
  let out: string;
  if (cleanBase) {
    // Escape each literal chunk around the ranges (search offsets stay
    // in original coordinates, so a find inside/across literal markup
    // still lands). A chunk ending in a backslash needs the same root
    // revisionFromTextChange gives its head, or the last backslash
    // escapes the markup opener that follows it.
    out = '';
    let cursor = 0;
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i]!;
      const chunk = text.slice(cursor, range.start);
      out += escapeRevisionText(chunk) + (chunk.endsWith('\\') ? '\\' : '') + replacementFor(i);
      cursor = range.end;
    }
    out += escapeRevisionText(text.slice(cursor));
  } else {
    out = text;
    for (let i = ranges.length - 1; i >= 0; i--) {
      const range = ranges[i]!;
      out = out.slice(0, range.start) + replacementFor(i) + out.slice(range.end);
    }
  }
  const revisions = parseRevisions(out).filter((r) => ids.includes(r.id));
  // never hand back ok with a suggestion that does not parse back as
  // exactly the revisions claimed (callers persist ids[0] as pending)
  if (revisions.length !== ids.length) return { ok: false, error: 'overlap' };
  const event = makeEvent(
    source === 'ai' ? 'revision.suggested' : 'revision.created',
    source,
    `${source === 'ai' ? 'AI suggestion' : 'Revision'} by ${authorLabel(author)}: "${snippet(find)}" -> "${snippet(replace)}"` +
      (revisions.length > 1 ? ` (${revisions.length} places)` : '') +
      (opts.note ? ` — ${snippet(opts.note, 120)}` : ''),
    ids,
    author,
  );
  return { ok: true, text: out, revisions, event };
}

/**
 * Demo-closure (2026-12-20): a typing edit as a tracked revision.
 * Diff base -> next by common prefix/suffix and build the markup at
 * that exact offset — applySuggestion's find-search cannot be reused
 * (a repeated word would be ambiguous, and the typist knows which
 * occurrence they touched). The vault keeps the clean final text;
 * the marked text lives in the revision sidecar, same as AI
 * suggestions. Accept = final text stands, Reject = original text
 * is written back by the caller.
 */
export function revisionFromTextChange(
  base: string,
  next: string,
  author: string,
  opts: { id?: string; ts?: string } = {},
): ApplySuggestionResult {
  if (base === next) return { ok: false, error: 'no-op' };
  let prefix = 0;
  const maxPrefix = Math.min(base.length, next.length);
  while (prefix < maxPrefix && base[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < base.length - prefix &&
    suffix < next.length - prefix &&
    base[base.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++;
  }
  const deleted = base.slice(prefix, base.length - suffix);
  const inserted = next.slice(prefix, next.length - suffix);
  const existingIds = new Set(parseRevisions(base).map((r) => r.id));
  const id = opts.id ?? generateId(existingIds);
  if (existingIds.has(id)) return { ok: false, error: 'duplicate-id' };
  const ts = opts.ts ?? new Date().toISOString();
  const meta: Meta = { id, author, ts, source: 'user' };
  // D1 (2026-12-20 attack): the unchanged base around the diff span is
  // literal document text, not markup — escape it like revision content,
  // or a hand-written {--draft--} elsewhere in the document is read back
  // as a real deletion and Accept/Reject silently rewrite the wording.
  // A prefix ending in a backslash needs one more: escapeRevisionText
  // leaves a trailing run odd-length, and the last backslash would escape
  // the markup opener that follows it.
  const head = base.slice(0, prefix);
  const marked =
    escapeRevisionText(head) +
    (head.endsWith('\\') ? '\\' : '') +
    (deleted ? markup('del', deleted, meta) : '') +
    (inserted ? markup('ins', inserted, meta) : '') +
    escapeRevisionText(base.slice(base.length - suffix));
  const revisions = parseRevisions(marked).filter((r) => r.id === id);
  // never hand back ok with no parseable revision: the caller indexes
  // revisions[0] for the pending record
  if (revisions.length !== 1) return { ok: false, error: 'overlap' };
  const event = makeEvent(
    'revision.created',
    'user',
    `Revision by ${authorLabel(author)}: "${snippet(deleted)}" -> "${snippet(inserted)}"`,
    [id],
    author,
  );
  return { ok: true, text: marked, revisions, event };
}

// ------------------------------------------------------- accept / reject

export interface ResolveResult {
  text: string;
  /** The revision that was resolved, or null when the id is unknown /
   *  there was nothing to resolve (text returned unchanged). */
  revision: Revision | null;
  event: RevisionEvent | null;
}

function resolveOne(
  text: string,
  id: string,
  decision: 'accept' | 'reject',
  actor: RevisionSource,
): ResolveResult {
  const rev = parseRevisions(text).find((r) => r.id === id);
  if (!rev) return { text, revision: null, event: null };
  const kept = decision === 'accept' ? (rev.inserted ?? '') : (rev.deleted ?? '');
  // R2 (2026-12-20 attack): kept ending in a backslash needs the same
  // rooting revisionFromTextChange gives its head — escapeRevisionText
  // leaves a trailing run odd-length, so the last backslash would
  // merge with an escapable first tail character into one escape
  // sequence and the unescape below (or a later parse) eats it.
  let out =
    text.slice(0, rev.start) +
    escapeRevisionText(kept) +
    (kept.endsWith('\\') ? '\\' : '') +
    text.slice(rev.end);
  // last revision resolved: hand back clean text, escapes resolved
  if (!hasRevisions(out)) out = unescapeRevisionText(out);
  const event = makeEvent(
    decision === 'accept' ? 'revision.accepted' : 'revision.rejected',
    actor,
    `${decision === 'accept' ? 'Accepted' : 'Rejected'} revision ${rev.id}` +
      `${rev.author ? ` by ${authorLabel(rev.author)}` : ''}: ${describe(rev)}`,
    [rev.id],
    rev.author,
  );
  return { text: out, revision: rev, event };
}

export function acceptRevision(text: string, id: string, actor: RevisionSource = 'user'): ResolveResult {
  return resolveOne(text, id, 'accept', actor);
}

export function rejectRevision(text: string, id: string, actor: RevisionSource = 'user'): ResolveResult {
  return resolveOne(text, id, 'reject', actor);
}

export interface ResolveAllResult {
  text: string;
  revisions: Revision[];
  event: RevisionEvent | null;
}

function resolveAll(text: string, decision: 'accept' | 'reject', actor: RevisionSource): ResolveAllResult {
  const revisions = parseRevisions(text);
  if (revisions.length === 0) return { text, revisions, event: null };
  const out = plainText(text, decision === 'accept' ? 'final' : 'original');
  const event = makeEvent(
    decision === 'accept' ? 'revision.accepted-all' : 'revision.rejected-all',
    actor,
    `${decision === 'accept' ? 'Accepted' : 'Rejected'} all ${revisions.length} revision${revisions.length === 1 ? '' : 's'}: ` +
      revisions.map((r) => `${r.id} (${describe(r)})`).join('; '),
    revisions.map((r) => r.id),
  );
  return { text: out, revisions, event };
}

export function acceptAllRevisions(text: string, actor: RevisionSource = 'user'): ResolveAllResult {
  return resolveAll(text, 'accept', actor);
}

export function rejectAllRevisions(text: string, actor: RevisionSource = 'user'): ResolveAllResult {
  return resolveAll(text, 'reject', actor);
}

// ------------------------------------------------------------ author hues

/** Word colours each author's revisions differently. Deterministic per
 *  author name so the same co-arbitrator is the same colour everywhere. */
export const AUTHOR_PALETTE: readonly { fg: string; bg: string }[] = [
  { fg: '#b42318', bg: '#fef3f2' }, // red
  { fg: '#175cd3', bg: '#eff4ff' }, // blue
  { fg: '#027a48', bg: '#ecfdf3' }, // green
  { fg: '#b54708', bg: '#fffaeb' }, // amber
  { fg: '#6941c6', bg: '#f4f3ff' }, // violet
  { fg: '#0e7490', bg: '#ecfeff' }, // teal
  { fg: '#c11574', bg: '#fdf2fa' }, // magenta
  { fg: '#363f72', bg: '#eef2f6' }, // navy
];

/** Author names come from document markup, which anyone who touched the
 *  file could have written — a claim, never a verified identity. Every
 *  surface that shows one must say so. */
export function authorLabel(author: string | undefined): string {
  return author ? `${author} (unverified)` : 'Unknown author (unverified)';
}

export function colorForAuthor(author: string | undefined): { fg: string; bg: string } {
  const name = author ?? '';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AUTHOR_PALETTE[hash % AUTHOR_PALETTE.length]!;
}

// ------------------------------------------------------------ doc write-back

/**
 * Apply a resolved-revision plain text back onto the structured doc
 * without rebuilding it: only the changed span (common prefix/suffix
 * diff between the base text the revisions were made against and the
 * resolved text) is replaced, inside the single text node that carries
 * it. Headings, lists, tables, links and marks elsewhere survive.
 *
 * Returns null — caller must refuse the write-back rather than fall
 * back to a whole-document rebuild — when the changed span is not
 * found exactly once inside one text node (span crosses node
 * boundaries, is ambiguous, or the doc changed shape underneath).
 * Staleness (doc text no longer equals the base) is the caller's check
 * before calling this.
 */
export function applyPlainTextChangeToDoc(
  doc: DocNode,
  basePlain: string,
  nextPlain: string,
): DocNode | null {
  if (basePlain === nextPlain) return doc;
  let prefix = 0;
  const maxPrefix = Math.min(basePlain.length, nextPlain.length);
  while (prefix < maxPrefix && basePlain[prefix] === nextPlain[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < basePlain.length - prefix &&
    suffix < nextPlain.length - prefix &&
    basePlain[basePlain.length - 1 - suffix] === nextPlain[nextPlain.length - 1 - suffix]
  ) {
    suffix++;
  }
  const oldSpan = basePlain.slice(prefix, basePlain.length - suffix);
  const newSpan = nextPlain.slice(prefix, nextPlain.length - suffix);

  // Patrol 1652 (S8 P2): a whole-paragraph deletion/insertion spans
  // the block separator, so no single text node carries it and the
  // text-node path below refused forever — Reject of a deleted
  // paragraph could never write back. When the changed lines align
  // to whole top-level blocks, splice blocks instead: removed lines
  // drop their blocks, inserted lines land as paragraph blocks (the
  // deleted block's own type — heading/list — is not in the plain
  // text and cannot be recovered here; its words come back).
  // Positional, not searched: the doc's block lines must reproduce
  // basePlain exactly or this refuses like the path below.
  if (oldSpan.includes('\n') || newSpan.includes('\n') || !basePlain || !nextPlain) {
    const blockLines = (block: DocNode): string[] => {
      const parts: string[] = [];
      const walkBlock = (n: DocNode) => {
        if (n.text) parts.push(n.text);
        if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem')
          parts.push('\n');
        n.content?.forEach(walkBlock);
      };
      walkBlock(block);
      // demo-path 2026-12-21: a non-text block (fileAttachment on
      // every imported exhibit page, image, rule) emits no line in
      // docText, so it must contribute zero lines here — the phantom
      // '' made flatIsBase false and every whole-paragraph decision
      // on such a page refused forever.
      if (parts.length === 0) return [];
      return plainText(parts.join('')).replace(/\n{3,}/g, '\n\n').trim().split('\n');
    };
    const blocks = doc.content ?? [];
    const perBlock = blocks.map(blockLines);
    const flat = perBlock.flat();
    const baseLines = basePlain ? basePlain.split('\n') : [];
    const nextLines = nextPlain ? nextPlain.split('\n') : [];
    // an empty doc / single empty paragraph reads as no lines
    const flatIsBase =
      flat.length === baseLines.length && flat.every((line, i) => line === baseLines[i]);
    // patrol 1712: flat '' lines alone do not make an empty doc —
    // an image/horizontalRule block also reads as '' and the splice
    // would delete it. Every block must be an empty text block.
    const emptyBase =
      baseLines.length === 0 &&
      flat.every((line) => line === '') &&
      blocks.every(
        (block) =>
          (block.type === 'paragraph' || block.type === 'heading') &&
          !(block.content ?? []).some((child) => child.type !== 'text' || child.text),
      );
    // patrol 1712 pin: an empty base over a doc holding non-text
    // blocks (image-only) refuses — flat [] == base [] only
    // because zero-line blocks emit nothing, and where inserted
    // text belongs around them is not in the plain text either
    if ((flatIsBase && baseLines.length > 0) || emptyBase) {
      let head = 0;
      while (
        head < baseLines.length &&
        head < nextLines.length &&
        baseLines[head] === nextLines[head]
      )
        head++;
      let tail = 0;
      while (
        tail < baseLines.length - head &&
        tail < nextLines.length - head &&
        baseLines[baseLines.length - 1 - tail] === nextLines[nextLines.length - 1 - tail]
      )
        tail++;
      const removedEnd = baseLines.length - tail;
      const insertedLines = nextLines.slice(head, nextLines.length - tail);
      // Line index -> block index range at each block boundary. A
      // zero-line block (attachment/image/rule) shares its boundary
      // with its neighbours, so one index cannot name both sides:
      // the splice keeps zero-line blocks at either edge of the
      // removed span (start edge: splice after them; end edge:
      // splice before them) and refuses when one sits strictly
      // inside the span, where plain text cannot say whether the
      // decision meant to drop it.
      const firstAt = new Map<number, number>();
      const lastAt = new Map<number, number>();
      let at = 0;
      perBlock.forEach((lines, i) => {
        if (!firstAt.has(at)) firstAt.set(at, i);
        lastAt.set(at, i);
        at += lines.length;
      });
      if (!firstAt.has(at)) firstAt.set(at, blocks.length);
      lastAt.set(at, blocks.length);
      const fromBlock = emptyBase ? 0 : lastAt.get(head);
      // pure insertion: one splice point, after any zero-line blocks
      const toBlock = emptyBase
        ? blocks.length
        : head === removedEnd
          ? fromBlock
          : firstAt.get(removedEnd);
      const dropsZeroLineBlock =
        fromBlock !== undefined &&
        toBlock !== undefined &&
        perBlock.slice(fromBlock, toBlock).some((lines) => lines.length === 0);
      if (fromBlock !== undefined && toBlock !== undefined && !dropsZeroLineBlock) {
        const clone: DocNode = JSON.parse(JSON.stringify(doc)) as DocNode;
        const kept = clone.content ?? [];
        const insertedBlocks: DocNode[] = insertedLines.map((line) => ({
          type: 'paragraph',
          content: line ? [{ type: 'text', text: line }] : [],
        }));
        clone.content = [
          ...kept.slice(0, fromBlock),
          ...insertedBlocks,
          ...kept.slice(toBlock),
        ];
        if (clone.content.length === 0)
          clone.content = [{ type: 'paragraph', content: [] }];
        return clone;
      }
    }
    if (!basePlain || !nextPlain) return null;
  }

  // What to find in a text node, and what to put in its place. A pure
  // insertion (the common AI-suggestion shape: words added before an
  // unchanged run) anchors on the surrounding context instead.
  let needle = oldSpan;
  let replacement = newSpan;
  if (!oldSpan) {
    const before = basePlain.slice(Math.max(0, prefix - 40), prefix).split('\n').pop() ?? '';
    const after = basePlain.slice(prefix, prefix + 40).split('\n')[0] ?? '';
    if (!before && !after) return null;
    needle = before + after;
    replacement = before + newSpan + after;
  }

  const clone: DocNode = JSON.parse(JSON.stringify(doc)) as DocNode;
  const carriers: DocNode[] = [];
  const walk = (node: DocNode) => {
    if (typeof node.text === 'string' && node.text.includes(needle)) carriers.push(node);
    node.content?.forEach(walk);
  };
  walk(clone);
  // exactly one occurrence in exactly one node, or refuse
  const occurrences = carriers.reduce(
    (n, node) => n + (node.text!.split(needle).length - 1),
    0,
  );
  if (carriers.length !== 1 || occurrences !== 1) return null;
  carriers[0]!.text = carriers[0]!.text!.replace(needle, replacement);
  return clone;
}
