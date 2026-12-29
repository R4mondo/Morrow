// Patrol 1532 (kimi26): V1 vault switch window — relative-path IO
// from the old session must not land in the new vault after
// select() but before reload() tears the context down. The gate
// seals vault IO before select; only select itself passes. Plus
// C1-import固化: importing a calendar during a refresh fetch
// survives the refresh save (1512 merge, third write path).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { gatedVaultApi, sealVaultIo, unsealVaultIo } from '../app/platform/vaultGate';
import type { DesktopVaultApi } from '../app/platform/desktop';

const h = vi.hoisted(() => ({
  store: '',
  fetches: [] as string[],
  records: [] as string[],
  ics: {} as Record<string, string>,
  gates: new Map<string, { promise: Promise<void>; release: () => void }>(),
}));
vi.mock('../app/platform/desktop', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    desktop: {
      vault: {
        readText: async () => h.store || null,
        apply: async (ops: { text: string }[]) => {
          h.store = ops[0]!.text;
          return [{ ok: true }];
        },
      },
      fetchCalendar: (url: string) => {
        h.fetches.push(url);
        const gate = h.gates.get(url);
        return gate ? gate.promise.then(() => h.ics[url]!) : Promise.resolve(h.ics[url]!);
      },
    },
  };
});
vi.mock('../app/platform/recordedSave', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    recordedImport: async (label: string, run: () => Promise<string | null>) => {
      h.records.push(label);
      return run();
    },
  };
});

describe('1532 V1 vault IO gate', () => {
  it('sealed: relative IO refuses, select passes; unsealed: IO passes', async () => {
    const calls: string[] = [];
    const api = {
      select: async (dir: string) => {
        calls.push(`select:${dir}`);
        return { ok: true };
      },
      apply: async () => {
        calls.push('apply');
        return [{ ok: true }];
      },
      readText: async () => {
        calls.push('readText');
        return 'text';
      },
      list: async () => {
        calls.push('list');
        return [];
      },
      createFile: async () => {
        calls.push('createFile');
      },
      writeSynced: async () => {
        calls.push('writeSynced');
        return { ok: true };
      },
    } as unknown as DesktopVaultApi;
    const gated = gatedVaultApi(api);
    await gated.apply([]);
    sealVaultIo();
    try {
      await expect(gated.apply([])).rejects.toThrow(/switch/i);
      await expect(gated.readText('.morrow/whoop-disclosure.jsonl')).rejects.toThrow(/switch/i);
      await expect(gated.list('.morrow/history')).rejects.toThrow(/switch/i);
      await expect(gated.createFile('x.md', new ArrayBuffer(0))).rejects.toThrow(/switch/i);
      await expect(gated.writeSynced('x.md', 'y', null)).rejects.toThrow(/switch/i);
      await expect(gated.select('/vaultB')).resolves.toEqual({ ok: true });
    } finally {
      unsealVaultIo();
    }
    await gated.readText('note.md');
    expect(calls).toEqual(['apply', 'select:/vaultB', 'readText']);
  });

  it('switchVault stops the turn and seals before select, unseals on failure', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = await readFile(path.join(here, '../app/vaults.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function switchVault'));
    const stop = body.indexOf('stopTurnAndWait');
    const seal = body.indexOf('sealVaultIo()');
    const select = body.indexOf('vault.select(dir)');
    expect(stop).toBeGreaterThan(-1);
    expect(seal).toBeGreaterThan(stop);
    expect(select).toBeGreaterThan(seal);
    expect(body).toContain('unsealVaultIo()');
  });
});

describe('1532 C1-import calendar import during refresh', () => {
  it('imported calendar survives the refresh save', async () => {
    const a = 'https://example.com/a.ics';
    const ics = (title: string) =>
      `BEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:${title}\r\nEND:VEVENT\r\n`;
    h.ics = { [a]: ics('RefreshedEvent') };
    h.store = JSON.stringify({
      calendars: [{ id: 'a', name: 'A', url: a, events: [], updatedAt: 0 }],
    });
    h.fetches = [];
    h.records = [];
    h.gates.clear();
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.gates.set(a, { promise, release });
    vi.resetModules();
    const cal = await import('../app/calendars');
    const refresh = cal.refreshCalendars(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.fetches).toEqual([a]);
    const file = new File([ics('MineEvent')], 'mine.ics', { type: 'text/calendar' });
    await expect(cal.importCalendarFile(file)).resolves.toBe(1);
    release();
    await refresh;
    const stored = (
      JSON.parse(h.store) as { calendars: { name: string; events: { title: string }[] }[] }
    ).calendars;
    expect(stored.map((c) => c.name).sort()).toEqual(['A', 'mine']);
    expect(stored.find((c) => c.name === 'A')!.events[0]!.title).toBe('RefreshedEvent');
    expect(stored.find((c) => c.name === 'mine')!.events[0]!.title).toBe('MineEvent');
  });
});
