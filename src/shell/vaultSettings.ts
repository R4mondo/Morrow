// S10 (0822+0852): settings that carry consent or case meaning are
// scoped per vault. The AI mode (Demo = cloud endpoint) and the demo
// clock used to be one global localStorage choice: picking Demo in
// the synthetic demo vault silently carried cloud mode into a real
// case vault, and a fresh real vault defaulted to Demo with the
// board clock pinned to the seed date. Now each vault has its own
// stored choice, a real vault defaults to Local + real today, and
// only a synthetic vault defaults to Demo + the seed date. The scope
// is a hash of the vault location, so the path itself is not stored.
import type { AiMode } from './ai';
import { DEFAULT_DEMO_DATE, REAL_TODAY } from './data';

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** stable per-vault scope id; null location = the unlocated (web) vault */
export function vaultScope(location: string | null): string {
  const text = location ?? 'unlocated';
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `v${(hash >>> 0).toString(36)}`;
}

/** the shared scope every unlocated (web/memory) vault hashes to */
export const UNLOCATED_SCOPE = vaultScope(null);

export const aiModeKey = (scope: string): string => `whoop-ai-mode:${scope}`;
export const demoClockKey = (scope: string): string => `whoop-demo-today:${scope}`;

export function readAiModeFor(
  storage: SettingsStorage | null,
  scope: string,
  synthetic: boolean,
): AiMode {
  try {
    const stored = storage?.getItem(aiModeKey(scope));
    // patrol 1322 P1: unlocated vaults share one scope, so a stored
    // Demo choice must not carry into a real unlocated vault; a
    // stored Local is safe to honour everywhere
    if (stored === 'local') return stored;
    if (stored === 'demo' && (synthetic || scope !== UNLOCATED_SCOPE)) return stored;
  } catch {
    // storage unavailable: fall through to the vault-kind default
  }
  return synthetic ? 'demo' : 'local';
}

export function readDemoClockFor(
  storage: SettingsStorage | null,
  scope: string,
  synthetic: boolean,
): string {
  try {
    const stored = storage?.getItem(demoClockKey(scope));
    if (stored === REAL_TODAY) return '';
    // same unlocated sharing: a pinned demo date stays in the demo
    if (stored && (synthetic || scope !== UNLOCATED_SCOPE)) return stored;
  } catch {
    // storage unavailable: fall through to the vault-kind default
  }
  return synthetic ? DEFAULT_DEMO_DATE : '';
}
