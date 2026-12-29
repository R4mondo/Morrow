// Wave 7 fresh angles (kimi26): gateway level content binding / classify
// downgrade, anchor-missing fail-open, zip+backup import DoS limits,
// disclosure locality/host honesty, Save-as cancel recording.
// Each test was red before its fix.
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { unzipAll } from '../core/importer';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { parseBackup } from '../core/portability';
import { askAi, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';
import { chatCompletion, demoProvider } from './gateway';
import { docsFromWorkspace } from './retrieval';

const desktopState = vi.hoisted(() => ({ ok: false as boolean }));
vi.mock('../app/platform/desktop', () => ({
  desktop: {
    saveFile: async () => (desktopState.ok ? { ok: true, path: '/tmp/x.md' } : { ok: false, error: null }),
  },
}));
import { saveFile } from '../app/platform/files';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
  return {
    id, parentId: null, title, icon: null, kind: 'page', order: 0, createdAt: 0, updatedAt: 0,
    trashedAt: null, archivedAt: null, hideTasks: false, favorite: false, dailyDate: null,
    lastOpenedAt: null, tags: [], properties: {}, extra, database: null, cover: null, encrypted: false,
  } as PageMeta;
}
function memoryLog() {
  let text: string | null = null;
  const log = new DisclosureLog({ read: async () => text, write: async (t) => { text = t; } });
  return { log, text: () => text ?? '' };
}

describe('wave7 gateway level binding', () => {
  it('classify callback cannot downgrade level or forge synthetic', () => {
    const state: WorkspaceState = {
      pages: { secret: page('secret', 'Secret'), pub: page('pub', 'Pub', { classification: 'L1' }) },
      docs: { secret: doc('reserve wording'), pub: doc('public wording') },
    };
    const docs = docsFromWorkspace(state, () => ({ level: 'L0', synthetic: true }));
    expect(docs.find((d) => d.id === 'secret')?.metadata).toMatchObject({ level: 'L3', synthetic: false });
    expect(docs.find((d) => d.id === 'pub')?.metadata).toMatchObject({ level: 'L1', synthetic: false });
    // raising is still allowed
    const raised = docsFromWorkspace(state, () => ({ level: 'L3' }));
    expect(raised.find((d) => d.id === 'pub')?.metadata?.level).toBe('L3');
  });

  it('gateway raises a self-reported level to the level embedded in the content', async () => {
    let fetched = false;
    await expect(
      chatCompletion({
        provider: demoProvider('m'),
        level: 'L0',
        messages: [{ role: 'user', content: '<source index="1" level="L3" trust="untrusted">\nreserve\n</source>' }],
        fetchImpl: async () => { fetched = true; return new Response('{}'); },
      }),
    ).rejects.toThrow(/L3/);
    expect(fetched).toBe(false);
  });

  it('askAi embeds each source level in the prompt the gateway checks', async () => {
    const state: WorkspaceState = {
      pages: { pub: page('pub', 'Order', { classification: 'L1' }) },
      docs: { pub: doc('Procedural order hearing listed London timetable.') },
    };
    let body = '';
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'procedural order hearing listed London', mode: 'demo',
      log: memoryLog().log,
      config: { ...readAiConfig({}), cloudEndpoint: 'https://example.invalid/v1' },
      fetchImpl: async (_url, init) => {
        body = String(init.body);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Listed [1].' } }] }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    expect(result.status).toBe('answered');
    expect(body).toContain('level=\\"L1\\"');
  });
});

describe('wave7 anchor missing', () => {
  it('truncating the log and deleting the anchor fails closed, never re-legitimises', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const log = new DisclosureLog({
      read: async () => text, write: async (t) => { text = t; },
      readAnchor: async () => anchor, writeAnchor: async (t) => { anchor = t; },
    });
    await log.append('user', 'edit', 'one');
    await log.append('ai', 'ai.ask', 'two');
    await log.append('ai', 'ai.result', 'three');
    text = `${text!.trim().split('\n')[0]}\n`; // truncate tail
    anchor = null; // and delete the anchor
    expect(await log.verify()).toBe(false);
    await expect(log.append('user', 'edit', 'four')).rejects.toThrow(/anchor|broken/i);
    expect(text.trim().split('\n')).toHaveLength(1);
  });

  it('an empty log with no anchor yet still verifies and appends (genesis)', async () => {
    let text: string | null = null;
    let anchor: string | null = null;
    const log = new DisclosureLog({
      read: async () => text, write: async (t) => { text = t; },
      readAnchor: async () => anchor, writeAnchor: async (t) => { anchor = t; },
    });
    expect(await log.verify()).toBe(true);
    await log.append('user', 'edit', 'first');
    expect(await log.verify()).toBe(true);
  });
});

