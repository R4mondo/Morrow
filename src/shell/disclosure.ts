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
// can still rewrite both consistently (no key/HMAC anchor yet).
// Wave7: a non-empty log whose anchor file is missing fails closed
// (truncation + anchor deletion used to verify clean and the next
// append re-legitimised the shortened tail). The cost is stated
// plainly: a genuine pre-anchor legacy log now refuses appends until
// it is re-anchored by an explicit, out-of-band migration — the app
// never silently adopts an unanchored tail. 口径3 (kimi26): that
// migration is reanchorLegacy(), callable only as an explicit act;
// status() reports the state read-only so a caller can offer it, and
// verify/append never trigger it.
//
// The log and the anchor are two separate meta writes, so they cannot
// be made atomic through this adapter (a vault folder has no
// multi-file transaction). Instead the crash window between them is
// self-healing: if the log write landed but the anchor write failed,
// the anchor lags the log by exactly one line and still matches the
// second-to-last hash, with the full chain valid. That exact shape —
// and only that shape — is re-anchored on the next verify/append
// instead of refusing forever. Tradeoff, stated plainly: the shape is
// indistinguishable from someone with write access to the log file
// alone appending one correctly-hashed forged line, which would then
// be legitimised by re-anchoring. It is accepted because the entry in
// the window was reported to its caller as a failed append (a
// successfully reported entry is always anchored before append
// resolves), and the alternative was a transient storage failure
// permanently bricking the workspace. Every other mismatch — edited
// or deleted history, truncation, an anchor lagging by more than one,
// a malformed anchor, a corrupt line — still fails closed.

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
  /**
   * Tail anchor in a separate store. The pair is all-or-nothing:
   * omitting both is the legacy/tests shape (chain only, no truncation
   * detection); supplying exactly one is a construction error, never a
   * silent downgrade.
   */
  readAnchor?: () => Promise<string | null>;
  writeAnchor?: (text: string) => Promise<void>;
}

export interface DisclosureAnchor {
  seq: number;
  hash: string;
}

/**
 * 口径3 (kimi26): the five chain/anchor states status() distinguishes.
 * Every non-'broken' state implies the chain itself verifies; a broken
 * or corrupt chain reports 'broken' even if the anchor is also missing
 * or malformed, so 'missing-anchor' means exactly the re-anchorable
 * legacy shape (valid chain, non-empty, anchor absent) and nothing else.
 * 'heal' is the one-line anchor-lag crash window described above.
 */
