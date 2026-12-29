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
  RP_SKILLS,
  RP_STORAGE_KEY,
  RP_SUGGESTIONS,
  RightPanelTabs,
  activateTab,
  addTab,
  applyOrder,
  closeTab,
  composeAskQuestion,
  defaultTabsState,
  diffLines,
  dismissReminder,
  isPrivateHost,
  moveItem,
  parseBrowserUrl,
  parseTabsState,
  renameTab,
  runLocalSkill,
  serializeTabsState,
  setReminderOrder,
  setSuggestionOrder,
  topReminders,
  withSkillRun,
  withThreadMessage,
} from './rightpanel';
import type { RightPanelTabsProps, RpTabsState } from './rightpanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('tab logic', () => {
  it('defaults to AI (main) + Notes, AI active', () => {
    const s = defaultTabsState('seed note');
    expect(s.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-1']);
    expect(s.activeId).toBe(RP_MAIN_AI_TAB_ID);
    expect(s.tabs[1]!.noteText).toBe('seed note');
    expect(s.tabs[1]!.noteSavedText).toBe('seed note');
  });

  it('adds tabs of each kind, activates them, numbers duplicate titles', () => {
    let s = defaultTabsState();
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'ai-1', kind: 'ai', title: 'AI 2', thread: [] });
    expect(s.activeId).toBe('ai-1');
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'ai-2', title: 'AI 3' });
    s = addTab(s, 'notes');
    expect(s.tabs.at(-1)).toMatchObject({ id: 'notes-2', title: 'Notes 2' });
    s = addTab(s, 'compare');
    expect(s.tabs.at(-1)).toMatchObject({ kind: 'compare', compareAText: '', compareBText: '' });
    s = addTab(s, 'disclosure');
    expect(s.tabs.at(-1)).toMatchObject({ kind: 'disclosure', title: 'Disclosure' });
  });

  it('recreating AI after closing the main tab restores the main thread tab', () => {
    let s = closeTab(defaultTabsState(), RP_MAIN_AI_TAB_ID);
    expect(s.tabs.map((t) => t.id)).toEqual(['notes-1']);
    s = addTab(s, 'ai');
    expect(s.tabs.at(-1)).toMatchObject({ id: RP_MAIN_AI_TAB_ID, title: 'AI' });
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

describe('persistence (briefs/59: no body text in browser storage)', () => {
  it('round-trips only tab structure, active tab and suggestion order', () => {
    let s: RpTabsState = defaultTabsState('tribunal note');
    s = addTab(s, 'ai');
    s = withThreadMessage(s, 'ai-1', { role: 'user', text: 'who authorised it?' });
    s = addTab(s, 'compare', { compareAId: 'c2', compareBId: 'c3', compareAText: 'account 1111', compareBText: 'account 2222' });
    s = dismissReminder(s, '2 disputed chronology events');
    s = setSuggestionOrder(s, ['deadlines', 'check-first']);
    const raw = serializeTabsState(s);
    const back = parseTabsState(raw)!;
    expect(back.activeId).toBe('compare-1');
    expect(back.tabs.map((t) => t.id)).toEqual([RP_MAIN_AI_TAB_ID, 'notes-1', 'ai-1', 'compare-1']);
    expect(back.suggestionOrder).toEqual(['deadlines', 'check-first']);
    // body text is memory-only: not in the stored JSON, not restored
    expect(raw).not.toContain('who authorised');
    expect(raw).not.toContain('tribunal note');
    expect(raw).not.toContain('disputed chronology');
    expect(raw).not.toContain('account 1111');
    expect(back.tabs.find((t) => t.id === 'compare-1')!.compareAText).toBe('');
    expect(back.tabs.find((t) => t.id === 'compare-1')!.compareAId).toBeUndefined();
    expect(back.tabs.find((t) => t.id === 'ai-1')!.thread).toEqual([]);
    expect(back.dismissedReminders).toEqual([]);
    expect(back.reminderOrder).toEqual([]);
  });

  it('plaintext scan: unique markers in every body field stay out of storage', () => {
    const marker = 'WW-MARKER-7f3a9';
    let s = defaultTabsState(`${marker} note`);
    s = addTab(s, 'ai');
    s = withThreadMessage(s, 'ai-1', { role: 'ai', text: `${marker} answer` });
    s = {
      ...s,
      reminderOrder: [`${marker} card`],
      dismissedReminders: [`${marker} dismissed`],
      tabs: s.tabs.map((tab) => ({
        ...tab,
        title: `${marker} title`,
        draft: `${marker} draft`,
        compareAText: `${marker} compare`,
        skillRuns: [
          {
            id: 'r1',
            skillId: 'text-analyse',
            label: 'Analyse text',
            execution: 'local-rule' as const,
            status: 'done' as const,
            detail: marker,
            lines: [`${marker} output`],
            after: 0,
            ts: '2026-01-09T10:00:00.000Z',
          },
        ],
      })),
    };
    expect(serializeTabsState(s)).not.toContain(marker);
    // and body-shaped JSON from an older build is dropped on parse
    const legacy = parseTabsState(
      JSON.stringify({
        tabs: [{ id: 'ai-1', kind: 'ai', title: marker, thread: [{ role: 'ai', text: marker }], draft: marker }],
        activeId: 'ai-1',
        dismissedReminders: [marker],
        reminderOrder: [marker],
        suggestionOrder: ['deadlines', marker],
      }),
    )!;
    expect(JSON.stringify(legacy)).not.toContain(marker);
    expect(legacy.suggestionOrder).toEqual(['deadlines']);
    expect(RP_STORAGE_KEY.startsWith('ww.polish.v1.')).toBe(true);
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
    expect(back.tabs.find((t) => t.id === 'notes-1')!.noteText).toBe(''); // D parse seeds empty, legacy plaintext dropped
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
          { id: 'ai-main', kind: 'ai', title: 'AI', thread: [{ role: 'ai', text: 'ok' }] },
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
    expect(s.dismissedReminders).toEqual([]);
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
  it('shows the AI tab with rule-labelled Today cards and the main thread', async () => {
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
    // read-only processing note; the operable switch lives in the top bar
    expect(host.textContent).toContain('Demo · local extract · logged'); // no endpoint configured: never Cloud (kimi26)
    expect(host.querySelector('button[role="switch"]')).toBeNull();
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

    // Select & Ask arrives while Notes is active: rail jumps to the AI tab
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
    expect(host.textContent).toContain('Local · logged');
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

// ------------------------------------------------- lane D polish additions

describe('card reorder (drag/keyboard; suggestion order persists by stable id)', () => {
  it('moveItem and applyOrder are stable and bounds-safe', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], -1, 0)).toEqual(['a', 'b']);
    const items = [{ id: 'x' }, { id: 'y' }, { id: 'z' }];
    expect(applyOrder(items, ['z', 'x'], (i) => i.id).map((i) => i.id)).toEqual(['z', 'x', 'y']);
    expect(applyOrder(items, [], (i) => i.id)).toBe(items);
  });

  it('topReminders honours the saved order; reordering keeps unseen cards ranked after', () => {
    const reminders: Reminder[] = [
      { label: 'Hearing in 5 days', screen: 'timetable' },
      { label: '2 disputed events', screen: 'chronology' },
      { label: '1 unsourced event', screen: 'chronology' },
      { label: '3 broken links', screen: 'chronology' },
    ];
    expect(topReminders(reminders, [], 3, ['1 unsourced event', 'Hearing in 5 days']).map((r) => r.label)).toEqual([
      '1 unsourced event',
      'Hearing in 5 days',
      '2 disputed events',
    ]);
    let s = setReminderOrder(defaultTabsState(), ['2 disputed events', 'Hearing in 5 days', '1 unsourced event']);
    s = setReminderOrder(s, ['1 unsourced event', '2 disputed events', '3 broken links']);
    expect(s.reminderOrder).toEqual(['1 unsourced event', '2 disputed events', '3 broken links', 'Hearing in 5 days']);
    s = setSuggestionOrder(s, ['deadlines', 'deadlines', 'check-first']);
    expect(s.suggestionOrder).toEqual(['deadlines', 'check-first']);
    const back = parseTabsState(serializeTabsState(s))!;
    // Today order is keyed by card body text: memory-only by policy
    expect(back.reminderOrder).toEqual([]);
    expect(serializeTabsState(s)).not.toContain('disputed events');
    expect(back.suggestionOrder).toEqual(['deadlines', 'check-first']);
  });
});

describe('skills', () => {
  it('catalogue is honest: only local-rule skills can execute', () => {
    const kinds = new Set(RP_SKILLS.map((s) => s.execution));
    expect(kinds).toEqual(new Set(['local-rule', 'local-model', 'unavailable']));
    expect(RP_SKILLS.filter((s) => s.execution === 'local-rule').map((s) => s.id)).toEqual([
      'disclosure-audit',
      'vault-stats',
      'text-analyse',
      'today-triage',
    ]);
    expect(new Set(RP_SKILLS.map((s) => s.id)).size).toBe(RP_SKILLS.length);
    expect(RP_SUGGESTIONS.length).toBeGreaterThanOrEqual(3);
  });

  it('local-rule skills really compute from panel data', () => {
    const ctx = {
      disclosureEntries: [entry(1, 'first ask'), entry(2, 'second ask')],
      chainOk: true,
      compareDocs: [
        { id: 'a', title: 'C-02 Invoice', text: 'pay the account now please' },
        { id: 'b', title: 'C-03 Instructions', text: 'pay' },
      ],
      reminders: [
        { label: 'Hearing in 5 days', screen: 'timetable' as const },
        { label: '2 disputed events', screen: 'chronology' as const },
      ],
      text: 'On 3 Jan 2026 pay £48,200 under [2] and ¶4. Then confirm.',
    };
    expect(runLocalSkill('disclosure-audit', ctx)!.lines.join('\n')).toContain('2 entries');
    expect(runLocalSkill('disclosure-audit', ctx)!.lines.join('\n')).toContain('Hash chain: verified');
    expect(runLocalSkill('disclosure-audit', { ...ctx, chainOk: false })!.lines.join('\n')).toContain('BROKEN');
    expect(runLocalSkill('vault-stats', ctx)!.lines[0]).toContain('2 documents · 6 words');
    expect(runLocalSkill('vault-stats', ctx)!.lines.join('\n')).toContain('Longest: C-02 Invoice (5 words)');
    const analysed = runLocalSkill('text-analyse', ctx)!.lines.join('\n');
    expect(analysed).toContain('Dates (1): 3 Jan 2026');
    expect(analysed).toContain('Amounts (1): £48,200');
    expect(analysed).toContain('Citations (2)');
    expect(runLocalSkill('text-analyse', { ...ctx, text: '  ' })!.lines[0]).toContain('Nothing to analyse');
    expect(runLocalSkill('today-triage', ctx)!.lines[0]).toContain('2 card(s)');
    expect(runLocalSkill('chronology-audit', ctx)).toBeNull();
    expect(runLocalSkill('web-research', ctx)).toBeNull();
  });

  it('skill-run cards are memory-only, never persisted', () => {
    let s = defaultTabsState();
    s = withSkillRun(s, RP_MAIN_AI_TAB_ID, {
      id: 'r1',
      skillId: 'disclosure-audit',
      label: 'Disclosure audit',
      execution: 'local-rule',
      status: 'done',
      detail: 'Computed in this panel',
      lines: ['2 entries'],
      after: 0,
      ts: '2026-01-09T10:00:00.000Z',
    });
    expect(s.tabs[0]!.skillRuns).toHaveLength(1);
    expect(serializeTabsState(s)).not.toContain('2 entries');
    expect(parseTabsState(serializeTabsState(s))!.tabs[0]!.skillRuns).toEqual([]);
  });
});

describe('browser address validation', () => {
  it('accepts public http/https, adds https to bare hosts', () => {
    expect(parseBrowserUrl('example.com/cases')).toEqual({
      ok: true,
      url: 'https://example.com/cases',
      host: 'example.com',
      secure: true,
    });
    expect(parseBrowserUrl('http://www.bailii.org/')).toMatchObject({ ok: true, secure: false });
    expect(parseBrowserUrl('//example.org')).toMatchObject({ ok: true, url: 'https://example.org/' });
    expect(parseBrowserUrl('example.com:8080/case')).toMatchObject({
      ok: true,
      url: 'https://example.com:8080/case',
      host: 'example.com',
    });
    expect(parseBrowserUrl('localhost:11434').ok).toBe(false);
  });

  it('refuses other schemes, credentials, spaces and private hosts', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'ftp://example.com',
      'https://user:secret@example.com/',
      'https://exa mple.com',
      'http://localhost:11434/api',
      'http://127.0.0.1/admin',
      'http://192.168.1.1/',
      'http://10.0.0.5/',
      'http://172.16.0.9/',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'https://intranet/',
      'https://printer.local/',
      '',
    ]) {
      expect(parseBrowserUrl(bad).ok, bad).toBe(false);
    }
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('100.64.0.1')).toBe(true);
  });

  it('browser addresses are never persisted or restored', () => {
    const s = parseTabsState(
      JSON.stringify({
        tabs: [
          { id: 'browser-1', kind: 'browser', browserUrl: 'https://example.org/case', draft: 'example.org' },
        ],
        activeId: 'browser-1',
      }),
    )!;
    expect(JSON.stringify(s)).not.toContain('example.org');
    const live = addTab(defaultTabsState(), 'browser');
    expect(live.tabs.at(-1)).toMatchObject({ kind: 'browser', title: 'Browser' });
    expect(serializeTabsState(live)).not.toContain('http');
  });
});

