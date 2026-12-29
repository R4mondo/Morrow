// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ updateProp: vi.fn() }));

vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./i18n/rich', () => ({ tr: (key: string) => key }));
vi.mock('./i18n/labels', () => ({ colorLabel: (name: string) => name, propLabel: (name: string) => name }));
vi.mock('./ui', () => ({ toast: () => {} }));
vi.mock('./workspace', () => ({
  useWorkspace: () => ({ pages: {} }),
  getState: () => ({ pages: {} }),
  getSession: () => ({ unreadable: new Set() }),
}));
vi.mock('./platform/files', () => ({ newId: () => 'new-id' }));
vi.mock('./components/Popover', async () => {
  const { createElement: h } = await import('react');
  return { Popover: ({ children }: { children: unknown }) => h('div', null, children as never) };
});
vi.mock('./components/Select', () => ({ Select: () => null }));
vi.mock('./components/primitives', () => ({ Switch: () => null }));
vi.mock('./components/database/PropertyValue', () => ({ DraftInput: () => null }));
vi.mock('./components/database/data', () => ({
  changePropType: () => {},
  deleteProp: () => {},
  setValues: () => {},
  updateDatabase: () => true,
  updateProp: spies.updateProp,
  updateView: () => {},
}));

import { PropertySettings } from './components/database/PropertySettings';
import type { DatabaseDef, PropDef } from '../core/model';

// wave121: wave120 uncertain (6) continued -- PropertySettings FormulaField
// was named among the Enter surfaces never judged one by one. Its textarea
// saves on plain Enter with no IME guard, unlike DraftInput in the same
// panel (PropertyValue) and BulkEdit/Select/EmojiPicker, which treat
// isComposing and keyCode 229 as IME-owned (shell/ime.ts). A composing
// Enter (confirming e.g. a Chinese property name inside prop("..."))
// preventDefaulted the IME confirm and persisted the half-composed draft
// via updateProp.
describe('wave121 formula field IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const prop: PropDef = { id: 'f1', name: 'Total', type: 'formula', options: [], formula: '1 + 1' };
  const database: DatabaseDef = { properties: [prop], views: [] };

  const mount = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(PropertySettings, {
          dbId: 'db1',
          database,
          prop,
          anchor: document.createElement('button'),
          onClose: () => {},
        }),
      );
    });
    return document.querySelector<HTMLTextAreaElement>('textarea.formula-input')!;
  };

  const type = async (area: HTMLTextAreaElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      area.focus();
      setter.call(area, value);
      area.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };

  const key = async (target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };

  beforeEach(() => vi.clearAllMocks());
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 composing Enter (isComposing) does not save the half-composed formula', async () => {
    const area = await mount();
    await type(area, 'prop("价格") * 2');
    const event = await key(area, { key: 'Enter', isComposing: true });
    expect(spies.updateProp).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(area.value).toBe('prop("价格") * 2');
  });

  it('A2 IME-confirming Enter (keyCode 229) does not save the formula', async () => {
    const area = await mount();
    await type(area, 'prop("数量") + 1');
    const event = await key(area, { key: 'Enter', keyCode: 229 });
    expect(spies.updateProp).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('A3 composing Enter then plain Enter saves exactly once, with the final draft', async () => {
    const area = await mount();
    await type(area, 'prop("价格") * 3');
    await key(area, { key: 'Enter', isComposing: true });
    expect(spies.updateProp).not.toHaveBeenCalled();
    await key(area, { key: 'Enter' });
    expect(spies.updateProp).toHaveBeenCalledTimes(1);
    const updater = spies.updateProp.mock.calls[0]![2] as (current: PropDef) => PropDef;
    expect(updater(prop).formula).toBe('prop("价格") * 3');
  });

  it('B1 plain Enter still saves a changed formula', async () => {
    const area = await mount();
    await type(area, '2 + 2');
    const event = await key(area, { key: 'Enter' });
    expect(event.defaultPrevented).toBe(true);
    expect(spies.updateProp).toHaveBeenCalledTimes(1);
    const updater = spies.updateProp.mock.calls[0]![2] as (current: PropDef) => PropDef;
    expect(updater(prop).formula).toBe('2 + 2');
  });

  it('B2 Shift+Enter still does not save (newline path)', async () => {
    const area = await mount();
    await type(area, '2 +\n2');
    await key(area, { key: 'Enter', shiftKey: true });
    expect(spies.updateProp).not.toHaveBeenCalled();
  });

  it('B3 plain Enter with an unchanged draft still saves nothing', async () => {
    const area = await mount();
    await key(area, { key: 'Enter' });
    expect(spies.updateProp).not.toHaveBeenCalled();
  });
});
