// Day 4 acceptance: ask the vault, get a sourced answer, disclosure log
// grows by exactly two hash-chained lines; L3 + cloud is blocked unless
// the vault is marked synthetic; Local (Ollama) failure is honest.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { askAi, cloudBlocked, deriveReminders, pageLevel, readAiConfig, retrieve, vaultIsSynthetic } from './ai';
import { DISCLOSURE_FILE, DisclosureLog, verifyDisclosure } from './disclosure';

const VAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../files/aldermere-vault');

function readVault(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) Object.assign(out, readVault(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });

function page(id: string, title: string, extra: Record<string, unknown> = {}, tags: string[] = []): PageMeta {
  return {
    id,
    parentId: null,
    title,
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 0,
    updatedAt: 0,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags,
    properties: {},
    extra,
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

/** real (non-synthetic) vault: unmarked pages are L3 by default */
function realState(): WorkspaceState {
  return {
    pages: {
      home: page('home', 'Home'),
      secret: page('secret', 'Settlement Note'),
      pub: page('pub', 'Procedural Order', { classification: 'L1' }),
    },
    docs: {
      home: doc('Real case vault.'),
      secret: doc('The settlement reserve figure is GBP 410,000 and must not leave chambers.'),
      pub: doc('The hearing is listed in London.'),
    },
  };
}

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({
    read: async () => text,
    write: async (t) => {
      text = t;
    },
  });
}

const noFetch = async (): Promise<Response> => {
  throw new Error('fetch must not be called');
};

describe('ai layer guardrails', () => {
  it('defaults unmarked pages to L3 and reads explicit classification', () => {
    expect(pageLevel(page('a', 'A'))).toBe('L3');
    expect(pageLevel(page('b', 'B', { classification: 'L1' }))).toBe('L1');
    expect(pageLevel(page('c', 'C', {}, ['l2']))).toBe('L2');
    expect(vaultIsSynthetic(realState())).toBe(false);
  });

  it('blocks L3 + cloud before any fetch, still writes both disclosure lines', async () => {
    const log = memoryLog();
    const result = await askAi({
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'demo',
      log,
      config: { ...readAiConfig({}), cloudEndpoint: 'https://example.invalid/v1' },
      fetchImpl: noFetch,
    });
    expect(result.status).toBe('blocked');
    expect(result.answer).toContain('Not sent to the cloud');
    expect(result.answer).not.toContain('410,000');
    const entries = await log.entries();
    expect(entries.map((e) => e.kind)).toEqual(['ai.ask', 'ai.result']);
    expect(entries[1]!.summary).toContain('BLOCKED');
    expect(await verifyDisclosure(entries)).toBe(true);
  });

  it('refuses with no source instead of inventing, and logs it', async () => {
    const log = memoryLog();
    const result = await askAi({
      state: realState(),
      question: 'What did the expert say about quantum meruit xyzzy?',
      mode: 'demo',
      log,
      config: readAiConfig({}),
      fetchImpl: noFetch,
    });
    expect(result.status).toBe('no-source');
    expect(result.sources).toHaveLength(0);
    expect((await log.entries()).map((e) => e.kind)).toEqual(['ai.ask', 'ai.result']);
  });

  it('local mode with Ollama down fails honestly and keeps the sources', async () => {
    const log = memoryLog();
    const result = await askAi({
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'local',
      log,
      config: readAiConfig({}),
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(result.status).toBe('unavailable');
    expect(result.provenance).toContain('Ollama unreachable');
    expect(result.sources.length).toBeGreaterThan(0);
    const entries = await log.entries();
    expect(entries[1]!.summary).toContain('FAILED');
    expect(await verifyDisclosure(entries)).toBe(true);
  });

  it('local mode answers through the Ollama endpoint when it responds', async () => {
    const log = memoryLog();
    let url = '';
    const result = await askAi({
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'local',
      log,
      config: readAiConfig({}),
      fetchImpl: async (u) => {
        url = u;
        return new Response(JSON.stringify({ message: { content: 'GBP 410,000 [1].' } }), { status: 200 });
      },
    });
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(result.status).toBe('answered');
    expect(result.sources[0]!.title).toBe('Settlement Note');
    expect((await log.entries())[1]!.summary).toContain('Ollama llama3.1');
  });

  it('demo with a configured endpoint calls it and cites sources', async () => {
    const log = memoryLog();
    const synthetic: WorkspaceState = {
      pages: { home: page('home', 'Home'), inv: page('inv', 'Invoice INV-1') },
      docs: { home: doc('Synthetic data only.'), inv: doc('Invoice INV-1 is for GBP 500,000.') },
    };
    expect(vaultIsSynthetic(synthetic)).toBe(true);
    expect(cloudBlocked('demo', retrieve(synthetic, 'invoice amount'))).toHaveLength(0);
    const result = await askAi({
      state: synthetic,
      question: 'What is invoice INV-1 for?',
      mode: 'demo',
      log,
      config: { ...readAiConfig({}), cloudEndpoint: 'https://demo.example/v1', cloudModel: 'demo-x' },
      fetchImpl: async (u, init) => {
        expect(u).toBe('https://demo.example/v1/chat/completions');
        expect(String(init.body)).toContain('[1] Invoice INV-1');
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'GBP 500,000 [1].' } }] }),
          { status: 200 },
        );
      },
    });
    expect(result.status).toBe('answered');
    expect(result.provenance).toContain('synthetic data only');
    const entries = await log.entries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.summary).toContain('synthetic demo data');
  });
});

describe.skipIf(!existsSync(VAULT))('Aldermere vault, Day 4 ask round-trip', () => {
  it('answers with sources, log +2 lines, chain verified; reminders derived', async () => {
    let counter = 0;
    const vault = new MemoryVault(readVault(VAULT));
    const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
      delayMs: 0,
    });
    if (!opened.ok) throw new Error(opened.error);
    const session = opened.value;
    const state = session.getState();
    expect(vaultIsSynthetic(state)).toBe(true);

    const log = new DisclosureLog({
      read: () => session.readMeta(DISCLOSURE_FILE),
      write: (text) => session.writeMeta(DISCLOSURE_FILE, text),
    });
    const before = (await log.entries()).length;

    // Demo, no endpoint configured in this environment: labelled fallback
    const result = await askAi({
      state,
      question: 'Which email directed payment of INV-1041 to a new bank account?',
      mode: 'demo',
      log,
      config: readAiConfig({}),
      fetchImpl: noFetch,
    });
    expect(result.status).toBe('fallback');
    expect(result.provenance).toContain('not a model answer');
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.map((s) => s.title).join(' ')).toContain('R-2');
    expect(result.answer).toContain('[1]');

    const entries = await log.entries();
    expect(entries).toHaveLength(before + 2);
    expect(entries.slice(-2).map((e) => e.kind)).toEqual(['ai.ask', 'ai.result']);
    expect(entries.at(-1)!.summary).toContain('R-2');
    expect(await verifyDisclosure(entries)).toBe(true);

    // Today reminders are computed, not canned: pin the demo clock
    const reminders = deriveReminders(state, new Date('2026-01-09T00:00:00'));
    const labels = reminders.map((r) => r.label).join(' | ');
    expect(labels).toContain('Joint chronology exchange in 7 days');
    expect(labels).toMatch(/\d+ disputed chronology events/);
    expect(labels).not.toContain('overdue');

    await session.flush();
    expect(vault.text(`.morrow/${DISCLOSURE_FILE}`)!.trim().split('\n')).toHaveLength(before + 2);
    await session.close();
  });
});
