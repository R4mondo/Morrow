// Patrol 1752 (kimi26): two failure-path holes.
// 1. claimLegacyEntry / customCss trust claim packed setItem(wide)
//    and legacy removal in one try: a QuotaExceeded setItem left the
//    legacy 32-bit scope entry in place forever, so a colliding
//    vault kept inheriting Demo mode / CSS trust on every touch.
//    Legacy removal must not depend on the wide write succeeding.
// 2. An encrypted marker over a base64-token body served to a peer
//    (and wrote inbound) even with an explicit L3 stamp, because the
//    ciphertext-shape branch ran before the explicit-level check.
//    Real encryptPage headers carry no classification, so an
//    explicit L3 (or bogus = L3) can only be hand-added: it wins.
import { describe, expect, it } from 'vitest';
import {
  aiModeKey,
  claimLegacyEntry,
  legacyVaultScope,
  readAiModeFor,
  vaultScope,
} from './vaultSettings';
import { customCssTrusted, trustCustomCss, untrustCustomCss } from '../app/customCss';
import { guardIncomingSyncFile } from '../core/syncGate';

const A = '/Users/x/Cases/Matter-94308';
const B = '/Users/x/Cases/Matter-487656'; // legacy-collides with A

function quotaStorage(seed: Record<string, string> = {}, failWhen?: (v: string) => boolean) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!failWhen || failWhen(value)) throw new Error('QuotaExceededError');
      map.set(key, value);
    },
    removeItem: (key: string) => void map.delete(key),
  };
}

describe('1752 legacy claim under quota failure', () => {
  it('claimLegacyEntry: setItem throws, legacy still deleted, collider gets nothing', () => {
    const legacyKey = aiModeKey(legacyVaultScope(A));
    const storage = quotaStorage({ [legacyKey]: 'demo' });
    // honoured this once for the owner...
    expect(readAiModeFor(storage, vaultScope(A), false, legacyVaultScope(A))).toBe('demo');
    // ...but the legacy entry is gone even though the wide write failed
    expect(storage.map.has(legacyKey)).toBe(false);
    expect(storage.map.has(aiModeKey(vaultScope(A)))).toBe(false);
    // colliding vault B can no longer inherit Demo/cloud
    expect(readAiModeFor(storage, vaultScope(B), false, legacyVaultScope(B))).toBe('local');
  });

  it('claimLegacyEntry direct: wide present + quota, stale legacy deleted', () => {
    const storage = quotaStorage({ wide: 'local', legacy: 'demo' });
    expect(claimLegacyEntry(storage, 'wide', 'legacy')).toBe('local');
    expect(storage.map.has('legacy')).toBe(false);
  });

  it('customCssTrusted: every setItem throws, legacy trust still removed', () => {
    const storage = quotaStorage({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A), 'wother']),
    });
    expect(customCssTrusted(storage, A)).toBe(true); // this once
    const raw = storage.map.get('morrow.customCssTrusted');
    const scopes = raw ? (JSON.parse(raw) as string[]) : [];
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(customCssTrusted(storage, B)).toBe(false);
  });

  it('customCssTrusted: marginal quota (wide write fails, smaller strip succeeds) keeps others', () => {
    const storage = quotaStorage(
      { 'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A), 'wother']) },
      (value) => value.includes(vaultScope(A)),
    );
    expect(customCssTrusted(storage, A)).toBe(true);
    const scopes = JSON.parse(storage.map.get('morrow.customCssTrusted')!) as string[];
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(scopes).toContain('wother');
    expect(customCssTrusted(storage, B)).toBe(false);
  });

  it('untrustCustomCss under quota: revocation still removes legacy', () => {
    const storage = quotaStorage({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A), vaultScope(A)]),
    });
    untrustCustomCss(storage, A);
    const raw = storage.map.get('morrow.customCssTrusted');
    const scopes = raw ? (JSON.parse(raw) as string[]) : [];
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(customCssTrusted(storage, A)).toBe(false);
    expect(customCssTrusted(storage, B)).toBe(false);
  });

  it('trustCustomCss under quota: legacy entry does not survive for the collider', () => {
    const storage = quotaStorage({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope(A)]),
    });
    trustCustomCss(storage, A);
    const raw = storage.map.get('morrow.customCssTrusted');
    const scopes = raw ? (JSON.parse(raw) as string[]) : [];
    expect(scopes).not.toContain(legacyVaultScope(A));
    expect(customCssTrusted(storage, B)).toBe(false);
  });
});

describe('1752 explicit L3 overrides encrypted shape (inbound)', () => {
  const cipherBody = 'This page is encrypted with a password in Morrow.\n\nY2lwaGVy\n';
  it('marker + classification L3 + token body is withheld inbound', () => {
    const text = `---\nmorrow-encrypted: aes-256-gcm\nclassification: L3\nsalt: AA==\niv: AA==\n---\n${cipherBody}`;
    expect(guardIncomingSyncFile('Page.md', text, null).action).toBe('withhold');
  });
  it('marker + tags l3 + token body is withheld inbound', () => {
    const text = `---\nmorrow-encrypted: aes-256-gcm\ntags: [l3]\nsalt: AA==\niv: AA==\n---\n${cipherBody}`;
    expect(guardIncomingSyncFile('Page.md', text, null).action).toBe('withhold');
  });
  it('real ciphertext shape (no stamp) still writes inbound', () => {
    const text = `---\nmorrow-encrypted: aes-256-gcm\nkdf: pbkdf2-sha256\niterations: 600000\nsalt: AA==\niv: AA==\n---\n${cipherBody}`;
    expect(guardIncomingSyncFile('Page.md', text, null).action).toBe('write');
  });
});