export type DisclosureStatus = 'ok' | 'missing-anchor' | 'malformed-anchor' | 'broken' | 'heal';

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
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Disclosure log is unreadable: line ${i + 1} is not valid JSON.`);
    }
    const e = parsed as Partial<DisclosureEntry> | null;
    // wave5: actor is an enum, hash is hex, ts parses, and no unhashed
    // extra fields ride along (they could be edited undetectably)
    const keys = e && typeof e === 'object' ? Object.keys(e).sort().join(',') : '';
    if (
      !e ||
      typeof e !== 'object' ||
      keys !== 'actor,hash,kind,prev,seq,summary,ts' ||
      typeof e.seq !== 'number' ||
      !Number.isInteger(e.seq) ||
      typeof e.ts !== 'string' ||
      Number.isNaN(Date.parse(e.ts)) ||
      (e.actor !== 'user' && e.actor !== 'ai' && e.actor !== 'system') ||
      typeof e.kind !== 'string' ||
      typeof e.summary !== 'string' ||
      typeof e.prev !== 'string' ||
      typeof e.hash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(e.hash)
    ) {
      throw new Error(`Disclosure log is unreadable: line ${i + 1} is not a disclosure entry.`);
    }
    entries.push(e as DisclosureEntry);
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

// wave5: escape backslash first (a\|b used to re-open the column),
// and neutralise markdown image/link/html so an exported log cannot
// beacon or forge structure when rendered elsewhere
const cell = (text: string) =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/([[\]<>`])/g, '\\$1')
    .replace(/\s*\n\s*/g, ' ');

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
        `| ${e.seq} | ${cell(e.ts.slice(0, 19).replace('T', ' '))} | ${cell(e.actor)} | ${cell(e.kind)} | ${cell(e.summary)} | \`${cell(e.hash.slice(0, 12))}\` |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * wave5 export gate: egress fails closed. A broken chain must not
 * become an export blackout (file leaves, line cannot be recorded),
 * and a document with a pending revision must not export its
 * pre-revision wording as if it were the No-Markup final.
 */
export async function exportGate(
  log: DisclosureLog,
  hasPendingRevision: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (hasPendingRevision)
    return { ok: false, reason: 'A revision is pending on this document — accept or reject it before exporting. Nothing was exported.' };
  const ok = await log.verify().catch(() => false);
  if (!ok)
    return { ok: false, reason: 'Disclosure log chain is broken — export is blocked until the log is restored. Nothing was exported.' };
  return { ok: true };
}

export type LogLevel = 'L0' | 'L1' | 'L2' | 'L3';

/**
 * wave8: disclosure summaries are level-aware, same rule as askAi
 * (wave6): the log is exported as Disclosure Log.md and shown to
 * others, so it must not become a plaintext copy of case material.
 * L0/L1 lines quote freely; L2 quotes only inside a wholly synthetic
 * vault (demo data); L3 — which is every unmarked page — withholds
 * titles and values, leaving the action and the level.
 */
export function summaryForLog(
  level: LogLevel,
  syntheticVault: boolean,
  full: string,
  withheld: string,
): string {
  return level === 'L0' || level === 'L1' || (level === 'L2' && syntheticVault) ? full : withheld;
}

/** editProp line: row title, property key and before/after values are
 *  all case material at L3 (a chronology title is an event description,
 *  a free-text property can carry figures), so all three are withheld */
export function editPropSummary(
  screenName: string,
  rowTitle: string,
  key: string,
  before: string,
  after: string,
  level: LogLevel,
  syntheticVault: boolean,
): string {
  return summaryForLog(
    level,
    syntheticVault,
    `${screenName}: "${rowTitle}" ${key} ${before || '(empty)'} -> ${after || '(empty)'}`,
    `${screenName}: a row property changed (title, property and values withheld at level ${level})`,
  );
}

/**
 * wave8: export is egress, so the record precedes it — two-phase like
 * askAi's intent line. The intent line is appended (and awaited)
 * before `save` runs: if that append fails, nothing is saved. The
 * outcome line follows the save dialog, so a cancel is recorded as a
 * cancel (wave7), never as Saved. If the outcome append itself fails
 * (disk full, chain broke mid-dialog) the file may exist, but the
 * intent line already proves the egress attempt — the caller surfaces
 * `outcomeRecorded: false` instead of the export vanishing from the
 * record entirely, which is what save-then-fire-and-forget-record did.
 */
export async function recordedExport(
  log: DisclosureLog,
  intentSummary: string,
  save: () => Promise<boolean>,
  outcomeSummary: (saved: boolean) => string,
): Promise<{ saved: boolean; outcomeRecorded: boolean }> {
  await log.append('user', 'export', intentSummary);
  const saved = await save();
  try {
    await log.append('user', 'export', outcomeSummary(saved));
    return { saved, outcomeRecorded: true };
  } catch {
    return { saved, outcomeRecorded: false };
  }
}

/**
 * One DisclosureLog per session (vault), shared by every surface that
 * records into it — shell right rail and desktop assistant alike
 * (2026-12-21 kimi26 P0-1). Two instances over the same files would
 * serialise only through Web Locks; sharing the instance keeps the
 * append queue single even where locks are unavailable.
 */
const logsBySession = new WeakMap<object, DisclosureLog>();
export function disclosureLogForSession(session: {
  readMeta(name: string): Promise<string | null>;
  writeMeta(name: string, text: string): Promise<void>;
}): DisclosureLog {
  let log = logsBySession.get(session);
  if (!log) {
    log = new DisclosureLog({
      read: () => session.readMeta(DISCLOSURE_FILE),
      write: (text) => session.writeMeta(DISCLOSURE_FILE, text),
      readAnchor: () => session.readMeta(DISCLOSURE_ANCHOR_FILE),
      writeAnchor: (text) => session.writeMeta(DISCLOSURE_ANCHOR_FILE, text),
    });
    logsBySession.set(session, log);
  }
  return log;
}

export class DisclosureLog {
  private queue: Promise<unknown> = Promise.resolve();
  // instances sharing one adapter (or, via Web Locks, one origin across
  // tabs) must not interleave read-modify-write and lose a line (wave2)
  private static readonly sharedQueues = new WeakMap<object, Promise<unknown>>();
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
    // fail closed at construction: an adapter that cannot persist, or
    // that implements only half the anchor, must never resolve appends
    // as if the disclosure line had been recorded
    if (typeof adapter?.read !== 'function' || typeof adapter?.write !== 'function') {
      throw new Error('Disclosure adapter must provide read/write persistence.');
    }
    if (Boolean(adapter.readAnchor) !== Boolean(adapter.writeAnchor)) {
      throw new Error('Disclosure adapter must provide readAnchor and writeAnchor as a pair, or neither.');
    }
    this.now = opts.now ?? Date.now;
    this.dedupWindowMs = opts.dedupWindowMs ?? 3000;
  }

  // appends, reads and verifies all share one queue, so a verify can
  // never observe the torn state between an append's log write and its
  // anchor write and misreport the chain as broken
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  entries(): Promise<DisclosureEntry[]> {
    return this.enqueue(async () => parseDisclosure(await this.adapter.read()));
  }

  verify(): Promise<boolean> {
    return this.enqueue(async () => {
      const state = await this.load();
      if (!state.entries) return false;
      const verdict = await this.classify(state.entries, state.anchor, state.anchorMalformed);
      if (verdict === 'heal') {
        // crash window (see header): re-anchor the tail so the
        // fail-closed edit gate recovers instead of deadlocking; if
        // the re-anchor write itself fails, stay broken and retry on
        // the next verify. This one-line heal is the only re-anchor
        // verify ever performs — a missing anchor (legacy log) is
        // never adopted here; that takes reanchorLegacy().
        try {
          await this.writeAnchorFor(state.entries);
        } catch {
          return false;
        }
        return true;
      }
      return verdict === 'ok';
    });
  }

  /**
   * 口径3 (kimi26): read-only state report for callers deciding what to
   * offer (e.g. an explicit re-anchor action on 'missing-anchor').
   * Unlike verify(), status() never heals and never writes: a 'heal'
   * or 'missing-anchor' result leaves both files byte-identical.
   */
  status(): Promise<DisclosureStatus> {
    return this.enqueue(async () => {
      const state = await this.load();
      if (!state.entries) return 'broken';
      return this.classify(state.entries, state.anchor, state.anchorMalformed);
    });
  }

  /**
   * 口径3 (kimi26): the explicit legacy migration. Only the exact
   * 'missing-anchor' shape is adopted — chain verifies, entries
   * non-empty, anchored adapter, anchor absent (a malformed anchor is
   * corruption, not legacy, and is refused). Every other state
   * refuses with zero writes. Adoption appends one system 're-anchor'
   * line naming the legacy tail seq/hash, then anchors the new tail:
   * the line lands before the anchor write, so a crash can never
   * leave an anchored log whose adoption went unrecorded (worst case
   * the anchor is still missing and the migration is retried, leaving
   * both attempts on the record). verify/append never call this.
   */
  reanchorLegacy(): Promise<DisclosureEntry> {
    return this.serialized(async () => {
      const { existing, entries, anchor, anchorMalformed } = await this.load();
      const verdict = entries
        ? await this.classify(entries, anchor, anchorMalformed)
        : 'broken';
      if (!entries || verdict !== 'missing-anchor') {
        throw new Error(
          `Disclosure log cannot be re-anchored from state '${verdict}'; ` +
            're-anchor is only for a valid non-empty legacy log with a missing anchor. Nothing was written.',
        );
      }
      const legacyTail = entries[entries.length - 1]!;
      const base: Omit<DisclosureEntry, 'hash'> = {
        seq: entries.length + 1,
        ts: new Date().toISOString(),
        actor: 'system',
        kind: 're-anchor',
        summary:
          `Legacy disclosure log explicitly re-anchored: legacy tail seq ${legacyTail.seq}, ` +
          `hash ${legacyTail.hash}; anchor was missing.`,
        prev: legacyTail.hash,
      };
      const entry: DisclosureEntry = { ...base, hash: await sha256(hashInput(base)) };
      const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : (existing ?? '');
      await this.adapter.write(`${prefix}${JSON.stringify(entry)}\n`);
      await this.writeAnchorFor([...entries, entry]);
      return entry;
    });
  }

  private async load(): Promise<{
    existing: string | null;
    entries: DisclosureEntry[] | null; // null: corrupt line, converged to broken
    anchor: DisclosureAnchor | null;
    anchorMalformed: boolean;
  }> {
    const existing = await this.adapter.read();
    let entries: DisclosureEntry[] | null;
    try {
      entries = parseDisclosure(existing);
    } catch {
      entries = null;
    }
    let anchor: DisclosureAnchor | null = null;
    let anchorMalformed = false;
    if (this.adapter.readAnchor) {
      const anchorText = await this.adapter.readAnchor();
      anchor = parseAnchor(anchorText);
      // a present-but-malformed anchor is tampering/corruption, not legacy
      anchorMalformed = Boolean(anchorText && !anchor);
    }
    return { existing, entries, anchor, anchorMalformed };
  }

  /**
   * 'ok' — chain valid and anchor (if any) matches the tail, or the
   * log is still empty (genesis, no anchor written yet), or the
   * adapter has no anchor pair at all (tests/legacy shape, chain
   * only). 'missing-anchor' — chain valid and non-empty, anchored
   * adapter, but no anchor file (wave7: fails closed until the
   * explicit reanchorLegacy()). 'malformed-anchor' — chain valid but
   * the anchor file is present and unreadable. 'heal' — the exact
   * crash-window shape: chain valid, anchor lags by exactly one line
   * and matches the second-to-last hash. A chain that does not verify
   * is 'broken' regardless of the anchor, as is any other anchor
   * mismatch; both fail closed. (kimi26)
   */
  private async classify(
    entries: DisclosureEntry[],
    anchor: DisclosureAnchor | null,
    anchorMalformed = false,
  ): Promise<DisclosureStatus> {
    if (!(await verifyDisclosure(entries))) return 'broken';
    if (anchorMalformed) return 'malformed-anchor';
    if (!anchor) {
      return entries.length === 0 || !this.adapter.readAnchor ? 'ok' : 'missing-anchor';
    }
    const tail = entries.length ? entries[entries.length - 1]!.hash : GENESIS;
    if (anchor.seq === entries.length && anchor.hash === tail) return 'ok';
    if (anchor.seq === entries.length - 1) {
      const secondLast = entries.length >= 2 ? entries[entries.length - 2]!.hash : GENESIS;
      if (anchor.hash === secondLast) return 'heal';
    }
    return 'broken';
  }

  private async writeAnchorFor(entries: DisclosureEntry[]): Promise<void> {
    if (!this.adapter.writeAnchor) return;
    const tail = entries.length ? entries[entries.length - 1]!.hash : GENESIS;
    await this.adapter.writeAnchor(`${JSON.stringify({ seq: entries.length, hash: tail })}\n`);
  }

  append(actor: DisclosureActor, kind: string, summary: string): Promise<DisclosureEntry> {
    // wave5: export is egress — every export gets its own line, never deduped
    if (kind !== 'edit' && kind !== 'create') {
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
    return this.serialized(() => this.appendAttempt(actor, kind, summary, 0));
  }

  // one serialisation discipline for every read-modify-write (append
  // and reanchorLegacy alike): instance queue, then Web Locks across
  // tabs, else the per-adapter shared queue
  private serialized<T>(run: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const locks = (globalThis.navigator as { locks?: { request<T>(n: string, f: () => Promise<T>): Promise<T> } } | undefined)?.locks;
      if (locks) return locks.request('whoop-disclosure-append', run);
      // R2 (annotated residual, P2, not fixed in this slice): without
      // Web Locks the shared queue only serialises appends sharing
      // this adapter object in this realm; another tab/instance can
      // still race the chain. Fix direction when scheduled: an
      // idempotency key + storage CAS, or refuse concurrent appends
      // visibly — never silent double-append.
      const prior = DisclosureLog.sharedQueues.get(this.adapter) ?? Promise.resolve();
      const next = prior.then(run, run);
      DisclosureLog.sharedQueues.set(this.adapter, next.catch(() => {}));
      return next;
    });
  }

  private async appendAttempt(actor: DisclosureActor, kind: string, summary: string, attempt: number): Promise<DisclosureEntry> {
      const { existing, entries, anchor, anchorMalformed } = await this.load();
      if (anchorMalformed) {
        throw new Error('Disclosure log anchor is unreadable; refusing to append.');
      }
      if (!entries) {
        throw new Error('Disclosure log is unreadable; refusing to append.');
      }
      const verdict = await this.classify(entries, anchor, anchorMalformed);
      if (verdict === 'missing-anchor') {
        // never adopt a legacy tail implicitly: reanchorLegacy() is
        // the only way in, and it must be called explicitly (kimi26)
        throw new Error('Disclosure log anchor is missing for a non-empty log; refusing to append.');
      }
      if (verdict !== 'ok' && verdict !== 'heal') {
        throw new Error('Disclosure log chain is broken; refusing to append.');
      }
      // 'heal' needs no separate re-anchor write here: this append's
      // own anchor write covers the previously unanchored tail too,
      // and if this append fails before that, the state is still the
      // same healable crash window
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
      // anchor the new tail outside the log file; if this write fails
      // the append reports failure, and the resulting one-line anchor
      // lag is the self-healing crash window (see header)
      await this.writeAnchorFor([...entries, entry]);
      // another instance (second tab/window) may have overwritten our
      // line with its own tail; if our hash is gone, re-append on the
      // new tail instead of silently losing the disclosure
      const after = parseDisclosure(await this.adapter.read());
      if (!after.some((e) => e.hash === entry.hash)) {
        if (attempt >= 3) throw new Error('Disclosure log changed concurrently; append did not land.');
        return this.appendAttempt(actor, kind, summary, attempt + 1);
      }
      return entry;
  }
}
