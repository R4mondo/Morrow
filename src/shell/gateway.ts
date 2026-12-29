// Whoop Whoop AI Gateway (M1 swarm ④): the one door every model call
// goes through. Provider adapters (AUX Router / Ollama / any custom
// OpenAI-compatible endpoint) live behind it; feature code never calls
// a model endpoint directly, so the classification guard cannot be
// bypassed by a new screen forgetting to check.
//
// M0 decisions baked in here:
//   Demo    — AUX Router (https://api.auxrouter.com/v1, OpenAI-compatible)
//             is the default endpoint. Demo material is synthetic and is
//             classified L2 and disclosed as such on screen; it is NOT
//             given an L3 exception. Callers pass level 'L2' + confirmed.
//   Formal  — Ollama on the user's machine is the default.
//   L3      — never leaves the machine: loopback destinations only,
//             confirmation cannot override this.
//   L2      — remote destinations need an explicit per-send confirmation
//             (the review-before-sending sheet); loopback needs none.
//   Keys    — never in code, commits, logs, or persisted config. A
//             ProviderConfig carries only an apiKeyRef; the key itself is
//             resolved at call time from a KeyStore (OS keychain on
//             desktop, memory by default) or passed transiently. The web
//             demo holds no key at all: its server-side proxy injects one,
//             so apiKeyRef stays unset there.
//
// This module is transport + policy only. Retrieval, prompt assembly and
// disclosure-log writes stay with the caller (see ai.ts), which must log
// intent before and result after every call, including blocked ones —
// assertEgressAllowed is exported so the caller can check (and log) the
// guard outcome before attempting the call.
import type { DataLevel } from './ai';

export type { DataLevel };

export type ProviderKind = 'aux' | 'ollama' | 'custom';
export type Locality = 'local' | 'remote';

/**
 * Persistable provider configuration. Safe to store in settings/vault:
 * it contains no secret, only `apiKeyRef`, an opaque handle into a
 * KeyStore. baseUrl includes the API prefix for OpenAI-compatible
 * providers (…/v1) and is the bare origin for Ollama.
 */
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  model: string;
  apiKeyRef?: string;
  timeoutMs?: number;
}

export const AUX_BASE_URL = 'https://api.auxrouter.com/v1';
export const OLLAMA_BASE_URL = 'http://localhost:11434';
/** Local default model (2026-12-20, kimi26): MiniCPM5 2B via Ollama.
 *  qwen2.5:3b stays the named backup — switch with
 *  VITE_WHOOP_OLLAMA_MODEL=qwen2.5:3b, no code change. */
export const DEFAULT_LOCAL_MODEL = 'openbmb/minicpm5-2b:2b';
export const BACKUP_LOCAL_MODEL = 'qwen2.5:3b';
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Demo default (M0): AUX Router. Synthetic data only, disclosed as L2. */
export function demoProvider(model: string, apiKeyRef?: string): ProviderConfig {
  return { id: 'aux', kind: 'aux', label: 'AUX Router', baseUrl: AUX_BASE_URL, model, apiKeyRef };
}

/** Formal default (M0): Ollama on this machine. */
export function localProvider(model = DEFAULT_LOCAL_MODEL): ProviderConfig {
  return { id: 'ollama', kind: 'ollama', label: 'Ollama', baseUrl: OLLAMA_BASE_URL, model };
}

/**
 * Where an API key lives. Implementations: MemoryKeyStore (default,
 * session-only), OS keychain via Tauri on desktop. A KeyStore must never
 * write keys into the vault, exports, or the disclosure log.
 */
