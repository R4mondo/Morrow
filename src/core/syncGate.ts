// S4 (0322+0522): the classification gate for files arriving over LAN
// sync, applied to the bytes before they are written to disk. The S2
// external-stamp quarantine lives in session memory only, so a synced
// file claiming L0 (or a hash-conflict winner replacing ciphertext /
// an L3 page with a plaintext downgrade) landed on disk as written and
// a restart trusted it. Here the quarantine is persisted into the file
// itself: a downgrade or a new low-level claim is rewritten to L3 with
// the claimed level kept as importedClassificationClaim for the
// banner release, synthetic and forged claim stamps are stripped
// (synthetic never copies), and plaintext never replaces ciphertext.
import { readEncrypted } from './crypto';
import { joinFrontmatter, readTags, splitFrontmatter, updateFrontmatter } from './vault/frontmatter';

export type SyncGateResult =
  | { action: 'write'; text: string }
  | { action: 'withhold'; reason: string };

const RANK: Record<string, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

interface Stamps {
  /** highest explicit level claimed, null when unmarked */
  explicit: number | null;
  synthetic: boolean;
  claim: boolean;
}

// exported for the milestone-13 dual-end corpus differential
// (fixtures/yaml-stamp-corpus.json): the TS grading the Rust peer
// gate is diffed against, case by case
export function stampsOf(data: Record<string, unknown> | null): Stamps {
  let explicit: number | null = null;
  let synthetic = false;
  let claim = false;
  const consider = (raw: unknown) => {
    const value = String(raw ?? '').trim().toUpperCase();
    if (!value) return;
    const rank = value in RANK ? RANK[value]! : 3;
    if (explicit === null || rank > explicit) explicit = rank;
  };
  for (const [key, value] of Object.entries(data ?? {})) {
    const name = key.toLowerCase();
    if (name === 'classification')
      for (const item of Array.isArray(value) ? value : [value]) consider(item);
    else if (name === 'synthetic')
      synthetic = value === true || String(value ?? '').trim().toLowerCase() === 'true';
    else if (name === 'importedclassificationclaim') claim = true;
    else if (name === 'tags' || name === 'tag')
      for (const tag of readTags(value)) {
        const match = /^l([0-3])$/i.exec(tag.trim());
        if (match) consider(`L${match[1]}`);
      }
  }
  return { explicit, synthetic, claim };
}

const effective = (stamps: Stamps): number => stamps.explicit ?? 3;

function isPage(path: string): boolean {
  return path.toLowerCase().endsWith('.md') && !path.toLowerCase().startsWith('.trash/');
}

// C3: the only non-page files that may cross LAN sync, mirroring the
// outbound gate in vault.rs (peer_file_base64). Everything else —
// canvas, attachments, workspace/review/calendars bookkeeping, the
// disclosure log — is unstamped content the outbound gate withholds,
// so inbound withholds it too instead of letting a peer overwrite it
// whole-file.
const SHARED_BOOKKEEPING = new Set([
  '.morrowignore',
  '.morrow/property-types.json',
  '.morrow/tag-colors.json',
  '.morrow/sidebar-sections.json',
]);

export function isSharedBookkeeping(path: string): boolean {
  return SHARED_BOOKKEEPING.has(path) || path.startsWith('.morrow/emoji/');
}

/**
 * The encrypted marker alone is file-authored: a page can claim
 * morrow-encrypted over a plaintext body and wave itself through as
 * ciphertext. Only the shape encryptPage actually writes — the notice
 * line, then base64 — counts as encrypted at this gate.
 */
function isCiphertext(text: string): boolean {
  const header = readEncrypted(text);
  if (!header) return false;
  const lines = header.body.split('\n').map((line) => line.trim()).filter(Boolean);
  const payload = lines[0]?.startsWith('This page is encrypted') ? lines.slice(1) : lines;
  return payload.length > 0 && payload.every((line) => /^[A-Za-z0-9+/]+={0,2}$/.test(line));
}

