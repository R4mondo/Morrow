// your own styles for the app, kept in the vault as .morrow/style.css so they travel with your notes
import { useSyncExternalStore } from 'react';
import { legacyVaultScope, vaultScope } from '../shell/vaultSettings';
import { getSession } from './workspace';

const FILE = 'style.css';
// a copy kept in the browser's storage for the quick capture box, which has no vault open to read it from
export const CUSTOM_CSS_KEY = 'morrow.customCss';
// patrol 1322 P2: the QuickCapture copy is scope-tagged and the
// main window stamps the current scope before its async load, so a
// previous vault's CSS cannot style the capture box in between
export const CUSTOM_CSS_SCOPE_KEY = 'morrow.customCssScope';

/** the copy only counts for the vault scope the main window stamped */
export function readCustomCssCopy(storage: {
  getItem(key: string): string | null;
}): string {
  try {
    const raw: unknown = JSON.parse(storage.getItem(CUSTOM_CSS_KEY) ?? 'null');
    const scope = storage.getItem(CUSTOM_CSS_SCOPE_KEY);
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as { scope?: unknown }).scope === scope &&
      typeof (raw as { css?: unknown }).css === 'string'
    )
      return (raw as { css: string }).css;
  } catch {
    // legacy plain copy or broken JSON: fail closed, no styling
  }
  return '';
}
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

// S10 (0852): vault CSS auto-applied on open is a foreign vault
// restyling the app — hiding lock/disclosure UI, overlaying fake
// content — even with external beacons stripped. It now applies
// only for a vault the user has trusted: saving CSS in Settings, or
// explicitly trusting it there after review (1332 G3 — merely
// opening the editor must not trust before the user has read it,
// and trust is revocable).
// Trust is stored per vault scope (hashed location, no path kept).
const TRUST_KEY = 'morrow.customCssTrusted';

export interface CssTrustStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

// Patrol 1752: writing the claimed/revoked scope list can throw
// QuotaExceeded on a full storage, which used to leave the legacy
// 32-bit scope in the trust list forever for a colliding vault to
// inherit. The legacy entry must come out even when the preferred
// write fails: fall back to the smaller list without it, and if
// even that cannot be written, drop the whole trust list (every
// vault re-trusts; no collision surface survives).
function writeTrustScopes(
  storage: CssTrustStorage,
  scopes: string[],
  fallback?: string[],
): void {
  try {
    storage.setItem(TRUST_KEY, JSON.stringify(scopes));
    return;
  } catch {
    // full storage: try the fallback list below
  }
  if (fallback) {
    try {
      storage.setItem(TRUST_KEY, JSON.stringify(fallback));
      return;
    } catch {
      // still full: drop the list entirely below
    }
  }
  try {
    storage.removeItem?.(TRUST_KEY);
  } catch {
    // storage unavailable: nothing more can be persisted
  }
}

