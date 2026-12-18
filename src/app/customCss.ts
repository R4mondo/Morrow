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
export function sanitizeCustomCss(text: string): string {
  return text
    .replace(/@import\b[^;]*(;|$)/gi, '')
    .replace(/url\(\s*(['"]?)(?!data:|blob:)[^)]*\)/gi, 'url("data:,")');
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
