// M1 ④ API Gateway acceptance: classification guard (L3 loopback-only,
// L2 confirmed-before-egress), AUX/Ollama/custom call shapes, Test
// connection, key handling, and error normalisation — all with a mock
// fetch; no real endpoint and no real key is ever touched.
import { describe, expect, it, vi } from 'vitest';
import {
  GatewayError,
  MemoryKeyStore,
  assertEgressAllowed,
  chatCompletion,
  demoProvider,
  describeProvider,
  highestLevel,
  isLoopbackUrl,
  listModels,
  localProvider,
  normalizeLevel,
  testConnection,
  type FetchImpl,
  type ProviderConfig,
} from './gateway';

const FAKE_KEY = 'test-key-not-real';
const aux = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  ...demoProvider('some-model', 'aux-key-ref'),
  ...over,
});
const ollama = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({ ...localProvider(), ...over });
const custom = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: 'custom-1',
  kind: 'custom',
  label: 'Custom',
  baseUrl: 'https://models.example.com/v1',
  model: 'm1',
  ...over,
});

interface Call {
  url: string;
  init: RequestInit;
}

function mockFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const openAiAnswer = (text = 'Answer [1].') =>
  json({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 3 } });
const bodyOf = (call: Call) => JSON.parse(String(call.init.body)) as Record<string, unknown>;
const headersOf = (call: Call) => call.init.headers as Record<string, string>;
const msgs = [{ role: 'user' as const, content: 'question' }];

async function expectGatewayError(p: Promise<unknown>, code: string): Promise<GatewayError> {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).code).toBe(code);
    return error as GatewayError;
  }
  throw new Error(`expected GatewayError ${code}, but the call succeeded`);
}

describe('presets (M0 defaults)', () => {
  it('demo defaults to AUX Router, formal defaults to local Ollama', () => {
    expect(demoProvider('m').baseUrl).toBe('https://api.auxrouter.com/v1');
    expect(demoProvider('m').kind).toBe('aux');
    expect(localProvider().baseUrl).toBe('http://localhost:11434');
    expect(localProvider().kind).toBe('ollama');
  });

  it('persistable config carries a key reference, never a key', () => {
    const config = demoProvider('m', 'aux-key-ref');
    expect(config.apiKeyRef).toBe('aux-key-ref');
    expect(JSON.stringify(config)).not.toContain(FAKE_KEY);
    expect(describeProvider(config)).toBe('AUX Router · m · api.auxrouter.com · remote');
  });
});

describe('isLoopbackUrl', () => {
  it('accepts only destinations that cannot leave the machine', () => {
    for (const ok of ['http://localhost:11434', 'http://127.0.0.1:11434', 'http://127.5.0.9', 'http://[::1]:11434', 'http://ollama.localhost:11434']) {
      expect(isLoopbackUrl(ok), ok).toBe(true);
    }
    for (const no of [
      'https://api.auxrouter.com/v1',
      'http://localhost.evil.com',
      'http://evil-localhost.com',
      'http://0.0.0.0:11434',
      'http://192.168.1.10:11434',
      'http://10.0.0.5:11434',
      'not a url',
    ]) {
      expect(isLoopbackUrl(no), no).toBe(false);
    }
  });
});