function trustedScopes(storage: CssTrustStorage): string[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(TRUST_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function customCssTrusted(storage: CssTrustStorage, location: string | null): boolean {
  // patrol 1322 P1: unlocated vaults share one scope; trust given
  // in one must not auto-apply CSS in another
  if (!location) return false;
  // patrol 1712/1722: a legacy trust entry is claimed into the wide
  // scope on first check and the legacy entry deleted, so a vault
  // colliding on the 32-bit scope cannot inherit trust indefinitely.
  // First touch wins (patrol 1752 calibre, vaultSettings header):
  // the legacy entry has no path binding, so a colliding vault
  // checked first claims the trust once and the owner re-trusts
  const scope = vaultScope(location);
  const legacy = legacyVaultScope(location);
  const scopes = trustedScopes(storage);
  if (!scopes.includes(legacy)) return scopes.includes(scope);
  // trust honoured this once; the legacy entry comes out regardless
  // of whether the claimed list fits (patrol 1752)
  writeTrustScopes(
    storage,
    [...new Set(scopes.map((entry) => (entry === legacy ? scope : entry)))],
    scopes.filter((entry) => entry !== legacy),
  );
  return true;
}

export function untrustCustomCss(storage: CssTrustStorage, location: string | null): void {
  // revocation removes both scopes, or the legacy entry would
  // resurrect trust the user just withdrew (patrol 1712); a full
  // storage must not keep it either (patrol 1752)
  const scope = vaultScope(location);
  const legacy = legacyVaultScope(location);
  writeTrustScopes(
    storage,
    trustedScopes(storage).filter((entry) => entry !== scope && entry !== legacy),
  );
  // stop applying it in this session too, QuickCapture copy included
  try {
    apply('');
  } catch {
    // no document (tests): the stored revocation still stands
  }
}

export function trustCustomCss(storage: CssTrustStorage, location: string | null): void {
  if (!location) return; // unlocated trust would leak across vaults
  const scope = vaultScope(location);
  const legacy = legacyVaultScope(location);
  const scopes = trustedScopes(storage).filter((entry) => entry !== legacy);
  if (!scopes.includes(scope) || scopes.length !== trustedScopes(storage).length)
    // fallback keeps the legacy entry out even when adding the wide
    // scope does not fit; trust then lasts for this session only
    writeTrustScopes(storage, [...new Set([...scopes, scope])].slice(-64), scopes);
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
    if (text)
      localStorage.setItem(
        CUSTOM_CSS_KEY,
        JSON.stringify({ scope: vaultScope(getSession().location), css: text }),
      );
    else localStorage.removeItem(CUSTOM_CSS_KEY);
  } catch {
    // too large for the storage, the box keeps the app's own look
  }
}

// patrol 1611: loads race across a vault switch — the previous
// vault's slow read landing after the new vault's load applied the
// old sheet under the new vault's trust and QuickCapture scope.
// Each load captures its session and a generation; a load that is
// no longer the latest, or whose session is no longer current,
// drops its result untouched (the newer load owns css and copy).
let loadGeneration = 0;

export async function loadCustomCss(): Promise<void> {
  const generation = ++loadGeneration;
  const session = getSession();
  // patrol 1322 P2: stamp this vault's scope and drop the previous
  // vault's QuickCapture copy synchronously, before the async read
  try {
    localStorage.setItem(CUSTOM_CSS_SCOPE_KEY, vaultScope(session.location));
    localStorage.removeItem(CUSTOM_CSS_KEY);
  } catch {
    // storage unavailable: the copy simply never verifies
  }
  let loaded: string;
  try {
    loaded = ((await session.readMeta(FILE)) ?? '').slice(0, MAX_LENGTH);
  } catch {
    loaded = '';
  }
  if (generation !== loadGeneration || getSession() !== session) return;
  css = loaded;
  // S10: untrusted vault CSS is readable in Settings but not applied
  const trusted = (() => {
    try {
      return customCssTrusted(localStorage, session.location);
    } catch {
      return false;
    }
  })();
  apply(trusted ? css : '');
  for (const listener of listeners) listener();
}

export async function saveCustomCss(text: string): Promise<void> {
  // patrol 1611: capture the session up front — resolving it at the
  // write below could land this vault's sheet in the next vault's
  // style.css after a switch mid-save
  const session = getSession();
  css = text.slice(0, MAX_LENGTH);
  // 1352 P1: saving is not trusting — editing one character of a
  // foreign vault's CSS and saving used to trust the whole sheet,
  // and a Save after Untrust silently revoked the revocation.
  // Apply only for a vault already trusted; an untrusted save
  // lands on disk and the explicit Trust action (which now shows,
  // saved being non-empty) is what applies it.
  const trusted = (() => {
    try {
      return customCssTrusted(localStorage, session.location);
    } catch {
      return false;
    }
  })();
  if (trusted) apply(css);
  for (const listener of listeners) listener();
  await session.writeMeta(FILE, css);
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
