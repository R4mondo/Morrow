// Persistent pending-revision state for the Whoop shell (M2).
//
// Pending tracked changes live in a vault meta sidecar
// (`.morrow/whoop-revisions.json`, IndexedDB meta on web) keyed by
// document id — not in component state. Switching documents, closing
// the tab or refreshing must not silently drop a pending revision
// (GLM revision audit P0-1), and one document's pending revision can
// never surface on another (P0-2: the store is keyed, and Shell also
// mounts DocRevisions with key={open.id}).
//
// The marked text itself is stored (it is the revision markup, same
// sensitivity as the document it annotates and kept in the same vault
// meta store). The base text is stored only as a hash: enough to tell
// "rejected, vault already says this" from "accepted, write it back"
// without a second plaintext copy of the document.

import { hasRevisions, parseRevisions, plainText } from './trackchanges';

export const REVISIONS_FILE = 'whoop-revisions.json';

export interface PendingRevision {
  revisionIds: string[];
  /** page.updatedAt when the suggestion was made (staleness signal) */
  baseVersion: number;
  /** hashText() of the plain document text the suggestion was made on */
  baseHash: string;
  from: string;
  to: string;
  suggestedAt: string; // ISO 8601
  /** Who made the pending revision. 'ai': vault holds the original,
   *  Accept writes `to` in. 'user' (typing, demo-closure 2026-12-20):
   *  vault already holds the typed final text, Reject writes the
   *  original back. Absent in legacy sidecars = 'ai'. */
  origin?: 'ai' | 'user';
  /** S8 (0422 P1-1): hashText() of the vault plain text while this
   *  revision is pending (AI: the original; typing: latest typed
   *  final). Resolve compares the live vault against it — typing or
   *  an external edit under a pending revision conflicts instead of
   *  being silently overwritten by Accept/Reject. Absent in legacy
   *  sidecars: resolve falls back to original/final of the marked. */
  vaultHash?: string;
}

export interface DocRevisionState {
  /** marked text carrying revision markup; null when nothing pending */
  marked: string | null;
  pending: PendingRevision | null;
  /** per-document Track Changes switch, persisted */
  tracking: boolean;
}

export const DEFAULT_DOC_REVISIONS: DocRevisionState = {
  marked: null,
  pending: null,
  tracking: true,
};

/** FNV-1a 32-bit, hex. Identity check only — not a security hash. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function sanePending(value: unknown): PendingRevision | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<PendingRevision>;
  if (
    !Array.isArray(p.revisionIds) ||
    !p.revisionIds.every((x) => typeof x === 'string') ||
    typeof p.baseVersion !== 'number' ||
    typeof p.baseHash !== 'string' ||
    typeof p.from !== 'string' ||
    typeof p.to !== 'string' ||
    typeof p.suggestedAt !== 'string'
  )
    return null;
  return {
    revisionIds: p.revisionIds,
    baseVersion: p.baseVersion,
    baseHash: p.baseHash,
    from: p.from,
    to: p.to,
    suggestedAt: p.suggestedAt,
    ...(p.origin === 'user' || p.origin === 'ai' ? { origin: p.origin } : {}),
    ...(typeof p.vaultHash === 'string' ? { vaultHash: p.vaultHash } : {}),
  };
}

function saneDocState(value: unknown): DocRevisionState | null {
  if (!value || typeof value !== 'object') return null;
  const d = value as Partial<DocRevisionState>;
  const marked = typeof d.marked === 'string' ? d.marked : null;
  const pending = sanePending(d.pending);
  // a pending record without its markup (or markup claiming a pending
  // record that failed validation) is not trustworthy: drop the pair,
  // keep the tracking switch
  // marked must actually carry revision markup: a clean text paired
  // with a pending record (e.g. a refused write-back that stored the
  // accepted text) would show as accepted while pending forever
  // wave4: the pending record must describe the marked revisions the
  // arbitrator actually sees — ids, deleted/inserted wording and the
  // base hash of the original text. A sidecar whose pending.from/to or
  // baseHash was tampered with (imported/shared vault) otherwise turns
  // Accept into writing unseen text, and Reject into an accept.
  const revisions = marked !== null ? parseRevisions(marked) : [];
  const coherent =
    marked !== null &&
    pending !== null &&
    hasRevisions(marked) &&
    revisions.length > 0 &&
    revisions.map((r) => r.id).join('\u0000') === pending.revisionIds.join('\u0000') &&
    revisions.map((r) => r.deleted ?? '').join('') === pending.from &&
    revisions.map((r) => r.inserted ?? '').join('') === pending.to &&
    hashText(plainText(marked, 'original')) === pending.baseHash;
  return {
    marked: coherent ? marked : null,
    pending: coherent ? pending : null,
    tracking: d.tracking !== false,
  };
}

/**
 * Parse the sidecar. Anything unusable yields an empty store rather
 * than throwing; an unknown future version is never guessed at.
 */
