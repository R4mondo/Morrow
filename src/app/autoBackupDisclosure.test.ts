// 口径5 (kimi26): automatic backup wrote a faithful vault copy to
// disk with no disclosure record at all, while the manual backup
// (exportBackup) is two-phase recorded via recordedSave. The auto
// path must record the same way: intent appended and awaited before
// the desktop write, outcome saved/failed after, summary naming only
// the kind — never a filename, path or page title. No change since
// the last backup means zero writes and zero log lines, and an
// unwritable log means no backup is written (fail-closed).
import { describe, expect, it, vi } from 'vitest';
import { DisclosureLog } from '../shell/disclosure';
import { writeAutoBackup } from './operations';

const SECRET_TITLE = 'Chronology SECRET title';
const SECRET_PATH = '/Users/secret/vault-backups/morrow-backup-2026.json';
const LABEL = 'automatic backup (.json, faithful vault copy)';

type WriteResult = { ok: true; path: string } | { ok: false; error: string };

function harness(failOnLogWrite = 0) {
  let text: string | null = null;
  let logWrites = 0;
  const order: string[] = [];
  const notices: string[] = [];
  // dedupWindowMs 0: several backups in one test are distinct actions
  // here; in the app the 10-minute interval dwarfs the 3s window
  const log = new DisclosureLog(
    {
      read: async () => text,
      write: async (next) => {
        logWrites += 1;
        if (logWrites === failOnLogWrite) throw new Error('log disk full');
        order.push('log');
        text = next;
      },
    },
    { dedupWindowMs: 0 },
  );
  const json = vi.fn(async () => JSON.stringify({ pages: [{ title: SECRET_TITLE }] }));
  const desktop = (result: WriteResult) =>
    vi.fn(async (_payload: string) => {
      order.push(`desktop after ${(await log.entries()).length} entries`);
      return result;
    });
  const deps = (write: (payload: string) => Promise<WriteResult>, latest: number) => ({
    write,
    log,
    json,
    latest,
    notify: (message: string) => notices.push(message),
  });
  return { log, order, notices, json, desktop, deps, logWrites: () => logWrites };
}

describe('口径5 automatic backup is disclosure-recorded two-phase (kimi26)', () => {
  it('intent precedes the desktop write, outcome=saved follows, no filename/path/title in the log', async () => {
    const h = harness();
    const write = h.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(true, h.deps(write, 1_000));

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toContain(SECRET_TITLE); // faithful copy, unstripped
    expect(h.order).toEqual(['log', 'desktop after 1 entries', 'log']);
    const entries = await h.log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.summary).toContain(LABEL);
    expect(entries[0]!.summary).toMatch(/started/i);
    expect(entries[1]!.summary).toContain(LABEL);
    expect(entries[1]!.summary).toMatch(/saved/i);
    const logged = JSON.stringify(entries);
    expect(logged).not.toContain(SECRET_TITLE);
    expect(logged).not.toContain(SECRET_PATH);
    expect(logged).not.toContain('morrow-backup');
    expect(h.notices).toEqual([]);
  });

  it('no change since the last backup: zero desktop writes, zero log lines, no payload built', async () => {
    const prime = harness();
    await writeAutoBackup(true, prime.deps(prime.desktop({ ok: true, path: SECRET_PATH }), 2_000));

    const h = harness();
    const write = h.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(false, h.deps(write, 2_000));

    expect(write).not.toHaveBeenCalled();
    expect(h.json).not.toHaveBeenCalled();
    expect(h.logWrites()).toBe(0);
    expect(await h.log.entries()).toHaveLength(0);
    expect(h.notices).toEqual([]);
  });

  it('intent failure blocks the backup: desktop never called, user told', async () => {
    const h = harness(1);
    const write = h.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(true, h.deps(write, 3_000));

    expect(write).not.toHaveBeenCalled();
    expect(h.json).not.toHaveBeenCalled();
    expect(await h.log.entries()).toHaveLength(0);
    expect(h.notices.join(' ')).toMatch(/automatic backup/i);
    expect(h.notices.join(' ')).toMatch(/disclosure|intent/i);
  });

  it('desktop failure records outcome=failed (never cancelled) and does not mark the backup done', async () => {
    const h = harness();
    const write = h.desktop({ ok: false, error: `cannot write ${SECRET_PATH}` });
    await writeAutoBackup(true, h.deps(write, 4_000));

    const entries = await h.log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[1]!.summary).toContain(LABEL);
    expect(entries[1]!.summary).toMatch(/failed/i);
    expect(entries[1]!.summary).not.toMatch(/cancel/i);
    expect(JSON.stringify(entries)).not.toContain(SECRET_PATH);
    expect(h.notices.join(' ')).toMatch(/automatic backup failed/i);

    // not marked done: an unforced retry at the same latest writes again
    const retry = harness();
    const retryWrite = retry.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(false, retry.deps(retryWrite, 4_000));
    expect(retryWrite).toHaveBeenCalledTimes(1);
    expect(await retry.log.entries()).toHaveLength(2);
  });

  it('a throwing desktop write records outcome=failed', async () => {
    const h = harness();
    const write = vi.fn(async (_payload: string): Promise<WriteResult> => {
      h.order.push('desktop');
      throw new Error('bridge gone');
    });
    await writeAutoBackup(true, h.deps(write, 5_000));

    const entries = await h.log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[1]!.summary).toMatch(/failed/i);
    expect(entries[1]!.summary).not.toMatch(/cancel/i);
    expect(h.notices.join(' ')).toContain('bridge gone');
  });

  it('outcome-append failure leaves the intent line and still counts the backup as done', async () => {
    const h = harness(2);
    const write = h.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(true, h.deps(write, 6_000));

    expect(write).toHaveBeenCalledTimes(1);
    expect(await h.log.entries()).toHaveLength(1); // intent only
    expect(h.notices.join(' ')).toMatch(/intent/i);

    const again = harness();
    const againWrite = again.desktop({ ok: true, path: SECRET_PATH });
    await writeAutoBackup(false, again.deps(againWrite, 6_000));
    expect(againWrite).not.toHaveBeenCalled();
    expect(again.logWrites()).toBe(0);
  });
});
