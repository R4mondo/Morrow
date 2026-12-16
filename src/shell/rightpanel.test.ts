// @vitest-environment happy-dom
// M1 ① right rail: pure tab logic (add/close/rename/persist/diff) plus a
// rendered interaction sweep — new tabs from the "+" menu, an extra AI
// thread asking through onAsk, notes save, quote chip, disclosure list.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { Reminder } from './ai';
import type { DisclosureEntry } from './disclosure';
import {
  RP_MAIN_AI_TAB_ID,
  RightPanelTabs,
  activateTab,
  addTab,
  closeTab,
  composeAskQuestion,
  defaultTabsState,
  diffLines,
  dismissReminder,
  parseTabsState,
  renameTab,
  serializeTabsState,
  topReminders,
  withThreadMessage,
} from './rightpanel';
import type { RightPanelTabsProps, RpTabsState } from './rightpanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('tab logic', () => {
  it('defaults to Insight (main AI) + Notes, Insight active', () => {
    const s = defaultTabsState('seed note');
    expect(s.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-1']);
    expect(s.activeId).toBe(RP_MAIN_AI_TAB_ID);
    expect(s.tabs[1]!.noteText).toBe('seed note');
    expect(s.tabs[1]!.noteSavedText).toBe('seed note');
  });

  it('adds tabs of each kind, activates them, numbers duplicate titles', () => {
    let s = defaultTabsState();
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'ai-1', kind: 'ai', title: 'AI', thread: [] });
    expect(s.activeId).toBe('ai-1');
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'ai-2', title: 'AI 2' });
    s = addTab(s, 'notes');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'notes-2', title: 'Notes 2' });
    s = addTab(s, 'compare');
    expect(s.tabs.at(-1)).toMatchObject({ kind: 'compare', compareAText: '', compareBText: '' });
    s = addTab(s, 'disclosure');
    expect(s.tabs.at(-1)).toMatchObject({ kind: 'disclosure', title: 'Disclosure' });
  });

  it('recreating AI after closing Insight restores the main thread tab', () => {
    let s = closeTab(defaultTabsState(), RP_MAIN_AI_TAB_ID);
    expect(s.tabs.map((t) => t.id)).toEqual(['notes-1']);
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: RP_MAIN_AI_TAB_ID, title: 'Insight' });
    expect(s.activeId).toBe(RP_MAIN_AI_TAB_ID);
  });

  it('closing the active tab focuses a neighbour; closing the last resets', () => {
    let s = defaultTabsState();
    s = addTab(s, 'compare'); // active = compare-1, tabs: main, notes, compare
    s = activateTab(s, 'notes-1');
    s = closeTab(s, 'notes-1');
    expect(s.activeId).toBe('compare-1');
    s = closeTab(s, 'compare-1');
    expect(s.activeId).toBe(RP_MAIN_AI_TAB_ID);
    s = closeTab(s, RP_MAIN_AI_TAB_ID);
    expect(s.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-1']);
    expect(closeTab(s, 'no-such-tab')).toBe(s);
  });

  it('caps the tab count and ignores unknown activation', () => {
    let s = defaultTabsState();
    for (let i = 0; i < 20; i++) s = addTab(s, 'notes');
    expect(s.tabs.length).toBe(12);
    expect(activateTab(s, 'nope')).toBe(s);
  });

  it('renames with trim/clip and rejects empty titles', () => {
    const s = defaultTabsState();
    expect(renameTab(s, RP_MAIN_AI_TAB_ID, '  Jurisdiction  ').tabs[0]!.title).toBe('Jurisdiction');
    expect(renameTab(s, RP_MAIN_AI_TAB_ID, '   ')).toBe(s);
  });

  it('appends thread messages capped at 50', () => {
    let s = addTab(defaultTabsState(), 'ai');
    for (let i = 0; i < 60; i++) s = withThreadMessage(s, 'ai-1', { role: 'user', text: `q${i}` });
    const thread = s.tabs.find((t) => t.id === 'ai-1')!.thread!;
    expect(thread).toHaveLength(50);
    expect(thread[0]!.text).toBe('q10');
  });
});

