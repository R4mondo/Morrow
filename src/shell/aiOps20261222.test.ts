// @vitest-environment happy-dom
// Woop AI ops fixes (2026-12-22 overnight E, kimi26): think:false on the
// local Ollama call, 60s ask timeout with timeout/unreachable wording
// split, B-rules + today in the system prompt, clickable [n] citations
// with minimal markdown, and mode labels by real endpoint locality.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { askAi, providerLocalityLabel, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';
import { chatCompletion, localProvider } from './gateway';
import { RightPanelTabs } from './rightpanel';
import type { RightPanelTabsProps } from './rightpanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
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
    tags: [],
    properties: {},
    extra,
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

function realState(): WorkspaceState {
  return {
    pages: { home: page('home', 'Home'), secret: page('secret', 'Settlement Note') },
    docs: {
      home: doc('Real case vault.'),
      secret: doc('The settlement reserve figure is GBP 410,000 and must not leave chambers.'),
    },
  };
}

function syntheticState(): WorkspaceState {
  return {
    pages: {
      home: page('home', 'Home', { synthetic: true }),
      inv: page('inv', 'Invoice INV-1', { synthetic: true }),
    },
    docs: { home: doc('Synthetic data only.'), inv: doc('Invoice INV-1 is for GBP 500,000.') },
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

const ollamaAnswer = async () =>
  new Response(JSON.stringify({ message: { content: 'GBP 410,000 [1].' } }), { status: 200 });

describe('① think:false + 60s timeout + wording split (kimi26)', () => {
  it('local ask posts think:false to Ollama and arms a 60s (not 10s) timeout', async () => {
    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return realSetTimeout(fn, ms) as unknown as number;
    }) as typeof setTimeout);
    let body: Record<string, unknown> = {};
    try {
      const result = await askAi({
        history: [],
        unreadable: new Set(),
        state: realState(),
        question: 'What is the settlement reserve figure?',
        mode: 'local',
        log: memoryLog(),
        config: readAiConfig({}),
        fetchImpl: async (_u, init) => {
          body = JSON.parse(String(init.body)) as Record<string, unknown>;
          return ollamaAnswer();
        },
      });
      expect(result.status).toBe('answered');
    } finally {
      spy.mockRestore();
    }
    expect(body.think).toBe(false);
    expect(body.stream).toBe(false);
    expect(delays).toContain(60_000);
    expect(delays).not.toContain(10_000);
  });

  it('demo cloud body carries no think field (OpenAI shape unchanged)', async () => {
    let body: Record<string, unknown> = {};
    const result = await askAi({
      history: [],
      unreadable: new Set(),
      state: syntheticState(),
      question: 'What is invoice INV-1 for?',
      mode: 'demo',
      log: memoryLog(),
      config: { ...readAiConfig({}), cloudEndpoint: 'https://demo.example/v1', cloudModel: 'demo-x' },
      fetchImpl: async (_u, init) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ choices: [{ message: { content: 'GBP 500,000 [1].' } }] }), {
          status: 200,
        });
      },
    });
    expect(result.status).toBe('answered');
    expect(body).not.toHaveProperty('think');
  });

  it('think:false does not change egress: L3 to a remote Ollama is still blocked pre-fetch', async () => {
    let fetched = false;
    await expect(
      chatCompletion({
        provider: { ...localProvider(), baseUrl: 'https://ollama.example.com' },
        messages: [{ role: 'user', content: 'q' }],
        level: 'L3',
        think: false,
        fetchImpl: async () => {
          fetched = true;
          return ollamaAnswer();
        },
      } as Parameters<typeof chatCompletion>[0]),
    ).rejects.toMatchObject({ code: 'egress-blocked' });
    expect(fetched).toBe(false);
  });

  it('a timeout says timed out / still loading, never "not reachable / start it"', async () => {
    const result = await askAi({
      history: [],
      unreadable: new Set(),
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'local',
      log: memoryLog(),
      config: readAiConfig({}),
      timeoutMs: 20,
      fetchImpl: (_u, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    } as Parameters<typeof askAi>[0]);
    expect(result.status).toBe('unavailable');
    expect(result.answer).toMatch(/did not answer within|timed out/i);
    expect(result.answer).not.toMatch(/not reachable|Start it/i);
    expect(result.provenance).toMatch(/timed out/i);
    expect(result.provenance).not.toMatch(/unreachable/i);
    expect(result.sources.length).toBeGreaterThan(0);
  });

  it('an unreachable endpoint still says not reachable (wording stays split)', async () => {
    const result = await askAi({
      history: [],
      unreadable: new Set(),
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'local',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(result.status).toBe('unavailable');
    expect(result.answer).toMatch(/not reachable/i);
    expect(result.answer).not.toMatch(/did not answer within/i);
  });
});

describe('② system prompt B-rules + today (kimi26)', () => {
  async function capturedSystem(over: Partial<Parameters<typeof askAi>[0]>): Promise<string> {
    let system = '';
    await askAi({
      history: [],
      unreadable: new Set(),
      state: realState(),
      question: 'What is the settlement reserve figure?',
      mode: 'local',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] };
        system = body.messages.find((m) => m.role === 'system')!.content;
        // sources must stay out of the system message (untrusted evidence)
        expect(system).not.toContain('410,000');
        return ollamaAnswer();
      },
      ...over,
    } as Parameters<typeof askAi>[0]);
    return system;
  }

  it('carries file-status, citation-format, length and abbreviation rules', async () => {
    const system = await capturedSystem({});
    // draft/unsigned is not in effect; future is not happened; disputed is not decided
    expect(system).toMatch(/draft|unsigned/i);
    expect(system).toMatch(/not in effect|does not take effect|not effective/i);
    expect(system).toMatch(/future|scheduled/i);
    expect(system).toMatch(/disputed|reserved/i);
    // [n] citation forced, never "Source n" prose
    expect(system).toContain('[1]');
    expect(system).toMatch(/never write "Source|do not write "Source/i);
    // ≤3 sentences
    expect(system).toMatch(/at most 3 sentences|no more than 3 sentences|≤ ?3 sentences/i);
    // do not expand abbreviations the sources do not expand
    expect(system).toMatch(/do not expand abbreviations/i);
    // untrusted-evidence rule survives
    expect(system).toMatch(/untrusted evidence/i);
  });

  it('injects today: explicit today wins; synthetic vault defaults to the demo clock', async () => {
    const explicit = await capturedSystem({ today: new Date(2027, 2, 4) } as Partial<
      Parameters<typeof askAi>[0]
    >);
    expect(explicit).toContain('2027-03-04');
    const demo = await capturedSystem({
      state: syntheticState(),
      question: 'What is invoice INV-1 for?',
    });
    expect(demo).toContain('2026-01-09');
  });
});