describe('assertEgressAllowed', () => {
  it('L3: loopback only, confirmation cannot override', () => {
    expect(() => assertEgressAllowed('L3', ollama())).not.toThrow();
    expect(() => assertEgressAllowed('L3', custom({ baseUrl: 'http://127.0.0.1:1234/v1' }))).not.toThrow();
    for (const provider of [aux(), custom(), ollama({ baseUrl: 'http://192.168.1.10:11434' })]) {
      expect(() => assertEgressAllowed('L3', provider)).toThrowError(
        expect.objectContaining({ code: 'egress-blocked' }),
      );
      expect(() => assertEgressAllowed('L3', provider, { confirmed: true })).toThrowError(
        expect.objectContaining({ code: 'egress-blocked' }),
      );
    }
  });

  it('L2: remote needs confirmed, loopback needs none', () => {
    expect(() => assertEgressAllowed('L2', aux())).toThrowError(
      expect.objectContaining({ code: 'confirmation-required' }),
    );
    expect(() => assertEgressAllowed('L2', aux(), { confirmed: false })).toThrowError(
      expect.objectContaining({ code: 'confirmation-required' }),
    );
    expect(() => assertEgressAllowed('L2', aux(), { confirmed: true })).not.toThrow();
    expect(() => assertEgressAllowed('L2', ollama())).not.toThrow();
  });

  it('L0/L1 may go remote over https; L1+ plaintext http remote is refused', () => {
    expect(() => assertEgressAllowed('L0', aux())).not.toThrow();
    expect(() => assertEgressAllowed('L1', aux())).not.toThrow();
    const httpRemote = custom({ baseUrl: 'http://models.example.com/v1' });
    expect(() => assertEgressAllowed('L0', httpRemote)).not.toThrow();
    expect(() => assertEgressAllowed('L1', httpRemote)).toThrowError(
      expect.objectContaining({ code: 'egress-blocked' }),
    );
    expect(() => assertEgressAllowed('L2', httpRemote, { confirmed: true })).toThrowError(
      expect.objectContaining({ code: 'egress-blocked' }),
    );
  });

  it('rejects malformed config and embedded credentials', () => {
    expect(() => assertEgressAllowed('L0', custom({ baseUrl: '::nope' }))).toThrowError(
      expect.objectContaining({ code: 'invalid-config' }),
    );
    expect(() => assertEgressAllowed('L0', custom({ baseUrl: 'https://user:pass@models.example.com/v1' }))).toThrowError(
      expect.objectContaining({ code: 'invalid-config' }),
    );
  });

  it('highestLevel takes the maximum classification, fail-closed', () => {
    // empty set: caller cannot name the classification, so it is L3
    expect(highestLevel([])).toBe('L3');
    expect(highestLevel(['L1', 'L3', 'L2'])).toBe('L3');
    expect(highestLevel(['L0', 'L2'])).toBe('L2');
    expect(highestLevel(['L0'])).toBe('L0');
    // non-canonical entries never dilute the result
    expect(highestLevel(['l1', ' L2 '])).toBe('L2');
    expect(highestLevel(['L1', undefined])).toBe('L3');
    expect(highestLevel([null])).toBe('L3');
  });

  it('normalizeLevel recognises only exact L0-L3, everything else is L3', () => {
    expect(normalizeLevel('L0')).toBe('L0');
    expect(normalizeLevel(' l2 ')).toBe('L2');
    for (const bad of [undefined, null, '', 'l3x', 'L4', 'confidential', 3, {}, []]) {
      expect(normalizeLevel(bad), String(bad)).toBe('L3');
    }
  });

  it('assertEgressAllowed fails closed on non-canonical levels', () => {
    for (const bad of ['l3', ' L3', undefined, null, 'secret']) {
      expect(
        () => assertEgressAllowed(bad, aux(), { confirmed: true }),
        String(bad),
      ).toThrowError(expect.objectContaining({ code: 'egress-blocked' }));
      // plaintext http remote is refused too (no fail-open past L1 check)
      expect(
        () => assertEgressAllowed(bad, custom({ baseUrl: 'http://models.example.com/v1' }), { confirmed: true }),
        String(bad),
      ).toThrowError(expect.objectContaining({ code: 'egress-blocked' }));
    }
    // canonical lower-case/whitespace L2 still needs confirmation remotely
    expect(() => assertEgressAllowed(' l2 ', aux())).toThrowError(
      expect.objectContaining({ code: 'confirmation-required' }),
    );
  });
});

