// Append-only disclosure log for the Whoop Whoop shell.
//
// Every AI action and every shell edit appends one line. The API surface is
// append + read + verify only: there is deliberately no update or delete.
// Each entry carries the hash of the previous one, so editing or removing a
// past line breaks the chain and is detected on read. (The vault owner can
// still rewrite the file on disk — the chain makes that evident, not
// impossible. That is the honest guarantee a local file can give.)
//
// Stored via session meta: `.morrow/whoop-disclosure.jsonl` in a vault
// folder, the meta store in IndexedDB on web. One JSON object per line.
//
// Tail truncation: a hash chain alone cannot detect deletion of the
// last N lines (the remaining prefix is still self-consistent), so the
// chain tail {seq, hash} is also anchored in a separate meta file
// (whoop-disclosure-anchor.json) written on every append. Verification
// compares the log against the anchor; truncating the log without also
// rewriting the anchor is detected, and appends refuse to continue on
// a mismatch. Honest limit: someone with write access to both files
// can still rewrite both consistently (no key/HMAC anchor yet), and a
// pre-anchor legacy log is anchored at its first append after upgrade.

export const DISCLOSURE_FILE = 'whoop-disclosure.jsonl';
export const DISCLOSURE_ANCHOR_FILE = 'whoop-disclosure-anchor.json';

// 'system' is for the workspace itself (e.g. the web demo seeding its
// synthetic case) — never for an edit or an AI call, which stay user/ai
export type DisclosureActor = 'user' | 'ai' | 'system';

export interface DisclosureEntry {
  seq: number;
  ts: string; // ISO 8601
  actor: DisclosureActor;
  kind: string; // e.g. 'edit', 'create', 'ai.ask', 'ai.result'
  summary: string;
  prev: string; // hash of previous entry, 'GENESIS' for the first
  hash: string;
}

export interface DisclosureAdapter {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** tail anchor in a separate store; omit only in tests/legacy adapters */
  readAnchor?: () => Promise<string | null>;
  writeAnchor?: (text: string) => Promise<void>;
}

export interface DisclosureAnchor {
  seq: number;
  hash: string;
}

export function parseAnchor(text: string | null): DisclosureAnchor | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<DisclosureAnchor>;
    if (typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) && parsed.seq >= 0 && typeof parsed.hash === 'string' && parsed.hash) {
      return { seq: parsed.seq, hash: parsed.hash };
    }
  } catch {
    /* malformed anchor is treated as a broken chain by callers */
  }
  return null;
}

const GENESIS = 'GENESIS';

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hashInput(e: Omit<DisclosureEntry, 'hash'>): string {
  return JSON.stringify([e.seq, e.ts, e.actor, e.kind, e.summary, e.prev]);
}

export function parseDisclosure(text: string | null): DisclosureEntry[] {
  if (!text) return [];
  const entries: DisclosureEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as DisclosureEntry;
    entries.push(parsed);
  }
  return entries;
}

export async function verifyDisclosure(
  entries: DisclosureEntry[],
  anchor?: DisclosureAnchor | null,
): Promise<boolean> {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.seq !== i + 1 || e.prev !== prev) return false;
    if ((await sha256(hashInput(e))) !== e.hash) return false;
    prev = e.hash;
  }
  // tail anchor: length and last hash must match exactly, so deleting
  // lines from the end (or appending unanchored lines) is detected
  if (anchor) {
    if (entries.length !== anchor.seq) return false;
    const tail = entries.length ? entries[entries.length - 1]!.hash : GENESIS;
    if (tail !== anchor.hash) return false;
  }
  return true;
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/**
 * One-click human-readable export of the log (Disclosure Log.md).
 * The .jsonl remains the source of truth; this rendering states the chain
 * verdict at export time so a reader need not trust the table alone.
 */
