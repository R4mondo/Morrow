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

  it('a legacy log without an anchor is anchored at the next append', async () => {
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
    expect(await log.verify()).toBe(true);
    await log.append('ai', 'ai.ask', 'first anchored entry');
    expect(parseAnchor(anchor)).toMatchObject({ seq: 2 });
    expect(await log.verify()).toBe(true);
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

  it('exposes no update or delete operation', () => {
    const log = new DisclosureLog(memoryAdapter()) as unknown as Record<string, unknown>;
    for (const name of ['update', 'delete', 'remove', 'edit', 'clear', 'truncate']) {
      expect(log[name]).toBeUndefined();
    }
  });
});
