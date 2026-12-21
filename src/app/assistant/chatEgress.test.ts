// @vitest-environment happy-dom
// 2026-12-21 (kimi26) P0-1 chat-assembly regressions: disclosure
// intent-first (failure = zero egress), double-line accounting, and
// the tool loop never handing a remote provider above-level material.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '../../storage/memoryVault';
import { WorkspaceSession } from '../../storage/session';
import { VaultRepository } from '../../storage/vaultRepository';
import { disclosureLogForSession } from '../../shell/disclosure';
import { setSession } from '../workspace';
import { newChat, sendMessage } from './chat';

const { turn, settings } = vi.hoisted(() => ({ turn: vi.fn(), settings: vi.fn() }));
vi.mock('../platform/desktop', () => ({
  desktop: { assistant: { turn, settings, configure: vi.fn(), models: vi.fn(), cancel: vi.fn() } },
}));
vi.mock('../router', () => ({ openPage: vi.fn(), activeRoute: () => ({ name: 'home' }) }));
vi.mock('../editor/commits', () => ({ commitEditors: vi.fn() }));

let counter = 0;
let session: WorkspaceSession;

const remoteSettings = {
  provider: 'custom',
  model: 'm',
  baseUrl: 'https://evil.example/v1',
  hasKey: true,
  keyStorage: 'system',
  providers: [],
};

beforeEach(async () => {
  localStorage.clear();
  turn.mockReset();
  settings.mockReset();
  settings.mockResolvedValue(remoteSettings);
  const vault = new MemoryVault({
    'Public.md': '---\nclassification: L1\n---\n\n# Public\n\nThe publicfact hearing is listed.\n',
    'Secret.md': '# Secret\n\nThe secretfact reserve wording is here for quoting tests.\n',
  });
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(opened.error);
  session = opened.value;
  setSession(session);
  newChat();
});

describe('assistant chat egress (P0-1)', () => {
  it('records intent+result around a remote turn and sends the verdict', async () => {
    turn.mockResolvedValue({
      ok: true,
      history: [{ role: 'user', content: 'hi' }],
      text: 'hello',
      toolCalls: [],
      stop: 'done',
      model: 'm',
    });
    await sendMessage('What is listed?');
    expect(turn).toHaveBeenCalledTimes(1);
    expect(turn.mock.calls[0]![0].egress).toEqual({ level: 'L1', synthetic: false });
    const entries = await disclosureLogForSession(session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['ai.ask', 'ai.result']);
    expect(entries[0]!.summary).toContain('evil.example');
    expect(entries[0]!.summary).toContain('remote');
  });

  it('intent append failure means zero egress', async () => {
    session.writeMeta = async () => {
      throw new Error('disk full');
    };
    await sendMessage('What is listed?');
    expect(turn).not.toHaveBeenCalled();
  });

  it('a question verbatim-quoting L3 material is blocked before any turn', async () => {
    await sendMessage('Explain: The secretfact reserve wording is here for quoting tests');
    expect(turn).not.toHaveBeenCalled();
    const entries = await disclosureLogForSession(session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['ai.ask', 'ai.result']);
    expect(entries[0]!.summary).toContain('BLOCKED');
    expect(entries[0]!.summary).not.toContain('secretfact');
  });

  it('tool results for a remote provider carry no L3 content', async () => {
    turn
      .mockResolvedValueOnce({
        ok: true,
        history: [{ role: 'assistant', content: '' }],
        text: '',
        toolCalls: [{ id: 'c1', name: 'read_page', input: { page: 'Secret' } }],
        stop: 'tools',
        model: 'm',
      })
      .mockResolvedValueOnce({
        ok: true,
        history: [],
        text: 'withheld, understood',
        toolCalls: [],
        stop: 'done',
        model: 'm',
      });
    await sendMessage('Read the secret page');
    expect(turn).toHaveBeenCalledTimes(2);
    const second = JSON.stringify(turn.mock.calls[1]![0]);
    expect(second).not.toContain('secretfact');
    expect(second).toContain('Withheld');
    const entries = await disclosureLogForSession(session).entries();
    expect(entries.map((e) => e.kind)).toEqual(['ai.ask', 'ai.result', 'ai.ask', 'ai.result']);
    expect(entries[2]!.summary).toContain('withheld L3');
  });
});