export function disclosureMarkdown(
  entries: DisclosureEntry[],
  chainOk: boolean,
  generatedAt = new Date(),
): string {
  const lines = [
    '# Disclosure Log',
    '',
    `Generated ${generatedAt.toISOString()} from the append-only log (${DISCLOSURE_FILE}).`,
    `Entries: ${entries.length} · Hash chain: ${chainOk ? 'verified' : 'BROKEN — do not rely on this log'}`,
    '',
    'Every AI action and every edit in the workspace appends one line; entries',
    'cannot be edited or deleted through the app, and each carries the hash of',
    'the previous entry, so tampering with a past line breaks the chain.',
    'Decision-making remains with the tribunal. Synthetic demo data only.',
    '',
  ];
  if (entries.length === 0) {
    lines.push('No entries yet.', '');
  } else {
    lines.push('| # | Time (UTC) | Actor | Kind | Summary | Hash |', '|---|---|---|---|---|---|');
    for (const e of entries) {
      lines.push(
        `| ${e.seq} | ${e.ts.slice(0, 19).replace('T', ' ')} | ${e.actor} | ${cell(e.kind)} | ${cell(e.summary)} | \`${e.hash.slice(0, 12)}\` |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

export class DisclosureLog {
  private queue: Promise<unknown> = Promise.resolve();
  // identical edit/create/export lines in quick succession collapse to
  // one (canvas save fires twice per drag; a double-clicked Add or
  // export is one action). The dedup state lives here, on the log
  // instance that survives renders, not in a render-local variable in
  // the shell; the window starts when the append succeeds, so a failed
  // append never occupies it and an identical retry still lands.
  // Different summaries are never collapsed, and AI kinds
  // (ai.ask/ai.result above all) are never deduped: every AI call is
  // recorded, however similar to the last.
  private readonly recentEdits = new Map<
    string,
    { pending: Promise<DisclosureEntry> } | { at: number; entry: DisclosureEntry }
  >();
  private readonly now: () => number;
  private readonly dedupWindowMs: number;

  constructor(
    private readonly adapter: DisclosureAdapter,
    opts: { now?: () => number; dedupWindowMs?: number } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.dedupWindowMs = opts.dedupWindowMs ?? 3000;
  }

  async entries(): Promise<DisclosureEntry[]> {
    return parseDisclosure(await this.adapter.read());
  }

  async verify(): Promise<boolean> {
    const entries = await this.entries();
    if (!this.adapter.readAnchor) return verifyDisclosure(entries);
    const anchorText = await this.adapter.readAnchor();
    const anchor = parseAnchor(anchorText);
    // a present-but-malformed anchor is tampering/corruption, not legacy
    if (anchorText && !anchor) return false;
    return verifyDisclosure(entries, anchor);
  }

  append(actor: DisclosureActor, kind: string, summary: string): Promise<DisclosureEntry> {
    if (kind !== 'edit' && kind !== 'create' && kind !== 'export') {
      return this.appendNow(actor, kind, summary);
    }
    const key = `${actor}:${kind}:${summary}`;
    const recent = this.recentEdits.get(key);
    if (recent && 'pending' in recent) return recent.pending;
    if (recent && this.now() - recent.at < this.dedupWindowMs) {
      return Promise.resolve(recent.entry);
    }
    const pending = this.appendNow(actor, kind, summary).then(
      (entry) => {
        this.recentEdits.set(key, { at: this.now(), entry });
        return entry;
      },
      (error: unknown) => {
        // failure leaves no dedup trace: the same edit can be retried
        this.recentEdits.delete(key);
        throw error;
      },
    );
    this.recentEdits.set(key, { pending });
    if (this.recentEdits.size > 64) {
      for (const [k, v] of this.recentEdits) {
        if (!('pending' in v) && this.now() - v.at >= this.dedupWindowMs) this.recentEdits.delete(k);
      }
    }
    return pending;
  }

  // appends are serialised so concurrent edits cannot fork the chain
  private appendNow(actor: DisclosureActor, kind: string, summary: string): Promise<DisclosureEntry> {
    const task = this.queue.then(async () => {
      const existing = await this.adapter.read();
      const entries = parseDisclosure(existing);
      let anchor: DisclosureAnchor | null = null;
      if (this.adapter.readAnchor) {
        const anchorText = await this.adapter.readAnchor();
        anchor = parseAnchor(anchorText);
        if (anchorText && !anchor) {
          throw new Error('Disclosure log anchor is unreadable; refusing to append.');
        }
      }
      if (!(await verifyDisclosure(entries, anchor))) {
        throw new Error('Disclosure log chain is broken; refusing to append.');
      }
      const base: Omit<DisclosureEntry, 'hash'> = {
        seq: entries.length + 1,
        ts: new Date().toISOString(),
        actor,
        kind,
        summary,
        prev: entries.length ? entries[entries.length - 1]!.hash : GENESIS,
      };
      const entry: DisclosureEntry = { ...base, hash: await sha256(hashInput(base)) };
      const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : (existing ?? '');
      await this.adapter.write(`${prefix}${JSON.stringify(entry)}\n`);
      // anchor the new tail outside the log file; if this write fails the
      // append reports failure and the next append refuses on the mismatch
      if (this.adapter.writeAnchor) {
        await this.adapter.writeAnchor(`${JSON.stringify({ seq: entry.seq, hash: entry.hash })}\n`);
      }
      return entry;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
