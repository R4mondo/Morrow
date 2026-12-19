// @vitest-environment happy-dom
// wave84 (kimi26): a pinned tab keeps its place — showInMain's own
// comment says anywhere else it goes opens in a new tab beside it,
// and closeTab/closeOtherTabs/closeTabsToRight all refuse to touch
// pinned tabs. But the guard only ran for non-replace navigation:
// a replace navigation to a different place rewrote the pinned
// tab's hash in place. The start page does exactly that (App
// useStartPage: startPage 'today' navigate replace pane main), so
// reopening the window with a pinned tab active at home silently
// turned the pinned tab into today's note.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Tabs from '../app/tabs';

const tab = (id: string, hash: string, extra: object = {}) => ({
  id,
  hash,
  back: [],
  forward: [],
  side: null,
  ...extra,
});

async function open(tabs: object[], active: string, here: string): Promise<typeof Tabs> {
  vi.resetModules();
  localStorage.setItem('morrow.tabs', JSON.stringify({ tabs, active, pane: 'main', closed: [] }));
  window.location.hash = here;
  return import('../app/tabs');
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '#/';
});

describe('wave84 pinned tab keeps its place under replace navigation', () => {
  it('A1 replace to a different place opens a new tab, pinned hash untouched', async () => {
    const tabs = await open(
      [tab('t1', '#/page/a', { pinned: true }), tab('t2', '#/page/b')],
      't1',
      '#/page/a',
    );
    tabs.showInMain('#/page/c', true);
    const state = tabs.getTabs();
    expect(state.tabs.find((item) => item.id === 't1')?.hash).toBe('#/page/a');
    expect(state.tabs).toHaveLength(3);
    expect(state.tabs.find((item) => item.id === state.active)?.hash).toBe('#/page/c');
  });

  it('A2 start-page shape: pinned at home, replace to today opens beside it', async () => {
    const tabs = await open([tab('t1', '#/', { pinned: true }), tab('t2', '#/page/b')], 't1', '#/');
    tabs.showInMain('#/page/today', true);
    const state = tabs.getTabs();
    expect(state.tabs.find((item) => item.id === 't1')?.hash).toBe('#/');
    expect(state.tabs.find((item) => item.id === state.active)?.hash).toBe('#/page/today');
  });

  it('B1 same-place replace still refines the pinned tab in place', async () => {
    const tabs = await open(
      [tab('t1', '#/search?q=a', { pinned: true }), tab('t2', '#/page/b')],
      't1',
      '#/search?q=a',
    );
    tabs.showInMain('#/search?q=ab', true);
    const state = tabs.getTabs();
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs.find((item) => item.id === 't1')?.hash).toBe('#/search?q=ab');
    expect(state.active).toBe('t1');
  });

  it('B2 non-pinned replace to a different place still replaces', async () => {
    const tabs = await open(
      [tab('t1', '#/page/a', { pinned: true }), tab('t2', '#/page/b')],
      't2',
      '#/page/b',
    );
    tabs.showInMain('#/page/c', true);
    const state = tabs.getTabs();
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs.find((item) => item.id === 't2')?.hash).toBe('#/page/c');
    expect(state.active).toBe('t2');
  });

  it('C1 clearing find on the pinned page itself still replaces in place', async () => {
    const tabs = await open(
      [tab('t1', '#/page/a?find=x', { pinned: true }), tab('t2', '#/page/b')],
      't1',
      '#/page/a?find=x',
    );
    tabs.showInMain('#/page/a', true);
    const state = tabs.getTabs();
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs.find((item) => item.id === 't1')?.hash).toBe('#/page/a');
  });

  it('C2 pinned history and split side survive a replace elsewhere', async () => {
    const tabs = await open(
      [
        tab('t1', '#/page/a', {
          pinned: true,
          back: ['#/page/old'],
          side: { hash: '#/page/side', back: [], forward: [] },
        }),
        tab('t2', '#/page/b'),
      ],
      't1',
      '#/page/a',
    );
    tabs.showInMain('#/page/c', true);
    const pinned = tabs.getTabs().tabs.find((item) => item.id === 't1');
    expect(pinned?.hash).toBe('#/page/a');
    expect(pinned?.back).toEqual(['#/page/old']);
    expect(pinned?.side?.hash).toBe('#/page/side');
  });

  it('C3 a tab opened from a pinned tab does not split the pinned block', async () => {
    const tabs = await open(
      [
        tab('t1', '#/page/a', { pinned: true }),
        tab('t2', '#/page/b', { pinned: true }),
        tab('t3', '#/page/c'),
      ],
      't1',
      '#/page/a',
    );
    tabs.showInMain('#/page/d', true);
    const state = tabs.getTabs();
    expect(state.tabs.map((item) => item.id).slice(0, 2)).toEqual(['t1', 't2']);
    expect(state.tabs.find((item) => item.id === state.active)?.hash).toBe('#/page/d');
  });

  it('C4 background tab opened from a pinned tab also lands after the pinned block', async () => {
    const tabs = await open(
      [
        tab('t1', '#/page/a', { pinned: true }),
        tab('t2', '#/page/b', { pinned: true }),
        tab('t3', '#/page/c'),
      ],
      't1',
      '#/page/a',
    );
    tabs.openTab('#/page/d', { background: true });
    const state = tabs.getTabs();
    expect(state.tabs.map((item) => item.id).slice(0, 2)).toEqual(['t1', 't2']);
    expect(state.active).toBe('t1');
  });

  it('B3 pinned non-replace to a different place already opens beside it', async () => {
    const tabs = await open(
      [tab('t1', '#/page/a', { pinned: true }), tab('t2', '#/page/b')],
      't1',
      '#/page/a',
    );
    tabs.showInMain('#/page/c');
    const state = tabs.getTabs();
    expect(state.tabs.find((item) => item.id === 't1')?.hash).toBe('#/page/a');
    expect(state.tabs).toHaveLength(3);
    expect(state.tabs.find((item) => item.id === state.active)?.hash).toBe('#/page/c');
  });
});