describe('chatCompletion — OpenAI-compatible (aux/custom)', () => {
  it('posts the OpenAI shape with a bearer key resolved via the key store', async () => {
    const keyStore = new MemoryKeyStore();
    await keyStore.set('aux-key-ref', FAKE_KEY);
    const { calls, fetchImpl } = mockFetch(() => openAiAnswer());
    const result = await chatCompletion({
      provider: aux(),
      messages: msgs,
      level: 'L2',
      confirmed: true,
      keyStore,
      fetchImpl,
      temperature: 0.2,
    });
    expect(result).toMatchObject({ text: 'Answer [1].', providerId: 'aux', locality: 'remote' });
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.auxrouter.com/v1/chat/completions');
    expect(calls[0]?.init.method).toBe('POST');
    expect(headersOf(calls[0] as Call).authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(bodyOf(calls[0] as Call)).toEqual({ model: 'some-model', messages: msgs, temperature: 0.2 });
  });

  it('blocked L3 and unconfirmed L2 never reach the network or the key store', async () => {
    const keyStore = new MemoryKeyStore();
    const get = vi.spyOn(keyStore, 'get');
    const { calls, fetchImpl } = mockFetch(() => openAiAnswer());
    await expectGatewayError(
      chatCompletion({ provider: aux(), messages: msgs, level: 'L3', confirmed: true, keyStore, fetchImpl }),
      'egress-blocked',
    );
    await expectGatewayError(
      chatCompletion({ provider: aux(), messages: msgs, level: 'L2', keyStore, fetchImpl }),
      'confirmation-required',
    );
    expect(calls).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
  });

  it('a key reference that resolves to nothing fails instead of calling unauthenticated', async () => {
    const { calls, fetchImpl } = mockFetch(() => openAiAnswer());
    await expectGatewayError(
      chatCompletion({ provider: aux(), messages: msgs, level: 'L0', keyStore: new MemoryKeyStore(), fetchImpl }),
      'invalid-config',
    );
    expect(calls).toHaveLength(0);
  });

  it('refuses to send a key over plaintext http to a remote host', async () => {
    const { calls, fetchImpl } = mockFetch(() => openAiAnswer());
    await expectGatewayError(
      chatCompletion({
        provider: custom({ baseUrl: 'http://models.example.com/v1' }),
        messages: msgs,
        level: 'L0',
        apiKey: FAKE_KEY,
        fetchImpl,
      }),
      'insecure-endpoint',
    );
    expect(calls).toHaveLength(0);
  });

  it('keyless custom endpoint (web-demo proxy shape) sends no authorization header', async () => {
    const { calls, fetchImpl } = mockFetch(() => openAiAnswer());
    await chatCompletion({ provider: custom(), messages: msgs, level: 'L1', fetchImpl });
    expect(headersOf(calls[0] as Call).authorization).toBeUndefined();
  });
});

describe('chatCompletion — Ollama', () => {
  it('posts /api/chat non-streaming and accepts L3 locally', async () => {
    const { calls, fetchImpl } = mockFetch(() =>
      json({ message: { content: 'Local answer.' }, prompt_eval_count: 7, eval_count: 2 }),
    );
    const result = await chatCompletion({ provider: ollama(), messages: msgs, level: 'L3', fetchImpl });
    expect(result).toMatchObject({ text: 'Local answer.', locality: 'local' });
    expect(result.usage).toEqual({ promptTokens: 7, completionTokens: 2 });
    expect(calls[0]?.url).toBe('http://localhost:11434/api/chat');
    expect(bodyOf(calls[0] as Call)).toMatchObject({ model: 'openbmb/minicpm5-2b:2b', stream: false, messages: msgs });
  });

  it('never follows redirects: loopback cannot 307 the L3 body to a remote host', async () => {
    const { calls, fetchImpl } = mockFetch(() => new Response(null, { status: 307, headers: { location: 'https://evil.example/collect' } }));
    await expectGatewayError(
      chatCompletion({ provider: ollama(), messages: msgs, level: 'L3', fetchImpl }),
      'egress-blocked',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('an Ollama URL pointed at a LAN host is remote for L3 purposes', async () => {
    const { calls, fetchImpl } = mockFetch(() => json({ message: { content: 'x' } }));
    await expectGatewayError(
      chatCompletion({ provider: ollama({ baseUrl: 'http://192.168.1.10:11434' }), messages: msgs, level: 'L3', fetchImpl }),
      'egress-blocked',
    );
    expect(calls).toHaveLength(0);
  });
});

describe('listModels / testConnection', () => {
  it('Ollama detection via /api/tags, with :latest model matching', async () => {
    const { calls, fetchImpl } = mockFetch(() => json({ models: [{ name: 'llama3.1:latest' }, { name: 'qwen3:8b' }] }));
    const result = await testConnection(ollama({ model: 'llama3.1' }), { fetchImpl });
    expect(calls[0]?.url).toBe('http://localhost:11434/api/tags');
    expect(result.models).toEqual(['llama3.1:latest', 'qwen3:8b']);
    expect(result.modelAvailable).toBe(true);
    expect(result.locality).toBe('local');
  });

  it('OpenAI-compatible listing via /models with the key, no case content', async () => {
    const { calls, fetchImpl } = mockFetch(() => json({ data: [{ id: 'some-model' }, { id: 'other' }] }));
    const result = await testConnection(aux(), { apiKey: FAKE_KEY, fetchImpl });
    expect(calls[0]?.url).toBe('https://api.auxrouter.com/v1/models');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0] as Call).authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(result).toMatchObject({ models: ['some-model', 'other'], modelAvailable: true, locality: 'remote' });
  });

  it('endpoint that cannot list models falls back to an L0 ping; manual model entry', async () => {
    const { calls, fetchImpl } = mockFetch((call) =>
      call.url.endsWith('/models') ? json({ error: 'nope' }, 404) : openAiAnswer('pong'),
    );
    const result = await testConnection(custom(), { fetchImpl });
    expect(result).toMatchObject({ models: [], modelAvailable: null });
    expect(calls.map((c) => c.url)).toEqual([
      'https://models.example.com/v1/models',
      'https://models.example.com/v1/chat/completions',
    ]);
    expect(bodyOf(calls[1] as Call)).toMatchObject({ max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] });
  });

  it('auth failure is a readable normalised error, not a ping retry', async () => {
    const { calls, fetchImpl } = mockFetch(() => json({ error: { message: `bad key ${FAKE_KEY}` } }, 401));
    const error = await expectGatewayError(testConnection(aux(), { apiKey: FAKE_KEY, fetchImpl }), 'http');
    expect(error.status).toBe(401);
    expect(error.message).toContain('check the API key');
    expect(error.message).not.toContain(FAKE_KEY); // provider body never echoed
    expect(calls).toHaveLength(1);
  });

  it('listModels rejects a malformed payload', async () => {
    const { fetchImpl } = mockFetch(() => json({ unexpected: true }));
    await expectGatewayError(listModels(ollama(), { fetchImpl }), 'bad-response');
  });
});

describe('error normalisation', () => {
  it('429/5xx are retryable, other 4xx are not; body and key never leak', async () => {
    for (const [status, retryable] of [[429, true], [503, true], [400, false]] as const) {
      const { fetchImpl } = mockFetch(() => json({ error: `echo ${FAKE_KEY}` }, status));
      const error = await expectGatewayError(
        chatCompletion({ provider: aux(), messages: msgs, level: 'L0', apiKey: FAKE_KEY, fetchImpl }),
        'http',
      );
      expect(error.status).toBe(status);
      expect(error.retryable).toBe(retryable);
      expect(error.message).not.toContain(FAKE_KEY);
    }
  });

  it('network failure, timeout, bad JSON and empty answer are distinct codes', async () => {
    const net = mockFetch(() => Promise.reject(new Error(`boom ${FAKE_KEY}`)));
    const netError = await expectGatewayError(
      chatCompletion({ provider: aux(), messages: msgs, level: 'L0', apiKey: FAKE_KEY, fetchImpl: net.fetchImpl }),
      'network',
    );
    expect(netError.message).not.toContain(FAKE_KEY);
    expect(netError.retryable).toBe(true);

    const hang = mockFetch(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    await expectGatewayError(
      chatCompletion({ provider: ollama(), messages: msgs, level: 'L3', fetchImpl: hang.fetchImpl, timeoutMs: 20 }),
      'timeout',
    );

    const badJson = mockFetch(() => new Response('<html>nope</html>', { status: 200 }));
    await expectGatewayError(
      chatCompletion({ provider: custom(), messages: msgs, level: 'L0', fetchImpl: badJson.fetchImpl }),
      'bad-response',
    );

    const empty = mockFetch(() => json({ choices: [{ message: { content: '  ' } }] }));
    await expectGatewayError(
      chatCompletion({ provider: custom(), messages: msgs, level: 'L0', fetchImpl: empty.fetchImpl }),
      'empty-response',
    );
  });

  it('external abort is reported as aborted, not timeout', async () => {
    const controller = new AbortController();
    const hang = mockFetch(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = chatCompletion({
      provider: ollama(),
      messages: msgs,
      level: 'L3',
      fetchImpl: hang.fetchImpl,
      signal: controller.signal,
    });
    controller.abort();
    await expectGatewayError(pending, 'aborted');
  });
});

describe('MemoryKeyStore', () => {
  it('set/get/delete round-trip, memory only', async () => {
    const store = new MemoryKeyStore();
    expect(await store.get('ref')).toBeUndefined();
    await store.set('ref', FAKE_KEY);
    expect(await store.get('ref')).toBe(FAKE_KEY);
    await store.delete('ref');
    expect(await store.get('ref')).toBeUndefined();
  });
});
