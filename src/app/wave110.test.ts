// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openPage = vi.fn();
vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en' }));
vi.mock('./workspace', () => ({ useWorkspace: () => ({ pages: [], docs: {} }) }));
vi.mock('./tagColors', () => ({ useTagColors: () => {} }));
vi.mock('./router', () => ({ openPage: (...args: unknown[]) => openPage(...args) }));
vi.mock('./operations', () => ({
  openToday: () => {},
  createPage: () => {},
  createFromTemplate: () => {},
  createTemplatesPageQuietly: () => null,
}));
vi.mock('./ui', () => ({ setUi: () => {} }));
vi.mock('./platform/preferences', () => ({ usePreferences: () => ({ weekStart: 1 }) }));
vi.mock('../core/model', () => ({ displayTitle: (page: { title: string }) => page.title }));
vi.mock('../core/search', () => ({ foldText: (text: string) => text.toLowerCase() }));
vi.mock('../core/tags', () => ({ tagClass: () => '', tagsOf: () => [] }));
vi.mock('../core/tree', () => ({ childrenOf: () => [], livePages: () => [] }));
vi.mock('../core/doc', () => ({ inlineText: () => '' }));
vi.mock('../core/daily', () => ({
  dateKey: () => '2026-12-20',
  findJournal: () => null,
  journalGroups: () => [],
  parseDateKey: () => null,
}));
vi.mock('../core/templates', () => ({
  findTemplatesPage: () => null,
  listTemplates: () => [{ id: 't1', title: '开庭模板', tags: [], updatedAt: 0 }],
}));
vi.mock('./components/TopBar', () => ({
  TopBar: ({ children }: { children?: unknown }) => createElement('div', null, children as never),
}));
vi.mock('./components/Sidebar', () => ({ PageIcon: () => null }));
vi.mock('./components/primitives', () => ({
  relativeTime: () => '',
  useShowMore: (items: unknown[]) => ({ shown: items, more: null }),
}));
vi.mock('./components/DailyNav', () => ({ DailyCalendar: () => null }));
vi.mock('./components/Popover', () => ({ Popover: () => null }));
vi.mock('./components/Menu', () => ({ Menu: () => null }));
vi.mock('./components/pageMenu', () => ({ pageMenuEntries: () => [] }));

import { JournalView } from './components/JournalView';
import { TemplatesView } from './components/TemplatesView';

// wave110: wave109 uncertain (1) continued -- Journal/Templates search
// fields. Both are React onKeyDown handlers on their own search input with
// no IME guard: composing Escape (cancelling the composition) cleared the
// whole query in both views, and in TemplatesView composing Enter (picking
// a candidate) opened the first matching template. Same signals as
// shell/ime.ts and the Dialog/Menu/Popover/palette precedents:
// nativeEvent.isComposing or keyCode 229 means the IME owns the key.
describe('wave110 journal and templates search IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const searchInput = () =>
    document.querySelector<HTMLInputElement>('.search-field input')!;
  const typeQuery = async (query: string) => {
    const input = searchInput();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )!.set!;
      setter.call(input, query);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    return input;
  };
  const key = async (target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) => {
    const event = new window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };

  beforeEach(() => {
    openPage.mockClear();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 journal: composing Escape keeps the query', async () => {
    await mount(createElement(JournalView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape', isComposing: true });
    expect(searchInput().value).toBe('开庭');
  });

  it('A2 journal: Escape with keyCode 229 keeps the query', async () => {
    await mount(createElement(JournalView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(searchInput().value).toBe('开庭');
  });

  it('A3 templates: composing Escape keeps the query', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape', isComposing: true });
    expect(searchInput().value).toBe('开庭');
  });

  it('A4 templates: Escape with keyCode 229 keeps the query', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(searchInput().value).toBe('开庭');
  });

  it('A5 templates: composing Enter does not open the first match', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Enter', isComposing: true });
    expect(openPage).not.toHaveBeenCalled();
  });

  it('A6 templates: Enter with keyCode 229 does not open the first match', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(openPage).not.toHaveBeenCalled();
  });

  it('B1 journal: plain Escape still clears the query', async () => {
    await mount(createElement(JournalView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape' });
    expect(searchInput().value).toBe('');
  });

  it('B2 templates: plain Escape still clears the query', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape' });
    expect(searchInput().value).toBe('');
  });

  it('B3 templates: plain Enter still opens the first match', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Enter' });
    expect(openPage).toHaveBeenCalledTimes(1);
    expect(openPage).toHaveBeenCalledWith('t1');
  });

  it('C1 templates: composing Escape then plain Escape clears once', async () => {
    await mount(createElement(TemplatesView));
    const input = await typeQuery('开庭');
    await key(input, { key: 'Escape', isComposing: true });
    expect(searchInput().value).toBe('开庭');
    await key(input, { key: 'Escape' });
    expect(searchInput().value).toBe('');
  });
});
