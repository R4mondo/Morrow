// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({
  setValue: vi.fn(),
  ensureOption: vi.fn((_dbId: string, _propId: string, name: string) => ({
    id: 'opt-new',
    name,
    color: 'gray',
  })),
}));

vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./i18n/labels', () => ({ propLabel: (name: string) => name }));
vi.mock('./router', () => ({ openPage: () => {} }));
vi.mock('./ui', () => ({ toast: () => {} }));
vi.mock('./workspace', () => ({
  getSession: () => ({ currentFileId: (path: string) => path }),
  propertyChangeCount: () => 0,
  stepProperties: () => {},
  useWorkspace: () => ({ pages: {} }),
}));
vi.mock('./components/MonthPicker', () => ({ DateField: () => null }));
vi.mock('./components/Sidebar', () => ({ PageIcon: () => null }));
vi.mock('./components/Menu', () => ({ Menu: () => null }));
vi.mock('./components/Popover', async () => {
  const { createElement: h } = await import('react');
  return { Popover: ({ children }: { children: unknown }) => h('div', null, children as never) };
});
vi.mock('./platform/desktop', () => ({ desktop: null, openExternal: () => {} }));
vi.mock('./platform/attachments', () => ({ downloadFile: () => {}, storeFiles: () => {} }));
vi.mock('./components/database/data', () => ({
  ensureOption: spies.ensureOption,
  setValue: spies.setValue,
  updateDatabase: () => {},
}));

import { DraftInput, PropertyInput } from './components/database/PropertyValue';
import type { PageMeta, PropDef } from '../core/model';

// wave119: wave118 uncertain continued -- PropertyValue's three Enter
// surfaces (DraftInput, WrappedText, OptionPicker) had no IME guard at
// all, unlike BulkEdit/Select/EmojiPicker which treat isComposing and
// keyCode 229 as IME-owned (shell/ime.ts). A composing Enter committed
// the half-composed draft and blurred (DraftInput/WrappedText) or
// created/chose an option mid-composition (OptionPicker); a composing
// Escape in DraftInput discarded the whole draft instead of cancelling
// only the composition. DraftInput is shared by property cells, row
// titles and property settings, so the blast radius is wide.
describe('wave119 property value IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const row = (): PageMeta =>
    ({
      id: 'r1',
      parentId: null,
      title: 'Row',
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
    }) as PageMeta;

  const mount = async (element: ReturnType<typeof createElement>) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(element);
    });
  };
  const mountDraft = (onCommit = vi.fn(), onDone = vi.fn()) =>
    mount(
      createElement(DraftInput, {
        type: 'text',
        label: 'Note',
        value: 'old',
        editable: true,
        onCommit,
        onDone,
      }),
    ).then(() => ({ onCommit, onDone, input: document.querySelector<HTMLInputElement>('input')! }));
  const mountProp = (prop: PropDef) =>
    mount(createElement(PropertyInput, { dbId: 'db1', prop, row: row(), editable: true }));
  const mountWrapped = () =>
    mountProp({ id: 'p1', name: 'Note', type: 'text', options: [], wrap: true } as PropDef).then(
      () => document.querySelector<HTMLTextAreaElement>('textarea')!,
    );
  const mountSelect = async () => {
    await mountProp({
      id: 'p1',
      name: 'Status',
      type: 'select',
      options: [{ id: 'o1', name: 'Alpha', color: 'gray' }],
    } as PropDef);
    const button = document.querySelector<HTMLButtonElement>('button.prop-select')!;
    await act(async () => {
      button.click();
    });
    return document.querySelector<HTMLInputElement>('input.text-input')!;
  };

  const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto =
      input instanceof window.HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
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

  it('A1 DraftInput: composing Enter (isComposing) does not commit or blur', async () => {
    const { onCommit, input } = await mountDraft();
    await type(input, 'hello');
    await key(input, { key: 'Enter', isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('hello');
  });

  it('A2 DraftInput: IME-confirming Enter (keyCode 229) does not commit', async () => {
    const { onCommit, input } = await mountDraft();
    await type(input, 'hello');
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('A3 DraftInput: composing Escape keeps the draft and does not finish', async () => {
    const { onDone, input } = await mountDraft();
    await type(input, 'hello');
    await key(input, { key: 'Escape', isComposing: true });
    expect(input.value).toBe('hello');
    expect(onDone).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('A4 WrappedText: composing Enter (isComposing) does not commit', async () => {
    const area = await mountWrapped();
    await type(area, 'hello');
    await key(area, { key: 'Enter', isComposing: true });
    expect(spies.setValue).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(area);
  });

  it('A5 OptionPicker: composing Enter (isComposing) does not create an option', async () => {
    const input = await mountSelect();
    await type(input, 'Beta');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.ensureOption).not.toHaveBeenCalled();
    expect(spies.setValue).not.toHaveBeenCalled();
  });

  it('A6 OptionPicker: IME-confirming Enter (keyCode 229) does not choose the shown option', async () => {
    const input = await mountSelect();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(spies.setValue).not.toHaveBeenCalled();
    expect(spies.ensureOption).not.toHaveBeenCalled();
  });

  it('B1 DraftInput: plain Enter still commits', async () => {
    const { onCommit, input } = await mountDraft();
    await type(input, 'hello');
    await key(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('hello');
  });

  it('B2 DraftInput: plain Escape still discards the draft and finishes', async () => {
    const { onDone, input } = await mountDraft();
    await type(input, 'hello');
    await key(input, { key: 'Escape' });
    expect(input.value).toBe('old');
    expect(onDone).toHaveBeenCalled();
  });

  it('B3 WrappedText: plain Enter still commits', async () => {
    const area = await mountWrapped();
    await type(area, 'hello');
    await key(area, { key: 'Enter' });
    expect(spies.setValue).toHaveBeenCalledWith('r1', 'p1', 'hello');
  });

  it('B4 OptionPicker: plain Enter still creates the typed option', async () => {
    const input = await mountSelect();
    await type(input, 'Beta');
    await key(input, { key: 'Enter' });
    expect(spies.ensureOption).toHaveBeenCalledWith('db1', 'p1', 'Beta');
  });
});