async function mount(props: Partial<RightPanelTabsProps>, storageKey: string) {
  localStorage.removeItem(storageKey);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const full: RightPanelTabsProps = {
    chat: [],
    aiMode: 'demo',
    onAsk: vi.fn(async () => undefined),
    storageKey,
    ...props,
  };
  await act(async () => root.render(createElement(RightPanelTabs, full)));
  const click = async (el: Element) => {
    await act(async () => {
      el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
  };
  return { host, root, click };
}

const src = (pageId: string, title: string) => ({
  pageId,
  title,
  anchor: '¶1',
  text: `passage of ${title}`,
  level: 'L3' as const,
  synthetic: false,
  score: 1,
});

describe('③ clickable [n] + minimal markdown (kimi26)', () => {
  it('renders bold/list, makes valid [n] jump to its source, leaves invalid [n] inert', async () => {
    const onOpenDoc = vi.fn();
    const text =
      '**GBP 410,000** is the reserve [1].\n\n- First point [2]\n- Second point [9]\n\nPlain tail [1, 2].';
    const { host, click } = await mount(
      {
        onOpenDoc,
        chat: [
          {
            role: 'ai',
            text,
            result: {
              status: 'answered',
              mode: 'local',
              provenance: 'Answered locally.',
              answer: text,
              sources: [src('p1', 'Settlement Note'), src('p2', 'Order'), src('p3', 'Uncited Doc')],
            },
          },
        ],
      },
      'rp-aiops-cite',
    );
    const answer = host.querySelector('.rp-answer')!;
    // markdown rendered, not literal
    expect(answer.querySelector('strong')!.textContent).toBe('GBP 410,000');
    expect(answer.textContent).not.toContain('**');
    expect(answer.querySelectorAll('li')).toHaveLength(2);
    // valid citations are buttons; [9] (no such source) is not
    const cites = [...answer.querySelectorAll<HTMLButtonElement>('button.rp-cite')];
    expect(cites.map((b) => b.textContent)).toEqual(['[1]', '[2]', '[1]', '[2]']);
    expect(answer.textContent).toContain('[9]');
    await click(cites[1]!);
    expect(onOpenDoc).toHaveBeenCalledWith('p2');
    // uncited source chip is marked, cited ones are not
    const chips = [...host.querySelectorAll('.rp-source')];
    expect(chips[0]!.textContent).not.toContain('not cited');
    expect(chips[2]!.textContent).toContain('not cited');
  });

  it('model text cannot inject markup or links', async () => {
    const text = '<img src=x onerror=alert(1)> [click](https://evil.example) **<b>x</b>** [1]';
    const { host } = await mount(
      {
        chat: [
          {
            role: 'ai',
            text,
            result: {
              status: 'answered',
              mode: 'local',
              provenance: 'p',
              answer: text,
              sources: [src('p1', 'Doc')],
            },
          },
        ],
      },
      'rp-aiops-xss',
    );
    const answer = host.querySelector('.rp-answer')!;
    expect(answer.querySelector('img')).toBeNull();
    expect(answer.querySelector('a')).toBeNull();
    expect(answer.textContent).toContain('<img');
  });
});

describe('④ mode label by real endpoint locality (kimi26)', () => {
  const cfg = (over: Partial<ReturnType<typeof readAiConfig>>) => ({ ...readAiConfig({}), ...over });

  it('providerLocalityLabel: demo with no endpoint is a local extract, not remote', () => {
    const label = providerLocalityLabel('demo', cfg({ cloudEndpoint: '' }));
    expect(label).toMatch(/no endpoint/i);
    expect(label).not.toMatch(/remote|data leaves/i);
  });

  it('composer note: demo without endpoint never says Cloud', async () => {
    const { host } = await mount(
      { aiMode: 'demo', aiConfig: cfg({ cloudEndpoint: '' }) } as Partial<RightPanelTabsProps>,
      'rp-aiops-demo-none',
    );
    const note = host.querySelector('.rp-mode-note')!;
    expect(note.textContent).not.toContain('Cloud');
    expect(note.textContent).toMatch(/local extract/i);
  });

  it('composer note: demo on a remote endpoint still says Cloud · Demo', async () => {
    const { host } = await mount(
      {
        aiMode: 'demo',
        aiConfig: cfg({ cloudEndpoint: 'https://demo.example/v1' }),
      } as Partial<RightPanelTabsProps>,
      'rp-aiops-demo-remote',
    );
    expect(host.querySelector('.rp-mode-note')!.textContent).toContain('Cloud · Demo · logged');
  });

  it('composer note: local mode on a remote endpoint never says Local', async () => {
    const { host } = await mount(
      {
        aiMode: 'local',
        aiConfig: cfg({ ollamaEndpoint: 'https://ollama.example.com' }),
      } as Partial<RightPanelTabsProps>,
      'rp-aiops-local-remote',
    );
    const note = host.querySelector('.rp-mode-note')!;
    expect(note.textContent).not.toContain('Local');
    expect(note.textContent).toMatch(/remote/i);
  });

  it('composer note: local mode on loopback still says Local · logged', async () => {
    const { host } = await mount(
      { aiMode: 'local', aiConfig: cfg({}) } as Partial<RightPanelTabsProps>,
      'rp-aiops-local-loop',
    );
    expect(host.querySelector('.rp-mode-note')!.textContent).toContain('Local · logged');
  });
});
