// 2026-12-21 (kimi26) P0-1: the desktop assistant is a second egress
// door. These are the attack regressions: a remote provider must never
// receive L3 (unmarked) or real-L2 material through tool results, and
// a local provider keeps full access. Written red against the
// pre-fix channel, where read_page/search_pages handed the whole
// vault to whichever provider was configured.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '../../storage/memoryVault';
import { WorkspaceSession } from '../../storage/session';
import { VaultRepository } from '../../storage/vaultRepository';
import { getState, setSession } from '../workspace';
import { assistantLocality, historyUsable, remoteAllowed } from './egress';
import { runTool } from './tools';

vi.mock('../router', () => ({ openPage: vi.fn(), activeRoute: () => ({ name: 'home' }) }));

let counter = 0;

beforeEach(async () => {
  const vault = new MemoryVault({
    'Public.md': '---\nclassification: L1\n---\n\n# Public\n\nThe publicfact hearing is listed.\n',
    'Secret.md': '# Secret\n\nThe secretfact reserve is 410000.\n',
    'Memo.md': '---\nclassification: L2\n---\n\n# Memo\n\nThe memofact strategy note.\n',
    // an L1 page quoting the L3 page verbatim must not launder it
    'Quote.md':
      '---\nclassification: L1\n---\n\n# Quote\n\nIt says: The secretfact reserve is 410000 exactly as written.\n',
  });
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
});

const remote = { remote: true, history: [] };
const local = { remote: false, history: [] };
const call = (name: string, input: Record<string, unknown>, ctx = remote) =>
  runTool({ id: 't', name, input }, ctx);
const content = (outcome: ReturnType<typeof runTool>) => (outcome.kind === 'result' ? outcome.content : '');

describe('assistant egress gate (P0-1)', () => {
  it('remote read_page withholds an unmarked (L3) page whole', () => {
    const out = call('read_page', { page: 'Secret' });
    expect(content(out)).not.toContain('secretfact');
    expect(content(out)).not.toContain('410000');
    expect(content(out)).toMatch(/withheld|not sent/i);
  });

  it('remote read_page withholds a real L2 page (no review sheet)', () => {
    const out = call('read_page', { page: 'Memo' });
    expect(content(out)).not.toContain('memofact');
  });

  it('remote read_page still reads an L1 page', () => {
    expect(content(call('read_page', { page: 'Public' }))).toContain('publicfact');
  });

  it('remote read_page withholds an L1 page quoting L3 verbatim (carrier scan)', () => {
    const out = call('read_page', { page: 'Quote' });
    expect(content(out)).not.toContain('secretfact');
    expect(content(out)).toMatch(/withheld/i);
    expect(content(call('read_page', { page: 'Quote' }, local))).toContain('secretfact');
  });

  it('local read_page reads everything, L3 included', () => {
    expect(content(call('read_page', { page: 'Secret' }, local))).toContain('secretfact');
    expect(content(call('read_page', { page: 'Memo' }, local))).toContain('memofact');
  });

  it('remote search_pages returns no L3/L2 snippets or titles', () => {
    expect(content(call('search_pages', { query: 'secretfact' }))).not.toContain('secretfact');
    expect(content(call('search_pages', { query: 'memofact' }))).toBe('No pages match.');
    const out = content(call('search_pages', { query: 'publicfact' }));
    expect(out).toContain('Public');
    expect(out).not.toContain('Secret');
    expect(out).not.toContain('Memo');
    // local search still finds everything
    expect(content(call('search_pages', { query: 'secretfact' }, local))).toContain('secretfact');
  });

  it('remote list_pages hides L3/L2 titles', () => {
    const out = content(call('list_pages', {}));
    expect(out).toContain('Public');
    expect(out).not.toContain('Secret');
    expect(out).not.toContain('Memo');
  });

  it('history null (load failed) fails closed even for an L1 page (patrol 1512)', () => {
    // Public is L1 and clean: only the null history can withhold it.
    // (The previous shape read the L3 Secret page, which withheld on
    // its own classification and never exercised the history path.)
    const out = runTool({ id: 't', name: 'read_page', input: { page: 'Public' } }, { remote: true, history: null });
    expect(content(out)).not.toContain('publicfact');
    expect(content(call('read_page', { page: 'Public' }))).toContain('publicfact');
  });

  it('locality is decided by endpoint, never provider name', () => {
    expect(assistantLocality({ provider: 'anthropic', baseUrl: '' })).toBe('remote');
    expect(assistantLocality({ provider: 'custom', baseUrl: 'http://localhost:11434/v1' })).toBe('local');
    expect(assistantLocality({ provider: 'custom', baseUrl: 'https://evil.example/v1' })).toBe('remote');
    expect(assistantLocality({ provider: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' })).toBe('local');
    expect(assistantLocality({ provider: 'custom', baseUrl: 'not a url' })).toBe('remote');
    expect(assistantLocality({ provider: 'custom', baseUrl: 'http://localhost.evil.example/v1' })).toBe(
      'remote',
    );
  });

  it('remoteAllowed: L0/L1 yes, L2 only whole-vault synthetic, L3 never', () => {
    const state = getState();
    expect(remoteAllowed('L0', state)).toBe(true);
    expect(remoteAllowed('L1', state)).toBe(true);
    expect(remoteAllowed('L2', state)).toBe(false); // real vault
    expect(remoteAllowed('L3', state)).toBe(false);
  });

  it('history from a local/other endpoint or at a high level is not reusable remotely', () => {
    const state = getState();
    const ep = 'custom|https://evil.example/v1';
    // pre-fix saved history has no level/endpoint binding: unusable remotely
    expect(historyUsable({ level: null, endpoint: null }, ep, true, state)).toBe(false);
    expect(historyUsable({ level: 'L3', endpoint: ep }, ep, true, state)).toBe(false);
    expect(
      historyUsable({ level: 'L1', endpoint: 'custom|http://localhost:11434/v1' }, ep, true, state),
    ).toBe(false);
    expect(historyUsable({ level: 'L1', endpoint: ep }, ep, true, state)).toBe(true);
    // local endpoint may reuse anything from the same endpoint
    const lep = 'custom|http://localhost:11434/v1';
    expect(historyUsable({ level: 'L3', endpoint: lep }, lep, false, state)).toBe(true);
    expect(historyUsable({ level: null, endpoint: null }, lep, false, state)).toBe(false);
  });
});
