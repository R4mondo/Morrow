// @vitest-environment happy-dom
// 2026-12-20 (kimi26): MiniCPM local default + HybridRetriever wired into
// askAi. Local asks retrieve first (BM25/entity), cite file+paragraph,
// refuse unmatched entities, and disclosure records retrieval + the
// actual model name called.
import { describe, expect, it, vi } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { askAi, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';
import { BACKUP_LOCAL_MODEL, DEFAULT_LOCAL_MODEL, localProvider } from './gateway';
import { findPassageElement } from './rightpanel';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import seed from './seed-vault.json';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string): DocNode => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] });

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
  return {
    id, parentId: null, title, icon: null, kind: 'page', order: 0,
    createdAt: 0, updatedAt: 0, trashedAt: null, archivedAt: null,
    hideTasks: false, favorite: false, dailyDate: null, lastOpenedAt: null,
    tags: [], properties: {}, extra, database: null, cover: null, encrypted: false,
  } as PageMeta;
}

function syntheticState(): WorkspaceState {
  return {
    pages: {
      invoice: page('invoice', 'C-4 Invoice INV-1041', { synthetic: true, classification: 'L2' }),
      memo: page('memo', 'Internal Memo', { synthetic: true, classification: 'L2' }),
    },
    docs: {
      invoice: {
        type: 'doc',
        content: [
          heading('Payment instructions'),
          para('Invoice INV-1041 is for GBP 500,000, payable to Aldermere Components Ltd bank account 4021 7788 9034 2210 within thirty days.'),
          para('Late payment bears interest at eight percent per annum.'),
        ],
      },
      memo: { type: 'doc', content: [para('The office lease renews in June and the printer needs toner.')] },
    },
  };
}

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({
    read: async () => text,
    write: async (t) => { text = t; },
  });
}

describe('MiniCPM local default (kimi26)', () => {
  it('defaults to MiniCPM, keeps qwen2.5:3b as named backup, env overrides', () => {
    expect(DEFAULT_LOCAL_MODEL).toBe('openbmb/minicpm5-2b:2b');
    expect(BACKUP_LOCAL_MODEL).toBe('qwen2.5:3b');
    expect(readAiConfig({}).ollamaModel).toBe('openbmb/minicpm5-2b:2b');
    expect(localProvider().model).toBe('openbmb/minicpm5-2b:2b');
    expect(readAiConfig({ VITE_WHOOP_OLLAMA_MODEL: 'qwen2.5:3b' }).ollamaModel).toBe('qwen2.5:3b');
  });
});