export interface KeyStore {
  get(ref: string): Promise<string | undefined>;
  set(ref: string, key: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

/** Session-only key store: keys die with the process, nothing persists. */
export class MemoryKeyStore implements KeyStore {
  private keys = new Map<string, string>();
  async get(ref: string): Promise<string | undefined> {
    return this.keys.get(ref);
  }
  async set(ref: string, key: string): Promise<void> {
    this.keys.set(ref, key);
  }
  async delete(ref: string): Promise<void> {
    this.keys.delete(ref);
  }
}

export type GatewayErrorCode =
  | 'egress-blocked' // L3 (or plaintext-remote) policy refusal, before any network
  | 'confirmation-required' // L2 remote without confirmed flag, before any network
  | 'invalid-config'
  | 'insecure-endpoint' // would send a key over plaintext http to a remote host
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'http'
  | 'bad-response'
  | 'empty-response';

/**
 * Normalised failure. Messages never contain the API key, the request
 * body, or the provider's response body (which can echo request data);
 * HTTP failures carry the status only.
 */
export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  constructor(code: GatewayErrorCode, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/**
 * True only for destinations that cannot leave this machine: localhost
 * (incl. *.localhost), 127.0.0.0/8, ::1. Deliberately excludes 0.0.0.0,
 * LAN addresses, and lookalikes such as localhost.evil.com.
 */
export function isLoopbackUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || LOOPBACK_V4.test(host);
}

export function providerLocality(provider: ProviderConfig): Locality {
  return isLoopbackUrl(provider.baseUrl) ? 'local' : 'remote';
}

/** One disclosure-safe line about a provider: label, model, host, locality. No key, no path secrets. */
export function describeProvider(provider: ProviderConfig): string {
  let host = provider.baseUrl;
  try {
    host = new URL(provider.baseUrl).host;
  } catch {
    /* keep raw value for the error path */
  }
  return `${provider.label} · ${provider.model} · ${host} · ${providerLocality(provider)}`;
}

const LEVEL_RANK: Record<DataLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

/**
 * Normalise a classification value arriving from frontmatter, retrieval
 * metadata or any other untyped source. Only an exact L0–L3 (any case,
 * surrounding whitespace ignored) is recognised; anything else —
 * undefined, null, 'l3 ' variants that are not exact after trimming,
 * aliases, numbers — is treated as L3, the most restrictive level.
 * The guard must fail closed: an unrecognised level is never L0.
 */
export function normalizeLevel(level: unknown): DataLevel {
  if (typeof level === 'string') {
    const clean = level.trim().toUpperCase();
    if (clean === 'L0' || clean === 'L1' || clean === 'L2' || clean === 'L3') return clean;
  }
  return 'L3';
}

/**
 * Highest classification in a set (sources + question). Every entry is
 * normalised fail-closed, and an empty set is L3: a caller that cannot
 * name the classification of what it is sending does not get to send it
 * remotely. Callers with genuinely public material pass 'L0' explicitly.
 */
export function highestLevel(levels: Iterable<unknown>): DataLevel {
  let top: DataLevel | null = null;
  for (const raw of levels) {
    const level = normalizeLevel(raw);
    if (top === null || LEVEL_RANK[level] > LEVEL_RANK[top]) top = level;
  }
  return top ?? 'L3';
}

function parseBaseUrl(provider: ProviderConfig): URL {
  let url: URL;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    throw new GatewayError('invalid-config', `${provider.label}: base URL is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new GatewayError('invalid-config', `${provider.label}: base URL must be http(s).`);
  }
  if (url.username || url.password) {
    throw new GatewayError('invalid-config', `${provider.label}: credentials must not be embedded in the base URL.`);
  }
  return url;
}

/**
 * The classification guard. Throws before any network activity when the
 * send is not allowed:
 *   L3 — loopback only, unconditionally (confirmation cannot override).
 *   L2 — remote needs opts.confirmed (per-send review sheet approved).
 *   L1+ remote over plaintext http — refused; https or loopback only.
 *   L0/L1 — allowed (caller still records the call in the disclosure log;
 *           L1 case-policy checks are the caller's, per brief 57 §4.3).
 */
export function assertEgressAllowed(
  rawLevel: unknown,
  provider: ProviderConfig,
  opts: { confirmed?: boolean } = {},
): void {
  // fail closed on any non-canonical level before any comparison
  const level = normalizeLevel(rawLevel);
  const url = parseBaseUrl(provider);
  const local = isLoopbackUrl(provider.baseUrl);
  if (level === 'L3' && !local) {
    throw new GatewayError(
      'egress-blocked',
      `L3 material is local-only and was not sent to ${provider.label} (${url.host}). Use a local model.`,
    );
  }
  if (!local && url.protocol === 'http:' && LEVEL_RANK[level] >= LEVEL_RANK.L1) {
    throw new GatewayError(
      'egress-blocked',
      `${level} material was not sent over plaintext http to ${url.host}. Use https or a local model.`,
    );
  }
  if (level === 'L2' && !local && !opts.confirmed) {
    throw new GatewayError(
      'confirmation-required',
      `L2 material needs explicit confirmation before sending to ${provider.label} (${url.host}).`,
    );
  }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  text: string;
  providerId: string;
  model: string;
  locality: Locality;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface GatewayCallOpts {
  fetchImpl?: FetchImpl;
  /** transient key, runtime only; takes precedence over keyStore lookup */
  apiKey?: string;
  keyStore?: KeyStore;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ChatRequest extends GatewayCallOpts {
  provider: ProviderConfig;
  messages: ChatMessage[];
  /** highest classification of everything in messages, question included */
  level: DataLevel;
  /** per-send approval from the L2 review sheet; ignored for other levels */
  confirmed?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Ollama only: false disables the model's thinking phase (2026-12-22
   *  kimi26 — local MiniCPM thinking pushed most asks past the old 10s
   *  timeout at no measured quality gain). Never sent to OpenAI-shaped
   *  providers, and it changes nothing about egress: the guard above
   *  runs on level + locality exactly as before. */
  think?: boolean;
}

async function resolveApiKey(provider: ProviderConfig, opts: GatewayCallOpts): Promise<string | undefined> {
  if (opts.apiKey) return opts.apiKey;
  if (!provider.apiKeyRef) return undefined;
  const key = opts.keyStore ? await opts.keyStore.get(provider.apiKeyRef) : undefined;
  if (!key) {
    // A configured reference that resolves to nothing must fail loudly,
    // not silently downgrade to an unauthenticated call.
    throw new GatewayError('invalid-config', `${provider.label}: API key is not available. Re-enter it in Settings.`);
  }
  return key;
}

function assertKeyTransportSafe(provider: ProviderConfig, apiKey: string | undefined): void {
  if (!apiKey) return;
  const url = parseBaseUrl(provider);
  if (url.protocol === 'http:' && !isLoopbackUrl(provider.baseUrl)) {
    throw new GatewayError(
      'insecure-endpoint',
      `${provider.label}: refusing to send an API key over plaintext http to ${url.host}. Use https.`,
    );
  }
}

const trimBase = (baseUrl: string) => baseUrl.replace(/\/+$/, '');

async function requestJson(
  provider: ProviderConfig,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
  apiKey: string | undefined,
  opts: GatewayCallOpts,
): Promise<unknown> {
  const fetchImpl = opts.fetchImpl ?? ((url, i) => fetch(url, i));
  const timeoutMs = opts.timeoutMs ?? provider.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  // an already-aborted external signal never re-fires 'abort'
  if (opts.signal?.aborted) controller.abort();
  else opts.signal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    if (controller.signal.aborted && !timedOut) {
      throw new GatewayError('aborted', `${provider.label}: request cancelled.`);
    }
    const res = await fetchImpl(`${trimBase(provider.baseUrl)}${path}`, {
      method: init.method,
      headers: {
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      // never follow redirects: a loopback endpoint answering 307/308
      // would otherwise re-POST the request body (L3 included) to a
      // remote host, bypassing the egress guard above
      redirect: 'error',
    });
    if (res.status >= 300 && res.status < 400) {
      throw new GatewayError(
        'egress-blocked',
        `${provider.label}: endpoint answered with a redirect (HTTP ${res.status}); redirects are not followed, nothing was resent.`,
        { status: res.status },
      );
    }
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? 'authentication failed — check the API key'
          : res.status === 404
            ? 'endpoint or model not found'
            : res.status === 429
              ? 'rate limited — try again shortly'
              : res.status >= 500
                ? 'provider error'
                : 'request rejected';
      throw new GatewayError('http', `${provider.label}: HTTP ${res.status} (${hint}).`, {
        status: res.status,
        retryable: res.status === 429 || res.status >= 500,
      });
    }
    try {
      return await res.json();
    } catch {
      throw new GatewayError('bad-response', `${provider.label}: response was not valid JSON.`);
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if (timedOut) {
      throw new GatewayError('timeout', `${provider.label}: no response within ${timeoutMs}ms.`, { retryable: true });
    }
    if (controller.signal.aborted) {
      throw new GatewayError('aborted', `${provider.label}: request cancelled.`);
    }
    // Deliberately no underlying message: fetch errors can embed the URL
    // (and, with some stacks, headers). Host-level detail is enough.
    const host = (() => {
      try {
        return new URL(provider.baseUrl).host;
      } catch {
        return provider.baseUrl;
      }
    })();
    throw new GatewayError('network', `${provider.label}: could not reach ${host}.`, { retryable: true });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

function openAiContent(body: unknown): string | undefined {
  const choices = (body as { choices?: { message?: { content?: unknown } }[] })?.choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
      .join('');
    return text || undefined;
  }
  return undefined;
}

/**
 * One chat completion through the guard. The guard runs first: a blocked
 * or unconfirmed send performs no key lookup and no network activity.
 * There is no fallback to another provider — failure is reported, never
 * silently rerouted (in particular L3 never degrades to cloud).
 */
export async function chatCompletion(req: ChatRequest): Promise<ChatResult> {
  const { provider } = req;
  // wave7 content binding: the level is not purely self-reported.
  // Source/quote blocks carry their classification in the prompt
  // itself (level="Lx", written by ai.ts from the vault verdict, with
  // evidence bodies escaped so a passage cannot forge a block), and
  // the gateway floors the call at the highest embedded level — a
  // caller passing L0 beside an L3 source block is refused, not
  // believed. A malformed embedded level floors at L3.
  const embedded: unknown[] = [];
  for (const message of req.messages) {
    for (const match of message.content.matchAll(/<(?:source|quote)\b[^>]*\blevel="([^"]*)"/gi)) {
      embedded.push(match[1]);
    }
  }
  const level = highestLevel([req.level, ...embedded]);
  assertEgressAllowed(level, provider, { confirmed: req.confirmed });
  if (!provider.model.trim()) {
    throw new GatewayError('invalid-config', `${provider.label}: no model selected.`);
  }
  if (!req.messages.length) {
    throw new GatewayError('invalid-config', 'No messages to send.');
  }
  const apiKey = await resolveApiKey(provider, req);
  assertKeyTransportSafe(provider, apiKey);
  const locality = providerLocality(provider);

  if (provider.kind === 'ollama') {
    const body = (await requestJson(
      provider,
      '/api/chat',
      {
        method: 'POST',
        body: {
          model: provider.model,
          stream: false,
          ...(req.think !== undefined ? { think: req.think } : {}),
          messages: req.messages,
          options: {
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.maxTokens !== undefined ? { num_predict: req.maxTokens } : {}),
          },
        },
      },
      apiKey,
      req,
    )) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
    const text = body.message?.content?.trim();
    if (!text) throw new GatewayError('empty-response', `${provider.label}: returned an empty answer.`);
    return {
      text,
      providerId: provider.id,
      model: provider.model,
      locality,
      usage: { promptTokens: body.prompt_eval_count, completionTokens: body.eval_count },
    };
  }

  const body = (await requestJson(
    provider,
    '/chat/completions',
    {
      method: 'POST',
      body: {
        model: provider.model,
        messages: req.messages,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
      },
    },
    apiKey,
    req,
  )) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
  const text = openAiContent(body)?.trim();
  if (!text) throw new GatewayError('empty-response', `${provider.label}: returned an empty answer.`);
  return {
    text,
    providerId: provider.id,
    model: provider.model,
    locality,
    usage: { promptTokens: body.usage?.prompt_tokens, completionTokens: body.usage?.completion_tokens },
  };
}

/**
 * Models the endpoint offers: OpenAI-compatible GET /models, Ollama
 * GET /api/tags (which doubles as the local-service detection probe).
 * Carries no case content, so it is an L0 call; a configured key is
 * still only sent over https or loopback.
 */
export async function listModels(provider: ProviderConfig, opts: GatewayCallOpts = {}): Promise<string[]> {
  assertEgressAllowed('L0', provider);
  const apiKey = await resolveApiKey(provider, opts);
  assertKeyTransportSafe(provider, apiKey);
  if (provider.kind === 'ollama') {
    const body = (await requestJson(provider, '/api/tags', { method: 'GET' }, apiKey, opts)) as {
      models?: { name?: string }[];
    };
    if (!Array.isArray(body.models)) {
      throw new GatewayError('bad-response', `${provider.label}: /api/tags did not return a model list.`);
    }
    return body.models.map((m) => m.name).filter((n): n is string => typeof n === 'string' && n.length > 0);
  }
  const body = (await requestJson(provider, '/models', { method: 'GET' }, apiKey, opts)) as {
    data?: { id?: string }[];
  };
  if (!Array.isArray(body.data)) {
    throw new GatewayError('bad-response', `${provider.label}: /models did not return a model list.`);
  }
  return body.data.map((m) => m.id).filter((n): n is string => typeof n === 'string' && n.length > 0);
}

export interface ConnectionTestResult {
  providerId: string;
  locality: Locality;
  /** models the endpoint listed; empty when it cannot list (manual entry) */
  models: string[];
  /** whether provider.model is among them; null when listing unavailable */
  modelAvailable: boolean | null;
  latencyMs: number;
}

const modelMatches = (listed: string, wanted: string) =>
  listed === wanted || listed === `${wanted}:latest` || `${listed}:latest` === wanted;

/**
 * Settings "Test connection": no case content is sent. Prefers the model
 * list; an OpenAI-compatible endpoint that cannot list models (404/405)
 * falls back to a minimal L0 ping completion, and the caller then lets
 * the user type a model ID manually. Throws a normalised GatewayError
 * with a readable message on failure.
 */
export async function testConnection(
  provider: ProviderConfig,
  opts: GatewayCallOpts = {},
): Promise<ConnectionTestResult> {
  const started = Date.now();
  try {
    const models = await listModels(provider, opts);
    return {
      providerId: provider.id,
      locality: providerLocality(provider),
      models,
      modelAvailable: provider.model ? models.some((m) => modelMatches(m, provider.model)) : null,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    const cannotList =
      provider.kind !== 'ollama' &&
      error instanceof GatewayError &&
      error.code === 'http' &&
      (error.status === 404 || error.status === 405);
    if (!cannotList) throw error;
    await chatCompletion({
      ...opts,
      provider,
      level: 'L0',
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 1,
    });
    return {
      providerId: provider.id,
      locality: providerLocality(provider),
      models: [],
      modelAvailable: null,
      latencyMs: Date.now() - started,
    };
  }
}
