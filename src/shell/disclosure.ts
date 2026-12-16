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

export const DISCLOSURE_FILE = 'whoop-disclosure.jsonl';

export type DisclosureActor = 'user' | 'ai';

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

export async function verifyDisclosure(entries: DisclosureEntry[]): Promise<boolean> {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.seq !== i + 1 || e.prev !== prev) return false;
    if ((await sha256(hashInput(e))) !== e.hash) return false;
    prev = e.hash;
  }
  return true;
}

export class DisclosureLog {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly adapter: DisclosureAdapter) {}

  async entries(): Promise<DisclosureEntry[]> {
    return parseDisclosure(await this.adapter.read());
  }

  async verify(): Promise<boolean> {
    return verifyDisclosure(await this.entries());
  }

  // appends are serialised so concurrent edits cannot fork the chain
  append(actor: DisclosureActor, kind: string, summary: string): Promise<DisclosureEntry> {
    const task = this.queue.then(async () => {
      const existing = await this.adapter.read();
      const entries = parseDisclosure(existing);
      if (!(await verifyDisclosure(entries))) {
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
      return entry;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
