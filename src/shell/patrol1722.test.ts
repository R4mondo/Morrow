// @vitest-environment happy-dom
// Patrol 1722 (kimi26): legacy 32-bit vault scope was dual-recognized
// forever with no migration cleanup — a colliding vault could read
// another vault's CSS trust / saved chat / Demo mode indefinitely.
// First touch by the owning vault must claim the legacy entry into
// the wide scope and delete the legacy one; after that the collision
// is dead. Plus printScrub keeping a concealed page's icon.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aiModeKey,
  claimLegacyEntry,
  legacyVaultScope,
  readAiModeFor,
  vaultScope,
} from './vaultSettings';
import { customCssTrusted, trustCustomCss } from '../app/customCss';
import { scrubPrintPageLinks } from '../app/platform/printScrub';

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8');

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

// the colliding pair from the patrol report: same legacy scope,
// different wide scopes
const A = '/Users/x/Cases/Matter-94308';
const B = '/Users/x/Cases/Matter-487656';

describe('1722 legacy scope claim-and-delete', () => {
  it('the report pair really collides on legacy only', () => {
    expect(legacyVaultScope(A)).toBe(legacyVaultScope(B));
    expect(vaultScope(A)).not.toBe(vaultScope(B));
  });

  it('aiMode: owner first read migrates and deletes legacy; collider then gets default', () => {
    const storage = fakeStorage({ [aiModeKey(legacyVaultScope(A))]: 'demo' });
    expect(readAiModeFor(storage, vaultScope(A), false, legacyVaultScope(A))).toBe('demo');
    expect(storage.map.has(aiModeKey(legacyVaultScope(A)))).toBe(false);
    expect(storage.map.get(aiModeKey(vaultScope(A)))).toBe('demo');
    // B (colliding, real vault) no longer inherits Demo/cloud
    expect(readAiModeFor(storage, vaultScope(B), false, legacyVaultScope(B))).toBe('local');
  });

  it('wide present: stale legacy is deleted, wide wins', () => {
    const storage = fakeStorage({
      [aiModeKey(vaultScope(A))]: 'local',
      [aiModeKey(legacyVaultScope(A))]: 'demo',
    });
    expect(readAiModeFor(storage, vaultScope(A), false, legacyVaultScope(A))).toBe('local');
    expect(storage.map.has(aiModeKey(legacyVaultScope(A)))).toBe(false);
  });

  it('css trust: first check claims legacy into wide; collider untrusted after', () => {
    const storage = fakeStorage({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A)]),
    });
    expect(customCssTrusted(storage, A)).toBe(true);
    const scopes = JSON.parse(storage.map.get('morrow.customCssTrusted')!) as string[];
    expect(scopes).toContain(vaultScope(A));
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(customCssTrusted(storage, B)).toBe(false);
  });

  it('trustCustomCss also drops the legacy entry', () => {
    const storage = fakeStorage({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A), 'wother']),
    });
    trustCustomCss(storage, A);
    const scopes = JSON.parse(storage.map.get('morrow.customCssTrusted')!) as string[];
    expect(scopes).toContain(vaultScope(A));
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(scopes).toContain('wother');
  });

  it('claimLegacyEntry moves chat/worktime-shaped entries and deletes legacy', () => {
    const storage = fakeStorage({ 'k:legacy': '{"items":[1]}' });
    expect(claimLegacyEntry(storage, 'k:wide', 'k:legacy')).toBe('{"items":[1]}');
    expect(storage.map.get('k:wide')).toBe('{"items":[1]}');
    expect(storage.map.has('k:legacy')).toBe(false);
    // second vault with same legacy key finds nothing
    expect(claimLegacyEntry(storage, 'k:wideB', 'k:legacy')).toBeNull();
  });

  it('chat restore/save and worktime claim through the helper', () => {
    expect(read('src/app/assistant/chat.ts')).toMatch(/claimLegacyEntry/);
    expect(read('src/shell/ChronoTimetable.tsx')).toMatch(/claimLegacyEntry/);
  });
});

describe('1722 P2 print scrub drops concealed icon', () => {
  it('masked link carries no icon or alt text; restore brings both back', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<a class="page-link is-missing" data-page-id="" href="#">' +
      '<img class="page-link-icon" alt=":acme-seal:">Client Acme v Beta</a>';
    const restore = scrubPrintPageLinks(root, () => null);
    expect(root.innerHTML).not.toContain('acme-seal');
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toBe('Missing page');
    restore();
    expect(root.querySelector('img')?.getAttribute('alt')).toBe(':acme-seal:');
    expect(root.textContent).toContain('Client Acme v Beta');
  });
});
