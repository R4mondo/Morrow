import { describe, expect, it } from 'vitest';
import { DisclosureLog, disclosureMarkdown, parseAnchor, parseDisclosure, verifyDisclosure } from './disclosure';

function memoryAdapter() {
  let text: string | null = null;
  return {
    read: async () => text,
    write: async (next: string) => {
      text = next;
    },
    get text() {
      return text;
    },
    set text(next: string | null) {
      text = next;
    },
  };
}

describe('disclosure log', () => {
  it('appends user and AI entries in a verifiable hash chain', async () => {
    const adapter = memoryAdapter();
    const log = new DisclosureLog(adapter);
    const first = await log.append('user', 'edit', 'Chronology: "X" status Disputed -> Agreed');
    const second = await log.append('ai', 'ai.ask', 'Asked about INV-1041 (Demo, synthetic)');
    expect(first.seq).toBe(1);
    expect(first.prev).toBe('GENESIS');
    expect(second.seq).toBe(2);
    expect(second.prev).toBe(first.hash);
    expect(await log.verify()).toBe(true);
    expect((await log.entries()).map((e) => e.actor)).toEqual(['user', 'ai']);
  });

  it('serialises concurrent appends without forking the chain', async () => {
    const log = new DisclosureLog(memoryAdapter());
    await Promise.all([
      log.append('user', 'edit', 'one'),
      log.append('user', 'edit', 'two'),
      log.append('ai', 'ai.result', 'three'),
    ]);
    const entries = await log.entries();
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await verifyDisclosure(entries)).toBe(true);
  });

  it('detects an edited or deleted past line and refuses to append', async () => {
    const adapter = memoryAdapter();
    const log = new DisclosureLog(adapter);
    await log.append('user', 'edit', 'original');
    await log.append('ai', 'ai.ask', 'question');

    const edited = adapter.text!.replace('original', 'rewritten');
    expect(await verifyDisclosure(parseDisclosure(edited))).toBe(false);

    const lines = adapter.text!.trim().split('\n');
    expect(await verifyDisclosure(parseDisclosure(lines[1]!))).toBe(false);

    adapter.text = edited;
    await expect(log.append('user', 'edit', 'after tamper')).rejects.toThrow(/chain is broken/);
  });

  it('exports a readable Disclosure Log.md with the chain verdict', async () => {
    const log = new DisclosureLog(memoryAdapter());
    await log.append('user', 'edit', 'Canvas: "Issue-Evidence Map" layout updated');
    await log.append('ai', 'ai.ask', 'Asked about INV-1041 | INV-1077');
    const entries = await log.entries();
    const md = disclosureMarkdown(entries, await verifyDisclosure(entries), new Date('2026-12-16T03:00:00Z'));
    expect(md).toContain('# Disclosure Log');
    expect(md).toContain('Entries: 2 · Hash chain: verified');
    expect(md).toContain('| 1 |');
    expect(md).toContain('layout updated');
    expect(md).toContain('INV-1041 \\| INV-1077'); // pipe escaped, table intact
    expect(md).toContain(entries[0]!.hash.slice(0, 12));
    expect(disclosureMarkdown([], false)).toContain('BROKEN');
    expect(disclosureMarkdown([], true)).toContain('No entries yet.');
  });

  it('tail truncation is detected via the anchor, and appends then refuse', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => { anchor = t; },
    });
    await log.append('user', 'edit', 'one');
    await log.append('ai', 'ai.ask', 'two');
    await log.append('ai', 'ai.result', 'three');
    expect(parseAnchor(anchor)).toMatchObject({ seq: 3 });
    expect(await log.verify()).toBe(true);

    // delete the last line: the remaining prefix is a valid chain on its
    // own, but no longer matches the anchored tail
    const lines = text!.trim().split('\n');
    text = `${lines.slice(0, 2).join('\n')}\n`;
    expect(await verifyDisclosure(parseDisclosure(text))).toBe(true); // chain alone
    expect(await log.verify()).toBe(false); // anchored: truncation detected
    await expect(log.append('user', 'edit', 'after truncation')).rejects.toThrow(/chain is broken/);

    // malformed anchor is corruption, not a legacy log
    anchor = 'not json';
    expect(await log.verify()).toBe(false);
    await expect(log.append('user', 'edit', 'x')).rejects.toThrow(/anchor is unreadable/);
  });

  it('wave7: a legacy log without an anchor fails closed, never silently adopted', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const legacy = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
    });
    await legacy.append('user', 'edit', 'pre-anchor entry');
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => { anchor = t; },
    });
    // indistinguishable from truncation + anchor deletion: refuse
    // until an explicit out-of-band re-anchor migration
    expect(await log.verify()).toBe(false);
    await expect(log.append('ai', 'ai.ask', 'first anchored entry')).rejects.toThrow(/anchor is missing/);
    expect(anchor).toBeNull();
  });

  it('identical edit lines collapse in the window; different edits and AI lines never do', async () => {
    let now = 1_000;
    const log = new DisclosureLog(memoryAdapter(), { now: () => now });
    const first = await log.append('user', 'edit', 'Canvas: "Map" layout updated');
    now += 1_000;
    const again = await log.append('user', 'edit', 'Canvas: "Map" layout updated');
    expect(again.seq).toBe(first.seq);
    // a different edit inside the same window is a real second line
    const other = await log.append('user', 'edit', 'Chronology: "X" status Disputed -> Agreed');
    expect(other.seq).toBe(first.seq + 1);
    // AI lines are never deduped, however identical
    await log.append('ai', 'ai.ask', 'same question');
    await log.append('ai', 'ai.ask', 'same question');
    // create/export collapse like edit (double-clicked Add/export is one
    // action), so the shell needs no pre-filter of its own
    const created = await log.append('user', 'create', 'Canvas: "Map" created');
    const createdAgain = await log.append('user', 'create', 'Canvas: "Map" created');
    expect(createdAgain.seq).toBe(created.seq);
    // after the window the identical edit records again
    now += 3_000;
    const later = await log.append('user', 'edit', 'Canvas: "Map" layout updated');
    expect(later.seq).toBe(6);
    expect(await log.entries()).toHaveLength(6);
    expect(await log.verify()).toBe(true);
  });

  it('concurrent identical edits land once', async () => {
    const log = new DisclosureLog(memoryAdapter());
    const [a, b] = await Promise.all([
      log.append('user', 'edit', 'Canvas: "Map" layout updated'),
      log.append('user', 'edit', 'Canvas: "Map" layout updated'),
    ]);
    expect(a.seq).toBe(b.seq);
    expect(await log.entries()).toHaveLength(1);
  });

  it('a failed append does not occupy the dedup window; the retry lands', async () => {
    let text: string | null = null;
    let failWrites = true;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (next) => {
        if (failWrites) throw new Error('disk full');
        text = next;
      },
    });
    await expect(log.append('user', 'edit', 'Document: "X" edited')).rejects.toThrow('disk full');
    failWrites = false;
    const entry = await log.append('user', 'edit', 'Document: "X" edited');
    expect(entry.seq).toBe(1);
    expect(await log.entries()).toHaveLength(1);
  });

  // W-06: log write lands, anchor write fails transiently (crash window).
  // The next append must recover instead of refusing forever.
  it('recovers when the anchor write fails after the log write landed', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    let failAnchor = false;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => {
        if (failAnchor) throw new Error('anchor write failed');
        anchor = t;
      },
    });
    await log.append('user', 'edit', 'one');
    failAnchor = true;
    await expect(log.append('ai', 'ai.ask', 'two')).rejects.toThrow('anchor write failed');
    failAnchor = false;
    const third = await log.append('user', 'edit', 'three');
    expect(third.seq).toBe(3);
    expect((await log.entries()).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(parseAnchor(anchor)).toMatchObject({ seq: 3, hash: third.hash });
    expect(await log.verify()).toBe(true);
  });

  it('verify re-anchors a crash-window tail instead of reporting broken forever', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    let failAnchor = false;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => {
        if (failAnchor) throw new Error('anchor write failed');
        anchor = t;
      },
    });
    await log.append('user', 'edit', 'one');
    failAnchor = true;
    await expect(log.append('ai', 'ai.ask', 'two')).rejects.toThrow('anchor write failed');
    // anchor still at seq 1, log has 2 valid lines: verify heals, so the
    // shell's fail-closed edit gate is not a permanent deadlock
    failAnchor = false;
    expect(await log.verify()).toBe(true);
    expect(parseAnchor(anchor)).toMatchObject({ seq: 2 });
    // and truncation after healing is still detected
    const lines = text!.trim().split('\n');
    text = `${lines[0]}\n`;
    expect(await log.verify()).toBe(false);
    await expect(log.append('user', 'edit', 'after truncation')).rejects.toThrow(/chain is broken/);
  });

  it('a verify racing an in-flight append never sees the torn two-write state', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    let releaseAnchor!: () => void;
    let anchorStarted!: () => void;
    const gate = new Promise<void>((resolve) => { releaseAnchor = resolve; });
    const started = new Promise<void>((resolve) => { anchorStarted = resolve; });
    let blockAnchor = false;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => {
        if (blockAnchor) {
          anchorStarted();
          await gate;
        }
        anchor = t;
      },
    });
    await log.append('user', 'edit', 'one');
    blockAnchor = true;
    const appending = log.append('ai', 'ai.ask', 'two');
    await started; // log line written, anchor write still in flight
    const verifying = log.verify();
    const listing = log.entries();
    // give a torn read every chance to settle on the half-written state:
    // verify/entries share the append queue, so neither may resolve
    // until the anchor write completes
    let settled = false;
    void verifying.then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    releaseAnchor();
    await appending;
    expect(await verifying).toBe(true);
    expect((await listing).map((e) => e.seq)).toEqual([1, 2]);
  });

  it('self-healing covers exactly one lagging line; wider gaps and bad tails still refuse', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => { anchor = t; },
    });
    await log.append('user', 'edit', 'one');
    const anchorAtOne = anchor;
    await log.append('ai', 'ai.ask', 'two');
    await log.append('ai', 'ai.result', 'three');
    // anchor two lines behind: not a single crash window, refuse
    anchor = anchorAtOne;
    expect(await log.verify()).toBe(false);
    await expect(log.append('user', 'edit', 'four')).rejects.toThrow(/chain is broken/);
    expect(anchor).toBe(anchorAtOne); // refusal must not re-anchor

    // lagging by one but the tail line itself is forged (hash mismatch):
    // the chain check runs before any re-anchor, so this still refuses
    const lines = text!.trim().split('\n');
    const forged = JSON.parse(lines[2]!) as { summary: string };
    forged.summary = 'rewritten';
    text = `${[...lines.slice(0, 2), JSON.stringify(forged)].join('\n')}\n`;
    anchor = `${JSON.stringify({ seq: 2, hash: JSON.parse(lines[1]!).hash })}\n`;
    expect(await log.verify()).toBe(false);
    await expect(log.append('user', 'edit', 'four')).rejects.toThrow(/chain is broken/);
  });

  // P2-5 / W-07 adapter contract: half an anchor, or no read/write at
  // all, is a construction error — never a silent downgrade.
  it('rejects half-implemented anchor adapters at construction', () => {
    const base = { read: async () => null, write: async () => {} };
    expect(() => new DisclosureLog({ ...base, readAnchor: async () => null })).toThrow(/anchor/i);
    expect(() => new DisclosureLog({ ...base, writeAnchor: async () => {} })).toThrow(/anchor/i);
    expect(
      () => new DisclosureLog({ write: async () => {} } as never),
    ).toThrow(/read\/write/);
    expect(
      () => new DisclosureLog({ read: async () => null } as never),
    ).toThrow(/read\/write/);
  });

  // P2-3: a corrupt line converges to "broken", not an uncaught throw
  // that leaves callers showing a stale chain-ok state.
  it('a corrupt line makes verify false and append refuse, without throwing from verify', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
      readAnchor: async () => anchor,
      writeAnchor: async (t) => { anchor = t; },
    });
    await log.append('user', 'edit', 'one');
    text = `${text}not json\n`;
    expect(await log.verify()).toBe(false);
    await expect(log.entries()).rejects.toThrow(/unreadable/);
    await expect(log.append('user', 'edit', 'two')).rejects.toThrow(/unreadable|broken/);
  });

  it('exposes no update or delete operation', () => {
    const log = new DisclosureLog(memoryAdapter()) as unknown as Record<string, unknown>;
    for (const name of ['update', 'delete', 'remove', 'edit', 'clear', 'truncate']) {
      expect(log[name]).toBeUndefined();
    }
  });
});

describe('wave2 cross-instance append (kimi26)', () => {
  it('two instances sharing one adapter do not silently lose a line', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const adapter = {
      read: async () => text,
      write: async (next: string) => { await new Promise((r) => setTimeout(r, 5)); text = next; },
      readAnchor: async () => anchor,
      writeAnchor: async (next: string) => { anchor = next; },
    };
    const a = new DisclosureLog(adapter);
    const b = new DisclosureLog(adapter);
    await Promise.all([a.append('user', 'edit', 'from a'), b.append('user', 'edit', 'from b')]);
    const entries = parseDisclosure(text);
    expect(entries.map((e) => e.summary).sort()).toEqual(['from a', 'from b']);
    expect(await verifyDisclosure(entries)).toBe(true);
  });
});
