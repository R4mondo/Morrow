// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({
  run: vi.fn(() => ({ ok: true })),
}));

vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./i18n/labels', () => ({ propLabel: (name: string) => name }));
vi.mock('./ui', () => ({ toast: () => {} }));
vi.mock('./workspace', () => ({
  getState: () => ({
    pages: {
      p1: {
        id: 'p1',
        parentId: null,
        title: 'Page',
        icon: null,
        kind: 'page',
        order: 0,
        createdAt: 0,
        updatedAt: 0,
        trashedAt: null,
        archivedAt: null,
        hideTasks: false,
        favorite: false,
        properties: {},
        extra: { Status: ['Alpha'] },
      },
    },
  }),
  run: spies.run,
}));
vi.mock('./tagColors', () => ({ useTagColors: () => ({}) }));
vi.mock('./propertyTypes', () => ({ setPropertyType: async () => {}, usePropertyTypes: () => ({}) }));
vi.mock('./platform/desktop', () => ({ desktop: null, openExternal: () => {} }));
vi.mock('./components/MonthPicker', () => ({ DateField: () => null }));
vi.mock('./components/TagColorMenu', () => ({ TagColorMenu: () => null }));
vi.mock('./components/Menu', () => ({ Menu: () => null }));
vi.mock('./components/Popover', async () => {
  const { createElement: h } = await import('react');
  return { Popover: ({ children }: { children: unknown }) => h('div', null, children as never) };
});
vi.mock('./components/database/PropertyValue', () => ({
  DraftInput: () => null,
  NewProperty: () => null,
  PropertyInput: () => null,
  RelationChips: () => null,
}));
vi.mock('./components/database/PropertySettings', () => ({ PropertySettings: () => null }));
vi.mock('./components/database/data', () => ({ addColumnsFromPages: () => {} }));

import { PageProperties } from './components/PageProperties';
import type { PageMeta } from '../core/model';

// wave120: wave119 uncertain (6) continued -- PageProperties was named
// among the Enter surfaces never judged one by one. Its ExtraOptionPicker
// (find-or-create for frontmatter select/multiSelect values) and the
// new-property naming input had no IME guard at all, unlike the database
// OptionPicker fixed in wave119 and BulkEdit/Select/EmojiPicker, which
// treat isComposing and keyCode 229 as IME-owned (shell/ime.ts). A
// composing Enter created/chose an extra option mid-composition; a
// composing Escape in the naming input cancelled naming instead of
// cancelling only the composition.
describe('wave120 page properties IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const page = (): PageMeta =>
    ({
      id: 'p1',
      parentId: null,
      title: 'Page',
      icon: null,
      kind: 'page',
      order: 0,
      createdAt: 0,
      updatedAt: 0,
      trashedAt: null,
      archivedAt: null,
      hideTasks: false,
      favorite: false,
      properties: {},
      extra: { Status: ['Alpha'] },
    }) as unknown as PageMeta;

  const mount = async (adding = false, onAdded = vi.fn()) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(PageProperties, {
          page: page(),
          database: null,
          editable: true,
          adding,
          onAdded,
        }),
      );
    });
    return onAdded;
  };
  const mountPicker = async () => {
    await mount();
    const button = document.querySelector<HTMLButtonElement>('button.prop-select')!;
    await act(async () => {
      button.click();
    });
    return document.querySelector<HTMLInputElement>('input.text-input')!;
  };

  const type = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      input.focus();
      setter.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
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

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 ExtraOptionPicker: composing Enter (isComposing) does not create the typed option', async () => {
    const input = await mountPicker();
    await type(input, 'Beta');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.run).not.toHaveBeenCalled();
    expect(input.value).toBe('Beta');
  });

  it('A2 ExtraOptionPicker: IME-confirming Enter (keyCode 229) does not choose the shown option', async () => {
    const input = await mountPicker();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(spies.run).not.toHaveBeenCalled();
  });

  it('A3 naming input: composing Escape (isComposing) does not cancel naming', async () => {
    const onAdded = await mount(true);
    const input = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    await type(input, 'Status');
    await key(input, { key: 'Escape', isComposing: true });
    expect(onAdded).not.toHaveBeenCalled();
    expect(document.querySelector('input[name="name"]')).not.toBeNull();
  });

  it('A4 naming input: IME Escape (keyCode 229) does not cancel naming', async () => {
    const onAdded = await mount(true);
    const input = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    await key(input, { key: 'Escape', keyCode: 229 });
    expect(onAdded).not.toHaveBeenCalled();
    expect(document.querySelector('input[name="name"]')).not.toBeNull();
  });

  it('B1 ExtraOptionPicker: plain Enter still creates the typed option', async () => {
    const input = await mountPicker();
    await type(input, 'Beta');
    await key(input, { key: 'Enter' });
    expect(spies.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'page.setFields', id: 'p1', extra: { Status: ['Alpha', 'Beta'] } }),
    );
  });

  it('B2 ExtraOptionPicker: plain Enter still chooses the shown option', async () => {
    const input = await mountPicker();
    await key(input, { key: 'Enter' });
    expect(spies.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'page.setFields', id: 'p1', extra: { Status: [] } }),
    );
  });

  it('B3 naming input: plain Escape still cancels naming', async () => {
    const onAdded = await mount(true);
    const input = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    await key(input, { key: 'Escape' });
    expect(onAdded).toHaveBeenCalled();
  });
});
