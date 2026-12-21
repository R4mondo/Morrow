import { isMap, parseDocument, stringify } from 'yaml';
import { isRecord } from '../doc';

// frontmatter keys morrow reads and writes, every other key is kept exactly as it was
export const MANAGED_KEYS = new Set(['title', 'icon', 'kind', 'tags', 'tag', 'database', 'cover']);
const MAX_KEY_LENGTH = 200;
// wave17: generous for real frontmatter; past it a workspace load
// reports the truncation instead of dropping keys silently, and an
// edit command preserves unchanged values verbatim (see commands.ts)
const MAX_EXTRA_KEYS = 2000;

// the frontmatter key matching a property name, its exact spelling first, then ignoring case like obsidian
export function findKey(data: Record<string, unknown>, name: string): string | undefined {
  if (Object.hasOwn(data, name)) return name;
  const lower = name.toLowerCase();
  return Object.keys(data).find((key) => key.toLowerCase() === lower);
}

// keeps only plain values under usable keys, so a hostile backup or command can not put anything odd in a file
export function normalizeExtra(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  // wave6: classification/synthetic stamps are processed first so the
  // key cap can never truncate an L3 stamp away in a backup
  const entries = Object.entries(raw).sort(([a], [b]) => {
    const rank = (k: string) => (['classification', 'synthetic'].includes(k.toLowerCase()) ? 0 : 1);
    return rank(a) - rank(b);
  });
  for (const [key, value] of entries) {
    if (Object.keys(out).length >= MAX_EXTRA_KEYS) break;
    const clean = key.trim();
    if (!clean || clean !== key || key.length > MAX_KEY_LENGTH || MANAGED_KEYS.has(key)) continue;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const plain = plainValue(value, 0);
    if (plain !== undefined) out[key] = plain;
  }
  return out;
}

function plainValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (depth >= 8) return undefined;
  if (Array.isArray(value))
    return value.slice(0, 1000).flatMap((item) => {
      const plain = plainValue(item, depth + 1);
      return plain === undefined ? [] : [plain];
    });
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const plain = plainValue(item, depth + 1);
      if (plain !== undefined) out[key] = plain;
    }
    return out;
  }
  return undefined;
}