/**
 * Decide what may be written for one file pulled from a paired peer.
 * `local` is this computer's current text for the path, or null when
 * the file is new here. Non-page files carry no stamps: only shared
 * bookkeeping passes, the rest is withheld (C3).
 */
export function guardIncomingSyncFile(
  path: string,
  incoming: string,
  local: string | null,
): SyncGateResult {
  if (!isPage(path)) {
    return isSharedBookkeeping(path)
      ? { action: 'write', text: incoming }
      : { action: 'withhold', reason: 'unstamped content does not cross LAN sync' };
  }
  const incomingEncrypted = isCiphertext(incoming);
  if (local !== null && isCiphertext(local) && !incomingEncrypted)
    return { action: 'withhold', reason: 'plaintext would replace an encrypted page' };
  if (incomingEncrypted) {
    // patrol 1752: an explicit L3 stamp overrides the ciphertext
    // shape — encryptPage headers carry no classification, so the
    // combination is hand-added and the stamp is the author's word
    const stamps = stampsOf(splitFrontmatter(incoming).data);
    if (stamps.explicit !== null && stamps.explicit >= 3)
      return { action: 'withhold', reason: 'explicit L3 stamp on an encrypted-shape page' };
    return { action: 'write', text: incoming };
  }

  const split = splitFrontmatter(incoming);
  if (split.error)
    return { action: 'withhold', reason: 'incoming frontmatter could not be read' };
  const stamps = stampsOf(split.data);
  const localRank = local === null ? null : effective(stampsOf(splitFrontmatter(local).data));
  const quarantine =
    stamps.explicit !== null &&
    stamps.explicit < 3 &&
    (localRank === null || stamps.explicit < localRank);
  // a forged encrypted marker over plaintext is stripped, so the page
  // lands as the ordinary (quarantined) page it is, not a locked page
  // hiding readable text
  const forgedMarker = readEncrypted(incoming) !== null;
  if (!quarantine && !stamps.synthetic && !stamps.claim && !forgedMarker)
    return { action: 'write', text: incoming };
  if (!split.data) return { action: 'withhold', reason: 'stamps could not be rewritten' };

  const after: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(split.data)) {
    const name = key.toLowerCase();
    if (name === 'synthetic' || name === 'importedclassificationclaim') continue;
    if (
      forgedMarker &&
      ['morrow-encrypted', 'kdf', 'iterations', 'salt', 'iv'].includes(name)
    )
      continue;
    if (quarantine && name === 'classification') continue;
    if (quarantine && (name === 'tags' || name === 'tag')) {
      const kept = readTags(value).filter((tag) => !/^l[0-2]$/i.test(tag.trim()));
      if (kept.length) after[key] = kept;
      continue;
    }
    after[key] = value;
  }
  if (quarantine) {
    after.classification = 'L3';
    after.importedClassificationClaim = `L${stamps.explicit}`;
  }
  const text =
    updateFrontmatter(split.yaml, split.data, after, split.body) ??
    joinFrontmatter(after, split.body);
  // the rewrite must read back fail-closed, or nothing is written
  const check = stampsOf(splitFrontmatter(text).data);
  if (check.synthetic || readEncrypted(text) !== null || (quarantine && effective(check) < 3))
    return { action: 'withhold', reason: 'stamp rewrite did not verify' };
  return { action: 'write', text };
}

/**
 * A peer's deletion propagates only for content that could have left
 * this computer anyway: an encrypted, L3/unmarked or canvas page is
 * never deleted here because another computer deleted its copy.
 * `localExists` separates "not here" from "here but unreadable"
 * (C3: the unreadable case used to fail open and delete an L3 page),
 * and withheld kinds never delete on manifest absence (C2: the peer
 * manifest is gate-filtered, so they always look deleted there).
 */
export function guardSyncDelete(
  path: string,
  local: string | null,
  localExists = local !== null,
): boolean {
  if (!localExists) return true;
  if (isSharedBookkeeping(path)) return true;
  if (!isPage(path)) return false;
  if (local === null) return false;
  if (isCiphertext(local)) return false;
  return effective(stampsOf(splitFrontmatter(local).data)) < 3;
}