export function parseRevisionStore(
  text: string | null,
): Record<string, DocRevisionState> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as { version?: unknown; docs?: unknown };
    if (
    !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
    parsed.version !== 1 || !parsed.docs || typeof parsed.docs !== 'object' ||
    Array.isArray(parsed.docs)
  )
      return {};
    const out: Record<string, DocRevisionState> = {};
    for (const [id, value] of Object.entries(parsed.docs)) {
      const state = saneDocState(value);
      if (state) out[id] = state;
    }
    return out;
  } catch {
    return {};
  }
}

export class RevisionStoreCorruptError extends Error {}

/**
 * Strict parse for load/save: a missing sidecar is an empty store, but
 * a present-yet-unreadable one (bad JSON, unsupported version) throws
 * instead of silently reading as empty — otherwise the next save
 * would overwrite every document's pending revisions without a trace.
 */
export function parseRevisionStoreStrict(
  text: string | null,
): Record<string, DocRevisionState> {
  if (text === null) return {};
  if (text === '')
    throw new RevisionStoreCorruptError(
      'whoop-revisions.json is empty; pending revisions were left untouched',
    );
  let parsed: { version?: unknown; docs?: unknown };
  try {
    parsed = JSON.parse(text) as { version?: unknown; docs?: unknown };
  } catch {
    throw new RevisionStoreCorruptError(
      'whoop-revisions.json is not valid JSON; pending revisions were left untouched',
    );
  }
  if (
    !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
    parsed.version !== 1 || !parsed.docs || typeof parsed.docs !== 'object' ||
    Array.isArray(parsed.docs)
  )
    throw new RevisionStoreCorruptError(
      `whoop-revisions.json has unsupported version ${String(parsed.version)}; pending revisions were left untouched`,
    );
  const out: Record<string, DocRevisionState> = {};
  for (const [id, value] of Object.entries(parsed.docs)) {
    const state = saneDocState(value);
    if (state) out[id] = state;
  }
  return out;
}

export function serializeRevisionStore(
  docs: Record<string, DocRevisionState>,
): string {
  return JSON.stringify({ version: 1, docs });
}

export interface RevisionStoreAdapter {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

/**
 * Read-modify-write over the whole sidecar. The queue is shared by
 * ALL instances: Shell mounts a fresh store per document
 * (key={open.id}), so a per-instance queue would let document A's
 * in-flight save and document B's save read the same snapshot and
 * clobber each other on write. Loads join the same queue so a load
 * never reads a snapshot older than a save already issued.
 */
let sharedQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const next = sharedQueue.then(run, run);
  sharedQueue = next.catch(() => undefined);
  return next;
}

export class RevisionStore {
  constructor(private readonly adapter: RevisionStoreAdapter) {}

  load(docId: string): Promise<DocRevisionState> {
    return enqueue(async () => {
      const docs = parseRevisionStoreStrict(await this.adapter.read());
      return docs[docId] ?? { ...DEFAULT_DOC_REVISIONS };
    });
  }

  save(docId: string, state: DocRevisionState): Promise<void> {
    return enqueue(async () => {
      // strict: a corrupt/unsupported sidecar refuses the save rather
      // than being silently overwritten with only this document
      const docs = parseRevisionStoreStrict(await this.adapter.read());
      // prune fully-default entries so the sidecar does not grow forever
      if (state.marked === null && state.pending === null && state.tracking)
        delete docs[docId];
      else docs[docId] = state;
      await this.adapter.write(serializeRevisionStore(docs));
    });
  }
}
