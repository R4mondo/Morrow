import { describe, expect, it } from 'vitest';
import { DisclosureLog, disclosureMarkdown, parseDisclosure, verifyDisclosure } from './disclosure';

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

  it('exposes no update or delete operation', () => {
    const log = new DisclosureLog(memoryAdapter()) as unknown as Record<string, unknown>;
    for (const name of ['update', 'delete', 'remove', 'edit', 'clear', 'truncate']) {
      expect(log[name]).toBeUndefined();
    }
  });
});
