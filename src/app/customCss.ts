// your own styles for the app, kept in the vault as .morrow/style.css so they travel with your notes
import { useSyncExternalStore } from 'react';
import { getSession } from './workspace';

const FILE = 'style.css';
// a copy kept in the browser's storage for the quick capture box, which has no vault open to read it from
export const CUSTOM_CSS_KEY = 'morrow.customCss';
const MAX_LENGTH = 200_000;
let css = '';
const listeners = new Set<() => void>();

// vault CSS is auto-applied on open (old shell), so a foreign vault must not
// turn it into a beacon: external @import/url() loads are stripped, data:/blob:
// (self-contained) stay. Design call uncertain: a user's own webfont @import
// breaks too; Whoop shell never loads this module at all (wave4Tail regression).
// wave61: CSS escapes that decode to an identifier character (u\72l(, @\69mport,
// \url() are first decoded back — semantically identical in identifiers and
// strings — so the literal strip below cannot be obfuscated past; escapes to
// anything else (\201C, \:) are left untouched. image-set("…") loads without
// url(), so it is stripped too unless every candidate is data:/blob:.
function decodeIdentEscapes(text: string): string {
  return text.replace(
    /\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([a-zA-Z0-9_-]))/g,
    (match, hex: string | undefined, literal: string | undefined) => {
      if (literal) return literal;
      const ch = String.fromCodePoint(parseInt(hex ?? '', 16));
      return /[a-zA-Z0-9_-]/.test(ch) ? ch : match;
    },
  );
}

function stripImageSets(text: string): string {
  const start = /(?:-webkit-)?image-set\(/gi;
  let out = '';
  let last = 0;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    let depth = 1;
    let i = start.lastIndex;
    let quote = '';
    for (; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    if (depth > 0) break; // unterminated: leave the rest, browser drops it too
    const whole = text.slice(m.index, i);
    const rest = whole
      .replace(/(?:url\(\s*)?['"](?:data:|blob:)[^'"]*['"]\s*\)?/gi, '')
      .replace(/url\(\s*(?:data:|blob:)[^)]*\)/gi, '');
    out += text.slice(last, m.index) + (/['"]|url\(/i.test(rest) ? 'image-set("data:," 1x)' : whole);
    last = i;
    start.lastIndex = i;
  }
  return out + text.slice(last);
}

export function sanitizeCustomCss(text: string): string {
  return stripImageSets(
    decodeIdentEscapes(text)
      .replace(/@import\b[^;]*(;|$)/gi, '')
      .replace(/url\(\s*(['"]?)(?!data:|blob:)[^)]*\)/gi, 'url("data:,")'),
  );
}

function apply(rawText: string): void {
  const text = sanitizeCustomCss(rawText);
  let element = document.getElementById('morrow-custom-css') as HTMLStyleElement | null;
  if (!element) {
    element = document.createElement('style');
    element.id = 'morrow-custom-css';
    document.head.append(element);
  }
  element.textContent = text;
  try {
    if (text) localStorage.setItem(CUSTOM_CSS_KEY, text);
    else localStorage.removeItem(CUSTOM_CSS_KEY);
  } catch {
    // too large for the storage, the box keeps the app's own look
  }
}

export async function loadCustomCss(): Promise<void> {
  try {
    css = ((await getSession().readMeta(FILE)) ?? '').slice(0, MAX_LENGTH);
  } catch {
    css = '';
  }
  apply(css);
  for (const listener of listeners) listener();
}

export async function saveCustomCss(text: string): Promise<void> {
  css = text.slice(0, MAX_LENGTH);
  apply(css);
  for (const listener of listeners) listener();
  await getSession().writeMeta(FILE, css);
}

export function previewCustomCss(text: string): void {
  apply(text.slice(0, MAX_LENGTH));
}

export function useCustomCss(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => css,
  );
}