// the frontmatter most notes have, keys with plain values and simple lists, read without the full yaml
// parser, which is most of the time spent opening a big vault. anything else, or anything this can't
// be sure reads the same as yaml would, returns null and goes to the real parser
const SIMPLE_KEY = /^([A-Za-z_][\w -]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;
const SIMPLE_ITEM = /^([ \t]*)-[ \t]+(.*?)[ \t]*$/;
// a plain scalar with no character yaml gives a meaning to
const PLAIN = /^[A-Za-z0-9_+-][\w ./+,-]*$/;
const INT = /^[-+]?[0-9]+$/;
const FLOAT = /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/;
const UNSURE = undefined;

function plainScalar(text: string, inList: boolean): unknown {
  if (text === '' || text === '~' || /^(?:null|Null|NULL)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (!PLAIN.test(text) || (inList && text.includes(',')) || /^-[ \t]/.test(text)) return UNSURE;
  // hex and octal numbers
  if (/^[-+]?0[xXoO]/.test(text)) return UNSURE;
  if (INT.test(text) || FLOAT.test(text)) return Number(text);
  return text;
}

export function parseSimple(yaml: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  // the key a block list can still follow, and the indent its items use
  let open: { key: string; indent: string | null } | null = null;
  for (const line of yaml.split('\n')) {
    if (!line.trim()) continue;
    const item = open ? SIMPLE_ITEM.exec(line) : null;
    if (open && item) {
      if (open.indent !== null && item[1] !== open.indent) return null;
      open.indent = item[1]!;
      const value = plainScalar(item[2]!, false);
      if (value === UNSURE || value === null) return null;
      const list = out[open.key];
      if (Array.isArray(list)) list.push(value);
      else out[open.key] = [value];
      continue;
    }
    open = null;
    if (line.startsWith(' ') || line.startsWith('\t')) return null;
    const pair = SIMPLE_KEY.exec(line);
    if (!pair) return null;
    const key = pair[1]!;
    if (Object.hasOwn(out, key)) return null;
    const raw = pair[2] ?? '';
    if (raw === '') {
      // a key alone is null, unless a list follows on the next lines
      out[key] = null;
      open = { key, indent: null };
      continue;
    }
    const flow = /^\[(.*)\]$/.exec(raw);
    if (flow) {
      const inner = flow[1]!.trim();
      const items = inner ? inner.split(',').map((part) => plainScalar(part.trim(), true)) : [];
      if (items.some((value) => value === UNSURE || value === null)) return null;
      out[key] = items;
      continue;
    }
    const value = plainScalar(raw, false);
    if (value === UNSURE) return null;
    out[key] = value;
  }
  return out;
}

export interface SplitFile {
  // null when the file has no frontmatter
  data: Record<string, unknown> | null;
  // the frontmatter block exactly as written, reused when its values did not change
  head: string;
  // the yaml inside it
  yaml: string;
  body: string;
  // set when frontmatter exists but is not valid yaml, the file is then left alone
  error: string | null;
}

/**
 * S2: duplicate keys are last-wins in YAML (uniqueKeys:false keeps
 * Obsidian files readable), which let `classification: L3` followed by
 * `classification: L0` silently downgrade a page, and the same trick
 * flip `synthetic: false` to true or drop an l3 tag. Security stamps
 * therefore resolve fail-closed across every duplicate (any spelling):
 * classification keeps the highest level (unparseable = L3), synthetic
 * is true only when every duplicate says so, tags union, and a
 * duplicated quarantine claim is dropped. Ordinary keys keep last-wins.
 */
function parseYaml(yaml: string): unknown {
  const document = parseDocument(yaml, { uniqueKeys: false });
  if (document.errors.length > 0) throw document.errors[0];
  const data: unknown = document.toJS({ maxAliasCount: 100 });
  if (!isRecord(data) || !isMap(document.contents)) return data;
  const groups = new Map<string, unknown[]>();
  for (const pair of document.contents.items) {
    const key = (pair.key as { value?: unknown } | null)?.value;
    if (typeof key !== 'string') continue;
    const name = key.toLowerCase();
    if (!['classification', 'synthetic', 'importedclassificationclaim', 'tags', 'tag'].includes(name))
      continue;
    const value = (pair.value as { toJSON?: () => unknown } | null)?.toJSON?.();
    groups.set(name, [...(groups.get(name) ?? []), value]);
  }
  const dropKeys = (name: string) => {
    for (const key of Object.keys(data)) if (key.toLowerCase() === name) delete data[key];
  };
  const classification = groups.get('classification');
  if (classification && classification.length > 1) {
    const rank: Record<string, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
    let highest = 'L0';
    for (const value of classification)
      for (const item of Array.isArray(value) ? value : [value]) {
        const level = String(item ?? '').trim().toUpperCase();
        if (!level) continue;
        if (!(level in rank)) highest = 'L3';
        else if (rank[level]! > rank[highest]!) highest = level;
      }
    dropKeys('classification');
    data.classification = highest;
  }
  const synthetic = groups.get('synthetic');
  if (synthetic && synthetic.length > 1) {
    const allTrue = synthetic.every(
      (value) => value === true || String(value ?? '').trim().toLowerCase() === 'true',
    );
    dropKeys('synthetic');
    data.synthetic = allTrue;
  }
  const claim = groups.get('importedclassificationclaim');
  if (claim && claim.length > 1) dropKeys('importedclassificationclaim');
  for (const name of ['tags', 'tag']) {
    const values = groups.get(name);
    if (!values || values.length < 2) continue;
    const union = [...new Set(values.flatMap((value) => (Array.isArray(value) ? value : [value])))];
    dropKeys(name);
    data[name] = union;
  }
  return data;
}

const OPEN = /^---[ \t]*\r?\n/;
const CLOSE = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(text: string): SplitFile {
  const source = text.startsWith('﻿') ? text.slice(1) : text;
  const open = OPEN.exec(source);
  if (!open) return { data: null, head: '', yaml: '', body: source, error: null };
  // the leading newline lets an empty block close on the very next line
  const rest = `\n${source.slice(open[0].length)}`;
  const match = CLOSE.exec(rest);
  if (!match) return { data: null, head: '', yaml: '', body: source, error: null };
  const yaml = rest.slice(1, Math.max(1, match.index));
  const body = rest.slice(match.index + match[0].length);
  const head = source.slice(0, source.length - body.length);
  if (!yaml.trim()) return { data: {}, head, yaml, body, error: null };
  try {
    const data: unknown = parseSimple(yaml) ?? parseYaml(yaml);
    if (data === null || data === undefined) return { data: {}, head, yaml, body, error: null };
    if (!isRecord(data))
      return {
        data: null,
        head,
        yaml,
        body,
        error: 'The properties at the top of the file are not a list of keys.',
      };
    return { data, head, yaml, body, error: null };
  } catch (error) {
    return {
      data: null,
      head,
      yaml,
      body,
      error: `The properties at the top of the file could not be read: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
    };
  }
}

// the body is kept byte for byte, so a file only changes where its properties changed
export function joinFrontmatter(data: Record<string, unknown> | null, body: string): string {
  if (!data || Object.keys(data).length === 0) return body;
  const yaml = stringify(data, { lineWidth: 0, defaultStringType: 'PLAIN', defaultKeyType: 'PLAIN' });
  return `---\n${yaml}---\n${body}`;
}

// changes only the keys whose values changed, so every other line keeps its exact formatting and comments.
// null when the yaml can not be edited that way, then the whole block is written again
export function updateFrontmatter(
  yaml: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  body: string,
): string | null {
  if (Object.keys(after).length === 0) return body;
  const order = Object.keys(after);
  const kept = Object.keys(before).filter((key) => Object.hasOwn(after, key));
  // a key that moved, such as one renamed into another's place, is easier to get right by writing it all
  if (kept.some((key, index) => order[index] !== key)) return null;
  try {
    const document = parseDocument(yaml, { uniqueKeys: false });
    if (document.errors.length > 0 || !document.contents) return null;
    // wave6: duplicate keys (uniqueKeys:false, last wins) — delete
    // every pair, or a cleared synthetic/classification stamp
    // resurrects from the surviving duplicate on reload
    for (const key of Object.keys(before))
      if (!Object.hasOwn(after, key)) while (document.delete(key)) { /* all pairs */ }
    for (const [key, value] of Object.entries(after)) {
      if (Object.hasOwn(before, key) && same(before[key], value)) continue;
      // a changed value keeps its quoting, except an empty one, whose quotes only meant empty
      const blank = before[key] === '' || before[key] === null;
      document.set(key, blank ? document.createNode(value) : value);
    }
    const text = document.toString({
      lineWidth: 0,
      defaultStringType: 'PLAIN',
      defaultKeyType: 'PLAIN',
      flowCollectionPadding: false,
    });
    return `---\n${text}${text.endsWith('\n') ? '' : '\n'}---\n${body}`;
  } catch {
    return null;
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// tags may be a list, a single string or a comma separated string, with or without the leading #
export function readTags(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s]+/) : [];
  const tags = raw
    .filter((tag): tag is string | number => typeof tag === 'string' || typeof tag === 'number')
    .map((tag) => normalizeTag(String(tag)))
    .filter((tag): tag is string => tag !== null);
  return [...new Set(tags)];
}

const TAG = /^[\p{L}\p{N}_\-/]+$/u;

export function normalizeTag(tag: string): string | null {
  const cleaned = tag.trim().replace(/^#/, '');
  if (!cleaned || cleaned.length > 100 || !TAG.test(cleaned) || /^\d+$/.test(cleaned)) return null;
  return cleaned;
}