describe('rendered lane D polish', () => {
  const keydown = async (el: Element, init: KeyboardEventInit) => {
    await act(async () => {
      el.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, ...init }));
    });
  };

  it('empty thread shows suggestion cards; clicking asks; Alt+arrow reorders and persists', async () => {
    const onAsk = vi.fn(async () => undefined);
    const { host, click } = await mount({ chat: [], onAsk }, 'rp-test-suggest');
    const labels = () => [...host.querySelectorAll('.rp-suggest-main strong')].map((n) => n.textContent);
    expect(labels()).toEqual(RP_SUGGESTIONS.map((s) => s.label));
    const grip = host.querySelector<HTMLElement>('[aria-label^="Reorder: What should I check first?"]')!;
    await keydown(grip, { key: 'ArrowDown', altKey: true });
    expect(labels()[0]).toBe(RP_SUGGESTIONS[1]!.label);
    expect(labels()[1]).toBe(RP_SUGGESTIONS[0]!.label);
    expect(parseTabsState(localStorage.getItem('rp-test-suggest'))!.suggestionOrder[0]).toBe(RP_SUGGESTIONS[1]!.id);
    const first = [...host.querySelectorAll('.rp-suggest-main')][0]!;
    await click(first);
    expect(onAsk).toHaveBeenCalledWith(RP_SUGGESTIONS[1]!.question, expect.objectContaining({ isMainThread: true }));
  });

  it('Today cards reorder by keyboard and by drag (order memory-only, labels never stored)', async () => {
    const reminders: Reminder[] = [
      { label: 'Hearing in 5 days', screen: 'timetable' },
      { label: '2 disputed events', screen: 'chronology' },
      { label: '1 unsourced event', screen: 'chronology' },
    ];
    const { host } = await mount({ chat: [], reminders }, 'rp-test-reorder');
    const labels = () => [...host.querySelectorAll('.rp-card-label')].map((n) => n.textContent);
    expect(labels()).toEqual(reminders.map((r) => r.label));
    await keydown(host.querySelector('[aria-label^="Reorder: Hearing in 5 days"]')!, {
      key: 'ArrowDown',
      altKey: true,
    });
    expect(labels()).toEqual(['2 disputed events', 'Hearing in 5 days', '1 unsourced event']);

    // drag the last card onto the first
    const grips = host.querySelectorAll('.rp-card .rp-grip');
    const cards = host.querySelectorAll('.rp-card');
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    const fire = async (el: Element, type: string) => {
      await act(async () => {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: transfer });
        el.dispatchEvent(event);
      });
    };
    await fire(grips[2]!, 'dragstart');
    await fire(cards[0]!, 'dragover');
    await fire(cards[0]!, 'drop');
    expect(labels()).toEqual(['1 unsourced event', '2 disputed events', 'Hearing in 5 days']);
    // card labels are body text: the reorder must not reach localStorage
    expect(localStorage.getItem('rp-test-reorder')).not.toContain('unsourced');
    expect(parseTabsState(localStorage.getItem('rp-test-reorder'))!.reminderOrder).toEqual([]);
  });

  it('skill selector: local-rule computes a card; local-model and unavailable are disabled, never simulated', async () => {
    const onAsk = vi.fn(async () => undefined);
    const { host, click, byLabel } = await mount(
      { chat: [], onAsk, disclosureEntries: [entry(1, 'first ask')], chainOk: true },
      'rp-test-skills',
    );
    await click(byLabel('Skills'));
    const items = [...host.querySelectorAll<HTMLButtonElement>('.rp-skill-item')];
    for (const label of ['Web research', 'Chronology audit', 'Issue spotting']) {
      const item = items.find((b) => b.textContent?.includes(label))!;
      expect(item.disabled, label).toBe(true);
      expect(item.textContent).toContain('Not connected');
    }
    expect(host.textContent).toContain('Local rules');
    expect(host.textContent).toContain('gateway not connected');

    await click(items.find((b) => b.textContent?.includes('Disclosure audit'))!);
    expect(host.textContent).toContain('Local rule');
    expect(host.textContent).toContain('computed in this panel');
    expect(host.textContent).toContain('1 entries');
    expect(host.textContent).toContain('Hash chain: verified');
    expect(onAsk).not.toHaveBeenCalled();
    // skill output is body text: memory-only
    expect(localStorage.getItem('rp-test-skills')).not.toContain('entries');
  });

  it('modern thread: user bubble, source chips, provenance, typing indicator', async () => {
    const { host } = await mount(
      {
        busy: true,
        chat: [
          { role: 'user', text: 'Which account?' },
          {
            role: 'ai',
            text: 'Account 2222 [1].',
            result: {
              status: 'fallback',
              mode: 'demo',
              provenance: 'Demo · synthetic data only · local retrieval extract.',
              answer: 'Account 2222 [1].',
              sources: [
                { pageId: 'c3', title: 'C-03 Instructions', anchor: '¶2', text: '', level: 'L3', synthetic: true, score: 3 },
              ],
            },
          },
        ],
      },
      'rp-test-thread',
    );
    expect(host.querySelector('.rp-bubble')!.textContent).toBe('Which account?');
    expect(host.querySelector('.rp-source')!.textContent).toContain('[1] C-03 Instructions · ¶2');
    expect(host.textContent).toContain('Retrieval extract');
    expect(host.textContent).toContain('synthetic data only');
    expect(host.querySelector('[aria-label="Assistant is answering"]')).not.toBeNull();
    expect(host.querySelector('.rp-ask-box')).not.toBeNull();
  });

  it('browser tab: unavailable, no frame, no load, address validated but never fetched', async () => {
    const { host, click, byLabel, type } = await mount({ chat: [] }, 'rp-test-browser');
    await click(byLabel('New tab'));
    await click([...host.querySelectorAll('.rp-menu button')].find((b) => b.textContent?.includes('Browser'))!);
    expect(host.textContent).toContain('Browser unavailable');
    expect(host.textContent).toContain('Cookie and storage isolation');
    expect(host.textContent).toContain('no network request has been made');
    expect(host.querySelector('iframe')).toBeNull();
    const load = [...host.querySelectorAll<HTMLButtonElement>('.rp-confirm-actions button')][0]!;
    expect(load.disabled).toBe(true);
    expect(load.textContent).toContain('unavailable');

    await type(byLabel('Browser address') as unknown as HTMLInputElement, 'javascript:alert(1)');
    await click(byLabel('Check address'));
    expect(host.textContent).toContain('Only http and https');
    expect(host.querySelector('iframe')).toBeNull();

    await type(byLabel('Browser address') as unknown as HTMLInputElement, 'http://localhost:11434');
    await click(byLabel('Check address'));
    expect(host.textContent).toContain('local or private-network host');

    await type(byLabel('Browser address') as unknown as HTMLInputElement, 'example.org/case-law');
    await click(byLabel('Check address'));
    expect(host.textContent).toContain('example.org');
    expect(host.textContent).toContain('nothing has been loaded');
    expect(host.textContent).toContain('No case material');
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.querySelector('a[href^="http"]')).toBeNull();
    // typed address is memory-only
    expect(localStorage.getItem('rp-test-browser')).not.toContain('example.org');
  });
});

describe('wave4 private-host IPv6 forms', () => {
  it('refuses IPv4-mapped / NAT64 / translated private addresses', () => {
    for (const bad of [
      'https://[::ffff:127.0.0.1]/',
      'https://[::ffff:169.254.169.254]/latest/meta-data',
      'https://[64:ff9b::a9fe:a9fe]/',
      'https://[64:ff9b:1::7f00:1]/',
    ]) {
      expect(parseBrowserUrl(bad).ok, bad).toBe(false);
    }
    expect(parseBrowserUrl('https://[2606:4700:4700::1111]/').ok).toBe(true);
  });
});
