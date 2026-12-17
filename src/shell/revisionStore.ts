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
  const coherent = marked !== null && pending !== null;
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
    if (parsed.version !== 1 || !parsed.docs || typeof parsed.docs !== 'object')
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
 * Read-modify-write over the whole sidecar, serialised through a
 * queue so two documents' saves cannot clobber each other.
 */
export class RevisionStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly adapter: RevisionStoreAdapter) {}

  async load(docId: string): Promise<DocRevisionState> {
    const docs = parseRevisionStore(await this.adapter.read());
    return docs[docId] ?? { ...DEFAULT_DOC_REVISIONS };
  }

  save(docId: string, state: DocRevisionState): Promise<void> {
    const run = async () => {
      const docs = parseRevisionStore(await this.adapter.read());
      // prune fully-default entries so the sidecar does not grow forever
      if (state.marked === null && state.pending === null && state.tracking)
        delete docs[docId];
      else docs[docId] = state;
      await this.adapter.write(serializeRevisionStore(docs));
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
