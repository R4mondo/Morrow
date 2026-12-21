// Patrol 1512 (kimi26): calendar refresh whole-table overwrite
// race (follow/remove during a refresh fetch silently rolled back,
// force chain doubled the window and re-fetched), runTool history
// null converted to empty history bypassing contentLevel's
// null->L3, outline dateMention non-string date dropped while the
// DOM chip renders String(date) (count misalignment).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { runTool } from '../app/assistant/tools';
import { setSession } from '../app/workspace';
import { outlineHeadings } from './inlineRevision';

vi.mock('../app/router', () => ({ openPage: vi.fn(), activeRoute: () => ({ name: 'home' }) }));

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

const DELETED = 'the deleted reserve figure was nine million exactly';
let counter = 0;
beforeEach(async () => {
  const vault = new MemoryVault({
    'Public.md': '---\nclassification: L1\n---\n\n# Public\n\nThe publicfact hearing is listed.\n',
    'Quote.md': `---\nclassification: L1\n---\n\n# Quote\n\nIt says: ${DELETED} as written.\n`,
  });
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
});

describe('1512 P1 tool history null fails closed at runTool', () => {
  const snapshot = {
    id: 'snap1',
    pageId: 'gone',
    title: 'Gone',
    doc: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: DELETED }] }],
    },
    createdAt: 1,
    extra: { classification: 'L1' },
    tags: ['l3'],
  } as never;
  const read = (page: string, history: unknown) =>
    runTool({ id: 't', name: 'read_page', input: { page } }, { remote: true, history } as never);
  const content = (outcome: ReturnType<typeof runTool>) =>
    outcome.kind === 'result' ? outcome.content : '';

  it('history snapshot withholds the quoting L1 page; empty history does not', () => {
    expect(content(read('Quote', [snapshot]))).not.toContain('nine million');
    expect(content(read('Quote', []))).toContain('nine million');
  });

  it('history null (load failed) withholds, undefined too', () => {
    expect(content(read('Quote', null))).not.toContain('nine million');
    expect(content(read('Quote', undefined))).not.toContain('nine million');
    expect(content(read('Public', null))).not.toContain('publicfact');
    expect(content(read('Public', []))).toContain('publicfact');
  });
});

describe('1512 P2 outline dateMention non-string date', () => {
  const heading = (attrs: Record<string, unknown>) => ({
    type: 'heading',
    attrs: { level: 2 },
    content: [{ type: 'dateMention', attrs }],
  });
  const docWith = (attrs: Record<string, unknown>) => ({
    type: 'doc',
    content: [
      heading(attrs),
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Next' }] },
    ],
  });

  it('object/number/null date still counts as a heading, like the DOM chip', () => {
    expect(outlineHeadings(docWith({ date: { y: 2026 } }))).toEqual([
      { level: 2, text: '[object Object]' },
      { level: 2, text: 'Next' },
    ]);
    expect(outlineHeadings(docWith({ date: 20261020 }))[0]!.text).toBe('20261020');
    expect(outlineHeadings(docWith({ date: null }))).toHaveLength(2);
    expect(outlineHeadings(docWith({ date: '2026-10-20', time: { h: 9 } }))[0]!.text).toBe(
      '2026-10-20',
    );
  });
});

describe('1512 C1 calendar refresh merge + force chain', () => {
  const ics = (title: string) =>
    `BEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:${title}\r\nEND:VEVENT\r\n`;
  const gate = (url: string) => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.gates.set(url, { promise, release });
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const stored = () =>
    (JSON.parse(h.store) as { calendars: { id: string; url: string | null; events: { title: string }[] }[] })
      .calendars;

  const freshCalendars = async (initial: unknown[]) => {
    h.store = JSON.stringify({ calendars: initial });
    h.fetches = [];
    h.records = [];
    h.gates.clear();
    vi.resetModules();
    return import('../app/calendars');
  };

  it('follow during a refresh fetch survives the refresh save', async () => {
    const a = 'https://example.com/a.ics';
    const b = 'https://example.com/b.ics';
    h.ics = { [a]: ics('A new'), [b]: ics('B event') };
    const cal = await freshCalendars([
      { id: 'a', name: 'A', url: a, events: [{ date: '2026-01-01', title: 'A old' }], updatedAt: 0 },
    ]);
    gate(a);
    const refresh = cal.refreshCalendars();
    await tick();
    expect(h.fetches).toEqual([a]);
    await cal.followCalendar(b);
    expect(stored().map((c) => c.url)).toContain(b);
    h.gates.get(a)!.release();
    await refresh;
    const urls = stored().map((c) => c.url);
    expect(urls).toContain(a);
    expect(urls).toContain(b);
    expect(stored().find((c) => c.url === a)!.events[0]!.title).toBe('A new');
  });

  it('remove during a refresh fetch is not resurrected', async () => {
    const a = 'https://example.com/a.ics';
    const b = 'https://example.com/b.ics';
    h.ics = { [a]: ics('A new'), [b]: ics('B new') };
    const cal = await freshCalendars([
      { id: 'a', name: 'A', url: a, events: [], updatedAt: 0 },
      { id: 'b', name: 'B', url: b, events: [], updatedAt: 0 },
    ]);
    gate(a);
    gate(b);
    const refresh = cal.refreshCalendars();
    await tick();
    await cal.removeCalendar('b');
    h.gates.get(a)!.release();
    h.gates.get(b)!.release();
    await refresh;
    expect(stored().map((c) => c.id)).toEqual(['a']);
    expect(stored()[0]!.events[0]!.title).toBe('A new');
  });

  it('force joining a non-force flight does not re-fetch or re-record the just-refreshed', async () => {
    const a = 'https://example.com/a.ics';
    h.ics = { [a]: ics('A new') };
    const cal = await freshCalendars([
      { id: 'a', name: 'A', url: a, events: [], updatedAt: 0 },
    ]);
    gate(a);
    const first = cal.refreshCalendars(false);
    await tick();
    const forced = cal.refreshCalendars(true);
    const forcedAgain = cal.refreshCalendars(true);
    h.gates.get(a)!.release();
    await Promise.all([first, forced, forcedAgain]);
    expect(h.fetches).toEqual([a]);
    expect(h.records).toEqual(['calendar subscription refresh']);
    // a standalone force after completion is a new pass and re-fetches
    await cal.refreshCalendars(true);
    expect(h.fetches).toEqual([a, a]);
  });

  it('force chain still fetches calendars that were not due in the first pass', async () => {
    const a = 'https://example.com/a.ics';
    const b = 'https://example.com/b.ics';
    h.ics = { [a]: ics('A new'), [b]: ics('B new') };
    const cal = await freshCalendars([
      { id: 'a', name: 'A', url: a, events: [], updatedAt: 0 },
      { id: 'b', name: 'B', url: b, events: [], updatedAt: Date.now() },
    ]);
    gate(a);
    const first = cal.refreshCalendars(false);
    await tick();
    const forced = cal.refreshCalendars(true);
    h.gates.get(a)!.release();
    await Promise.all([first, forced]);
    expect(h.fetches).toEqual([a, b]);
    expect(stored().find((c) => c.id === 'b')!.events[0]!.title).toBe('B new');
  });
});