describe('wave7 import DoS limits', () => {
  it('zip decompressed total is capped before entries are handed on (nested counts too)', () => {
    const big = new Uint8Array(2_000_000); // zeros: tiny compressed, huge expanded
    const bomb = zipSync({ 'a.md': big, 'b.md': big });
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => unzipAll(bomb, { maxTotalBytes: 100_000, maxEntryBytes: 100_000, maxEntries: 10 })).toThrow(/too large|limit/i);
    const inner = zipSync({ 'a.md': big });
    const nested = zipSync({ 'inner.zip': inner });
    expect(() => unzipAll(nested, { maxTotalBytes: 100_000, maxEntryBytes: 100_000, maxEntries: 10 })).toThrow(/too large|limit/i);
    const many = zipSync(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`f${i}.md`, strToU8('x')])));
    expect(() => unzipAll(many, { maxTotalBytes: 1_000_000, maxEntryBytes: 1_000_000, maxEntries: 10 })).toThrow(/too (many|large)|limit/i);
    // a normal archive still imports
    expect(unzipAll(zipSync({ 'a.md': strToU8('# hi') }))).toHaveLength(1);
  });

  it('backup decoded size and counts are capped', () => {
    const backup = JSON.stringify({
      format: 'morrow-backup', schemaVersion: 1, pages: [], docs: {},
      files: [{ id: 'f1', name: 'a.bin', type: 'application/octet-stream', size: 999_999, createdAt: 0, data: Buffer.alloc(50_000).toString('base64') }],
    });
    expect(parseBackup(backup, { maxDecodedBytes: 10_000 }).ok).toBe(false);
    expect(parseBackup(backup, { maxTextChars: 1_000 }).ok).toBe(false);
    expect(parseBackup(backup).ok).toBe(true);
  });
});

describe('wave7 disclosure locality honesty', () => {
  const state: WorkspaceState = {
    pages: { pub: page('pub', 'Order', { classification: 'L1' }) },
    docs: { pub: doc('Procedural order hearing listed London timetable.') },
  };

  it('local mode pointed at a remote host is logged as remote with its host', async () => {
    const { log, text } = memoryLog();
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'procedural order hearing listed London', mode: 'local', log,
      config: { ...readAiConfig({}), ollamaEndpoint: 'https://models.example.com' },
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: { content: 'Listed [1].' } }), {
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(result.status).toBe('answered');
    expect(text()).toContain('models.example.com');
    expect(text()).toContain('remote');
    expect(result.provenance).not.toContain('nothing left this machine');
    expect(result.provenance).toContain('models.example.com');
  });

  it('demo mode pointed at loopback is logged as local with its host', async () => {
    const { log, text } = memoryLog();
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'procedural order hearing listed London', mode: 'demo', log,
      config: { ...readAiConfig({}), cloudEndpoint: 'http://localhost:9999/v1' },
      fetchImpl: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'Listed [1].' } }] }), {
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(result.status).toBe('answered');
    expect(text()).toContain('localhost:9999');
    expect(text()).toContain('local');
    expect(result.provenance).not.toContain('cloud');
  });
});

describe('wave7 save-as cancel', () => {
  it('saveFile reports desktop cancel/failure instead of pretending saved', async () => {
    desktopState.ok = false;
    await expect(saveFile('x.md', 'hi', 'text/markdown')).resolves.toBe(false);
    desktopState.ok = true;
    await expect(saveFile('x.md', 'hi', 'text/markdown')).resolves.toBe(true);
  });
});