describe('askAi hybrid retrieval (kimi26)', () => {
  it('retrieves the INV-1041 passage with file+paragraph citation, calls MiniCPM, logs retrieval', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ message: { content: 'GBP 500,000 [1].' } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    });
    const log = memoryLog();
    const result = await askAi({ history: [], unreadable: new Set(),
      state: syntheticState(),
      question: 'What amount is invoice INV-1041 and what are the payment instructions?',
      mode: 'local',
      log,
      config: readAiConfig({}),
      fetchImpl: fetchImpl as never,
    });
    expect(result.status).toBe('answered');
    expect(result.sources[0]).toMatchObject({ pageId: 'invoice', title: 'C-4 Invoice INV-1041' });
    expect(result.sources[0]!.text).toContain('GBP 500,000');
    expect(result.sources[0]!.anchor).toContain('Payment instructions');
    expect(result.sources[0]!.paragraph).toBeGreaterThanOrEqual(1);
    // actual model called is the MiniCPM default, and disclosure says so
    expect(bodies[0]!.model).toBe('openbmb/minicpm5-2b:2b');
    const entries = await log.entries();
    const summaries = entries.map((e) => e.summary).join('\n');
    expect(summaries).toContain('model openbmb/minicpm5-2b:2b at localhost:11434 (local)');
    expect(summaries).toMatch(/retrieval hybrid-lexical/);
    expect(summaries).toMatch(/query level L[0-3]/);
    expect(summaries).toMatch(/matched \d+/);
    expect(summaries).toContain('C-4 Invoice INV-1041');
  });

  it('unmatched entity: not established, no model call, nothing invented', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const log = memoryLog();
    const result = await askAi({ history: [], unreadable: new Set(),
      state: syntheticState(),
      question: 'What amount is invoice INV-9999?',
      mode: 'local',
      log,
      config: readAiConfig({}),
      fetchImpl: fetchImpl as never,
    });
    expect(result.status).toBe('no-source');
    expect(result.answer).toContain('Not established in the available record');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('L3 material in Demo cloud mode stays blocked with hybrid sources', async () => {
    const state: WorkspaceState = {
      pages: { secret: page('secret', 'Settlement Note') },
      docs: { secret: { type: 'doc', content: [para('The settlement reserve figure is GBP 750,000 and must stay confidential.')] } },
    };
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const result = await askAi({ history: [], unreadable: new Set(),
      state,
      question: 'What is the settlement reserve figure?',
      mode: 'demo',
      log: memoryLog(),
      config: { cloudEndpoint: 'https://cloud.example.com', cloudModel: 'demo-model', ollamaEndpoint: 'http://localhost:11434', ollamaModel: DEFAULT_LOCAL_MODEL },
      fetchImpl: fetchImpl as never,
    });
    expect(result.status).toBe('blocked');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('citation jump target (kimi26)', () => {
  it('finds the passage element by text, else by heading anchor', () => {
    document.body.innerHTML =
      '<div class="ProseMirror"><h2>Payment instructions</h2>' +
      '<p>Invoice INV-1041 is for GBP 500,000, payable within thirty days.</p>' +
      '<p>Unrelated paragraph about the lease.</p></div>';
    const byText = findPassageElement(document, {
      text: 'Invoice INV-1041 is for GBP 500,000, payable to Aldermere Components Ltd bank account 4021 7788 9034 2210 within thirty days.',
      anchor: 'Payment instructions',
    });
    expect(byText?.tagName).toBe('P');
    const byAnchor = findPassageElement(document, { text: 'amount: 500000', anchor: 'Payment instructions' });
    expect(byAnchor?.tagName).toBe('H2');
    expect(findPassageElement(document, { text: 'nothing like this exists here', anchor: 'Nope' })).toBeNull();
    // field citation lands on the value in the body, else the title heading
    const byField = findPassageElement(document, { text: 'amount: 500000', anchor: 'properties', title: 'C-4 Invoice INV-1041' });
    expect(byField?.textContent).toContain('500,000');
    document.body.innerHTML = '<div class="ProseMirror"><h1>Invoice INV-1041 issued</h1><p>2025-03-20 · Aldermere · Agreed</p></div>';
    const byTitle = findPassageElement(document, { text: 'source: [[C-4 Invoice INV-1041]]', anchor: 'properties', title: '2025-03-20 Invoice INV-1041 issued' });
    expect(byTitle?.tagName).toBe('H1');
  });
});

describe('Aldermere synthetic seed, hybrid ask (kimi26)', () => {
  it('INV-1041 amount/payment question retrieves the invoice passage; unknown invoice not established', async () => {
    let counter = 0;
    const vault = new MemoryVault(seed.files as Record<string, string>);
    const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    const state = opened.value.getState();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: 'GBP 500,000 [1].' } }), { status: 200 }));
    const log = memoryLog();
    const result = await askAi({ history: [], unreadable: new Set(),
      state,
      question: 'What amount is invoice INV-1041 and where was payment directed?',
      mode: 'local', log, config: readAiConfig({}), fetchImpl: fetchImpl as never,
    });
    expect(result.status).toBe('answered');
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.map((x) => `${x.title} ${x.text}`).join('\n')).toContain('INV-1041');
    expect(result.sources.map((x) => x.text).join('\n')).toMatch(/500,?000/);
    expect((await log.entries()).map((e) => e.summary).join('\n')).toContain('retrieval hybrid-lexical');

    const miss = await askAi({ history: [], unreadable: new Set(),
      state,
      question: 'What amount is invoice INV-9999?',
      mode: 'local', log: memoryLog(), config: readAiConfig({}), fetchImpl: fetchImpl as never,
    });
    expect(miss.status).toBe('no-source');
    expect(miss.answer).toContain('Not established in the available record');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
