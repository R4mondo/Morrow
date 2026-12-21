// S10 (0822+0852): settings that carry consent or case meaning are
// scoped per vault. The AI mode (Demo = cloud endpoint) and the demo
// clock used to be one global localStorage choice: picking Demo in
// the synthetic demo vault silently carried cloud mode into a real
// case vault, and a fresh real vault defaulted to Demo with the
// board clock pinned to the seed date. Now each vault has its own
// stored choice, a real vault defaults to Local + real today, and
// only a synthetic vault defaults to Demo + the seed date. The scope
// is a hash of the vault location, so the path itself is not stored.
//
// Patrol 1712: the scope was 32-bit FNV — a birthday search over
// real-shaped paths finds colliding vaults in ~5e5 tries, and a
// collision reads one vault's Demo choice / CSS trust / saved chat
// as another's. The scope is now 64-bit FNV-1a (w-prefixed); stored
// legacy scopes (v-prefixed) are dual-recognized on read during the
// migration window, new writes always use the wide scope, and
// revocation/clearing removes both so nothing resurrects.
// Patrol 1722: dual-recognition without cleanup left the collision
// alive forever — first touch claims the legacy entry into the wide
// scope and deletes the legacy one, so after the owning vault opens
// once, a colliding vault finds nothing to read.
// Patrol 1752 P2, first-touch calibre stated plainly: the legacy
// entry is keyed by the 32-bit hash alone and carries no path
// binding, so nothing can tell the owning vault from a colliding
// one. Whichever opens first claims the entry (Demo mode, CSS
// trust, saved chat, work time); if the collider is first, it
// inherits the choice once and the owner afterwards gets the
// default. That is accepted, not accidental: the alternative —
// refusing every legacy entry — would reset every vault's stored
// choices on upgrade to defend a pair that must both collide on
// 32 bits and open in the wrong order before the owner has opened
// once since the widening. Either way the legacy entry is deleted
// on that first touch, so the exposure is one claim, never a
// standing inheritance; new writes are 64-bit scoped.
import type { AiMode } from './ai';
import { DEFAULT_DEMO_DATE, REAL_TODAY } from './data';

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** stable per-vault scope id; null location = the unlocated (web) vault */
export function vaultScope(location: string | null): string {
  const bytes = new TextEncoder().encode(location ?? 'unlocated');
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `w${hash.toString(36)}`;
}

/** the pre-1712 32-bit scope, recognized on read for migration only */
export function legacyVaultScope(location: string | null): string {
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
const LEGACY_UNLOCATED_SCOPE = legacyVaultScope(null);

export const aiModeKey = (scope: string): string => `whoop-ai-mode:${scope}`;
export const demoClockKey = (scope: string): string => `whoop-demo-today:${scope}`;

/**
 * Claim a legacy-scoped entry for the wide scope: the wide value
 * wins, a legacy-only value moves to the wide key, and the legacy
 * key is always deleted (patrol 1722), independently of the wide
 * write succeeding (patrol 1752). Returns the effective raw value,
 * honoured this once even when storage is full. First touch wins
 * by design — see the first-touch calibre note at the top of this
 * file: a colliding vault that touches first claims the entry.
 */
export function claimLegacyEntry(
  storage: SettingsStorage | null,
  wideKey: string,
  legacyKey: string | null,
): string | null {
  if (!storage) return null;
  const current = storage.getItem(wideKey);
  if (!legacyKey || legacyKey === wideKey) return current;
  const legacy = storage.getItem(legacyKey);
  if (legacy === null) return current;
  try {
    if (current === null) storage.setItem(wideKey, legacy);
  } catch {
    // patrol 1752: a full storage (QuotaExceeded) must not keep the
    // legacy entry alive for a colliding vault to inherit forever;
    // the wide write may lose the migrated value, the legacy delete
    // below is independent of it
  }
  try {
    storage.removeItem(legacyKey);
  } catch {
    // storage unavailable: value still honoured this once
  }
  return current ?? legacy;
}

function readScoped(
  storage: SettingsStorage | null,
  keyOf: (scope: string) => string,
  scope: string,
  legacyScope?: string,
): string | null {
  return claimLegacyEntry(storage, keyOf(scope), legacyScope ? keyOf(legacyScope) : null);
}

const isUnlocated = (scope: string, legacyScope?: string): boolean =>
  scope === UNLOCATED_SCOPE || legacyScope === LEGACY_UNLOCATED_SCOPE;

export function readAiModeFor(
  storage: SettingsStorage | null,
  scope: string,
  synthetic: boolean,
  legacyScope?: string,
): AiMode {
  try {
    const stored = readScoped(storage, aiModeKey, scope, legacyScope);
    // patrol 1322 P1: unlocated vaults share one scope, so a stored
    // Demo choice must not carry into a real unlocated vault; a
    // stored Local is safe to honour everywhere
    if (stored === 'local') return stored;
    if (stored === 'demo' && (synthetic || !isUnlocated(scope, legacyScope))) return stored;
  } catch {
    // storage unavailable: fall through to the vault-kind default
  }
  return synthetic ? 'demo' : 'local';
}

export function readDemoClockFor(
  storage: SettingsStorage | null,
  scope: string,
  synthetic: boolean,
  legacyScope?: string,
): string {
  try {
    const stored = readScoped(storage, demoClockKey, scope, legacyScope);
    if (stored === REAL_TODAY) return '';
    // same unlocated sharing: a pinned demo date stays in the demo
    if (stored && (synthetic || !isUnlocated(scope, legacyScope))) return stored;
  } catch {
    // storage unavailable: fall through to the vault-kind default
  }
  return synthetic ? DEFAULT_DEMO_DATE : '';
}
