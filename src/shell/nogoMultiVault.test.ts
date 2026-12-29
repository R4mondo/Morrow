// S10 multi-vault stamps/settings (patrol 0822+0852, kimi26): the
// shell hardcoded the Aldermere synthetic label over any vault, the
// AI mode (Demo = cloud) and demo clock were global localStorage
// choices carried from the demo vault into a real one (and defaulted
// to Demo / a pinned 2026 date), vault custom CSS auto-applied on
// open with no per-vault trust, and the assistant chat fell back to
// one legacy global key when the vault had no location.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { customCssTrusted, trustCustomCss } from '../app/customCss';
import { readAiModeFor, readDemoClockFor, vaultScope } from './vaultSettings';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

function storageOf(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('S10 per-vault settings scope', () => {
  it('scope differs per vault and does not leak the path', () => {
    const a = vaultScope('/Users/x/Cases/Aldermere');
    const b = vaultScope('/Users/x/Cases/Real Client Matter');
    expect(a).not.toBe(b);
    expect(a).toBe(vaultScope('/Users/x/Cases/Aldermere'));
    expect(a).not.toContain('Aldermere');
    expect(vaultScope(null)).not.toBe(a);
  });

  it('AI mode defaults to local in a real vault, demo only when synthetic', () => {
    const empty = storageOf();
    expect(readAiModeFor(empty, vaultScope('/real'), false)).toBe('local');
    expect(readAiModeFor(empty, vaultScope(null), true)).toBe('demo');
  });

  it('a Demo choice stored for one vault does not carry into another', () => {
    const demoScope = vaultScope(null);
    const store = storageOf({ [`whoop-ai-mode:${demoScope}`]: 'demo', 'whoop-ai-mode': 'demo' });
    expect(readAiModeFor(store, vaultScope('/real'), false)).toBe('local');
    expect(readAiModeFor(store, demoScope, true)).toBe('demo');
  });

  it('demo clock pins only for a synthetic vault by default', () => {
    const empty = storageOf();
    expect(readDemoClockFor(empty, vaultScope('/real'), false)).toBe('');
    expect(readDemoClockFor(empty, vaultScope(null), true)).toBe('2026-01-09');
    const store = storageOf({ 'whoop-demo-today': '2026-01-09' });
    expect(readDemoClockFor(store, vaultScope('/real'), false)).toBe('');
  });
});

describe('S10 custom CSS trust is per vault', () => {
  it('untrusted vault CSS is not trusted until explicitly trusted there', () => {
    const store = storageOf();
    expect(customCssTrusted(store, '/cases/foreign')).toBe(false);
    trustCustomCss(store, '/cases/mine');
    expect(customCssTrusted(store, '/cases/mine')).toBe(true);
    expect(customCssTrusted(store, '/cases/foreign')).toBe(false);
    expect([...store.map.values()].join(' ')).not.toContain('/cases/mine');
  });

  it('loadCustomCss applies only when trusted; saving does not trust', () => {
    // 1352 P1: save auto-trusting let one edited character trust a
    // foreign sheet and silently revoked Untrust; trust is now
    // only the explicit Settings action
    const src = read('../app/customCss.ts');
    // patrol 1611: the session is captured before the async read,
    // so the trust check names the captured session's location
    expect(src).toMatch(/customCssTrusted\(localStorage, session\.location\)/);
    const save = src.slice(src.indexOf('export async function saveCustomCss'));
    expect(save.slice(0, save.indexOf('\n}'))).not.toMatch(/trustCustomCss\(/);
  });
});

describe('S10 synthetic stamp is derived, not hardcoded', () => {
  it('Shell derives label and synthetic from the open vault', () => {
    const shell = read('./Shell.tsx');
    expect(shell).toMatch(/vaultIsSynthetic\(state\)/);
    expect(shell).not.toMatch(/vaultLabel="Aldermere v\. Vostrel" synthetic/);
    expect(shell).not.toMatch(/<span className="whoop-vault">Aldermere v\. Vostrel<\/span>/);
  });

  it('SettingsPanel does not default to synthetic', () => {
    const panel = read('./SettingsPanel.tsx');
    expect(panel).not.toMatch(/synthetic === false \? '' : ' · synthetic/);
    expect(panel).toMatch(/props\.synthetic === true/);
  });

  it('assistant chat has no legacy global key fallback', () => {
    const chat = read('../app/assistant/chat.ts');
    expect(chat).not.toMatch(/location \? `\$\{SAVE_KEY\}:\$\{location\}` : SAVE_KEY/);
    expect(chat).toMatch(/removeItem\(SAVE_KEY\)/);
  });
});