describe('persistence', () => {
  it('persists structure and ids only — no note/compare/thread plaintext', () => {
    let s: RpTabsState = defaultTabsState('tribunal note secret');
    s = addTab(s, 'ai');
    s = withThreadMessage(s, 'ai-1', { role: 'user', text: 'who authorised it?' });
    s = addTab(s, 'compare', { compareAId: 'c2', compareBId: 'c3', compareAText: 'account 1111', compareBText: 'account 2222' });
    s = dismissReminder(s, '2 disputed chronology events');
    const raw = serializeTabsState(s);
    for (const secret of ['tribunal note secret', 'who authorised it?', 'account 1111', 'account 2222']) {
      expect(raw).not.toContain(secret);
    }
    const back = parseTabsState(raw)!;
    expect(back.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-1', 'ai-1', 'compare-1']);
    expect(back.tabs.find((t) => t.id === 'ai-1')!.thread).toEqual([]);
    expect(back.tabs.find((t) => t.id === 'notes-1')!.noteText).toBeUndefined();
    expect(back.tabs.find((t) => t.id === 'compare-1')).toMatchObject({ compareAId: 'c2', compareBId: 'c3' });
    expect(back.tabs.find((t) => t.id === 'compare-1')!.compareAText).toBeUndefined();
    expect(back.dismissedReminders).toEqual(['2 disputed chronology events']);
  });

  it('drops legacy persisted plaintext on parse', () => {
    const back = parseTabsState(JSON.stringify({
      tabs: [
        { id: 'ai-1', kind: 'ai', title: 'AI', thread: [{ role: 'ai', text: 'old answer' }] },
        { id: 'notes-1', kind: 'notes', title: 'Notes', noteText: 'old note', noteSavedText: 'old note' },
        { id: 'compare-1', kind: 'compare', title: 'Compare', compareAId: 'c2', compareAText: 'old text' },
      ],
      activeId: 'ai-1',
      dismissedReminders: [],
    }))!;
    expect(back.tabs.find((t) => t.id === 'ai-1')!.thread).toEqual([]);
    expect(back.tabs.find((t) => t.id === 'notes-1')!.noteText).toBeUndefined();
    expect(serializeTabsState(back)).not.toContain('old');
  });

  it('rejects garbage and sanitizes malformed tabs', () => {
    expect(parseTabsState(null)).toBeNull();
    expect(parseTabsState('not json')).toBeNull();
    expect(parseTabsState('{"tabs":"nope"}')).toBeNull();
    expect(parseTabsState('{"tabs":[]}')).toBeNull();
    const s = parseTabsState(
      JSON.stringify({
        tabs: [
          { id: 'ai-main', kind: 'ai', title: 'Insight', thread: [{ role: 'bogus', text: 'x' }, { role: 'ai', text: 'ok' }] },
          { id: 'ai-main', kind: 'ai', title: 'dupe id dropped' },
          { id: 'x-1', kind: 'evil', title: 'dropped' },
          { kind: 'notes', title: 'no id dropped' },
          { id: 'notes-9', kind: 'notes' },
        ],
        activeId: 'missing',
        dismissedReminders: ['a', 42],
      }),
    )!;
    expect(s.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-9']);
    expect(s.tabs[0]!.thread).toBeUndefined(); // main thread is shell-owned, never persisted here
    expect(s.tabs[1]!.title).toBe('Notes');
    expect(s.activeId).toBe(RP_MAIN_AI_TAB_ID);
    expect(s.dismissedReminders).toEqual(['a']);
  });
});

describe('today three questions + ask composition', () => {
  const reminders: Reminder[] = [
    { label: 'Hearing in 5 days', screen: 'timetable' },
    { label: '2 disputed chronology events', screen: 'chronology' },
    { label: '1 chronology event without a source', screen: 'chronology' },
    { label: '3 broken citation links', screen: 'chronology' },
  ];

  it('shows at most three, minus dismissed', () => {
    expect(topReminders(reminders, []).map((r) => r.label)).toEqual([
      'Hearing in 5 days',
      '2 disputed chronology events',
      '1 chronology event without a source',
    ]);
    expect(topReminders(reminders, ['Hearing in 5 days'])).toHaveLength(3);
    expect(topReminders(reminders, ['Hearing in 5 days'])[2]!.label).toBe('3 broken citation links');
  });

  it('folds a quoted passage into the question, with source', () => {
    expect(composeAskQuestion('  who sent this? ')).toBe('who sent this?');
    const withQuote = composeAskQuestion('who sent this?', {
      text: 'Please pay to account  1234.',
      sourceTitle: 'C-03 Payment Instructions',
      anchor: '¶2',
    });
    expect(withQuote).toContain('from "C-03 Payment Instructions" (¶2)');
    expect(withQuote).toContain('"Please pay to account 1234."');
    expect(withQuote.endsWith('who sent this?')).toBe(true);
    expect(composeAskQuestion('', { text: 'Pay now.' })).toContain('Explain this passage');
  });
});

describe('compare diff', () => {
  it('aligns same/change/add/del rows', () => {
    const rows = diffLines('a\nb\nc\nd', 'a\nB\nc\ne');
    expect(rows).toEqual([
      { type: 'same', a: 'a', b: 'a' },
      { type: 'change', a: 'b', b: 'B' },
      { type: 'same', a: 'c', b: 'c' },
      { type: 'change', a: 'd', b: 'e' },
    ]);
    expect(diffLines('', '')).toEqual([{ type: 'same', a: '', b: '' }]);
    expect(diffLines('x\ny', 'x')).toEqual([
      { type: 'same', a: 'x', b: 'x' },
      { type: 'del', a: 'y' },
    ]);
    expect(diffLines('x', 'x\ny\nz')).toEqual([
      { type: 'same', a: 'x', b: 'x' },
      { type: 'add', b: 'y' },
      { type: 'add', b: 'z' },
    ]);
  });
});

// ------------------------------------------------------------- rendering

const entry = (seq: number, summary: string): DisclosureEntry => ({
  seq,
  ts: '2026-01-09T10:00:00.000Z',
  actor: 'ai',
  kind: 'ai.ask',
  summary,
  prev: 'GENESIS',
  hash: `hash${seq}abcdef`,
});

async function mount(props: Partial<RightPanelTabsProps>, storageKey: string) {
  localStorage.removeItem(storageKey);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const full: RightPanelTabsProps = {
    chat: [{ role: 'ai', text: 'Main thread answer.' }],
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
  const byLabel = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement : window.HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  return { host, root, click, byLabel, type };
}

describe('rendered panel', () => {
  it('shows Insight with rule-labelled Today cards and the main thread', async () => {
    const onReminder = vi.fn();
    const { host, click, byLabel } = await mount(
      {
        reminders: [
          { label: 'Hearing in 5 days', screen: 'timetable' },
          { label: '2 disputed chronology events', screen: 'chronology' },
        ],
        onReminder,
      },
      'rp-test-1',
    );
    expect(host.textContent).toContain('Today · 2 to review');
    expect(host.textContent).toContain('Rules · vault data');
    expect(host.textContent).toContain('Main thread answer.');
    expect(host.textContent).toContain('Demo · synthetic');
    const card = [...host.querySelectorAll('.rp-card-label')].find((b) => b.textContent?.includes('Hearing'))!;
    await click(card);
    expect(onReminder).toHaveBeenCalledWith('timetable');
    await click(byLabel('Dismiss: Hearing in 5 days'));
    expect(host.textContent).not.toContain('Hearing in 5 days');
    expect(host.textContent).toContain('Today · 1 to review');
  });

  it('opens extra AI / Compare / Disclosure tabs from the + menu and closes them', async () => {
    const onAsk = vi.fn(async () => ({ role: 'ai' as const, text: 'Thread answer.' }));
    const { host, click, byLabel, type } = await mount(
      {
        onAsk,
        compareDocs: [
          { id: 'c2', title: 'C-02 Invoice', text: 'Pay to account 1111\nDue in 30 days' },
          { id: 'c3', title: 'C-03 Instructions', text: 'Pay to account 2222\nDue in 30 days' },
        ],
        disclosureEntries: [entry(1, 'Demo ask logged')],
        chainOk: true,
      },
      'rp-test-2',
    );

    // new AI thread: asks through onAsk, appends to its own thread only
    await click(byLabel('New tab'));
    await click([...host.querySelectorAll('.rp-menu button')].find((b) => b.textContent?.includes('AI chat'))!);
    expect(host.textContent).not.toContain('Main thread answer.');
    await type(byLabel('Ask the vault') as unknown as HTMLTextAreaElement, 'which account?');
    await click(byLabel('Ask'));
    expect(onAsk).toHaveBeenCalledWith('which account?', { tabId: 'ai-1', isMainThread: false, quote: undefined });
    expect(host.textContent).toContain('which account?');
    expect(host.textContent).toContain('Thread answer.');

    // compare: seeded from docs, changed line highlighted both sides
    await click(byLabel('New tab'));
    await click([...host.querySelectorAll('.rp-menu button')].find((b) => b.textContent?.includes('Compare'))!);
    expect(host.querySelectorAll('.rp-diff-row.change')).toHaveLength(1);
    expect(host.textContent).toContain('Pay to account 1111');
    expect(host.textContent).toContain('Pay to account 2222');
    expect(host.textContent).toContain('1 line differ in A · 1 in B');

    // disclosure: chain status + entries
    await click(byLabel('New tab'));
    await click([...host.querySelectorAll('.rp-menu button')].find((b) => b.textContent?.includes('Disclosure'))!);
    expect(host.textContent).toContain('chain verified');
    expect(host.textContent).toContain('Demo ask logged');

    // close disclosure, back to compare; structure persisted
    await click(byLabel('Close Disclosure tab'));
    expect(host.textContent).toContain('Pay to account 1111');
    const persisted = parseTabsState(localStorage.getItem('rp-test-2'))!;
    expect(persisted.tabs.map((t) => t.kind)).toEqual(['ai', 'notes', 'ai', 'compare']);
    // thread and compare plaintext stay in memory only
    expect(persisted.tabs.find((t) => t.id === 'ai-1')!.thread).toEqual([]);
    const rawStored = localStorage.getItem('rp-test-2')!;
    expect(rawStored).not.toContain('Thread answer.');
    expect(rawStored).not.toContain('Pay to account 1111');
  });

  it('notes tab edits and saves; quote chip rides along with the ask', async () => {
    const onSaveNote = vi.fn();
    const onAsk = vi.fn(async () => undefined);
    const onQuoteConsumed = vi.fn();
    const { host, click, byLabel, type, root } = await mount(
      { onSaveNote, onAsk, notesText: 'existing note', onQuoteConsumed },
      'rp-test-3',
    );
    const notesTab = [...host.querySelectorAll('.rp-tab')].find((t) => t.textContent?.includes('Notes'))!;
    await click(notesTab);
    const area = byLabel('Notes note text') as unknown as HTMLTextAreaElement;
    expect(area.value).toBe('existing note');
    await type(area, 'existing note, plus a thought');
    const save = [...host.querySelectorAll('.rp-save')][0] as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await click(save);
    expect(onSaveNote).toHaveBeenCalledWith('existing note, plus a thought', expect.objectContaining({ id: 'notes-1' }));
    expect(host.textContent).toContain('Saved in vault');

    // Select & Ask arrives while Notes is active: rail jumps to Insight
    await act(async () =>
      root.render(
        createElement(RightPanelTabs, {
          chat: [],
          aiMode: 'local',
          onAsk,
          onSaveNote,
          onQuoteConsumed,
          storageKey: 'rp-test-3',
          pendingQuote: { text: 'pay to the updated account', sourceTitle: 'C-03', pageId: 'c3' },
        }),
      ),
    );
    expect(host.textContent).toContain('pay to the updated account');
    expect(host.textContent).toContain('Local · Ollama');
    await type(byLabel('Ask the vault') as unknown as HTMLTextAreaElement, 'who sent this?');
    await click(byLabel('Ask'));
    expect(onAsk).toHaveBeenCalledWith('who sent this?', {
      tabId: RP_MAIN_AI_TAB_ID,
      isMainThread: true,
      quote: { text: 'pay to the updated account', sourceTitle: 'C-03', pageId: 'c3' },
    });
    expect(onQuoteConsumed).toHaveBeenCalled();
    expect(host.textContent).not.toContain('pay to the updated account');
  });

  it('quote-only ask (empty composer) still goes through', async () => {
    const onAsk = vi.fn(async () => undefined);
    const { host, click, byLabel } = await mount(
      { onAsk, pendingQuote: { text: 'account changed on 3 Jan', sourceTitle: 'C-03' } },
      'rp-test-4',
    );
    expect(host.textContent).toContain('account changed on 3 Jan');
    await click(byLabel('Ask'));
    expect(onAsk).toHaveBeenCalledWith('', {
      tabId: RP_MAIN_AI_TAB_ID,
      isMainThread: true,
      quote: { text: 'account changed on 3 Jan', sourceTitle: 'C-03' },
    });
  });
});
