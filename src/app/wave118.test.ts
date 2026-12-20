// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({
  setValues: vi.fn(() => true),
  ensureOption: vi.fn((_dbId: string, _propId: string, name: string) => ({
    id: 'opt-new',
    name,
    color: 'gray',
  })),
}));

vi.mock('./i18n', () => ({ t: (key: string) => key, dateLocale: () => 'en', getLocale: () => 'en' }));
vi.mock('./operations', () => ({ trashRows: () => true }));
vi.mock('./workspace', () => ({ useWorkspace: () => ({ pages: {} }) }));
vi.mock('./components/Popover', async () => {
  const { createElement: h } = await import('react');
  return { Popover: ({ children }: { children: unknown }) => h('div', null, children as never) };
});
vi.mock('./components/Sidebar', () => ({ PageIcon: () => null }));
vi.mock('./components/database/data', () => ({
  ensureOption: spies.ensureOption,
  setValues: spies.setValues,
}));
vi.mock('./components/database/PropertyValue', async () => {
  const { createElement: h } = await import('react');
  return { Chip: ({ option }: { option: { name: string } }) => h('span', null, option.name) };
});

import { BulkEditBar } from './components/database/BulkEdit';
import type { DatabaseDef, PageMeta } from '../core/model';

// wave118: wave117 uncertain continued -- BulkEdit's two Enter handlers
// (option find-or-create, scalar value apply) had no IME guard at all,
// unlike SearchPicker/Select/EmojiPicker which treat isComposing and
// keyCode 229 as IME-owned (shell/ime.ts). A composing Enter in the
// scalar box bulk-applied the half-composed text to every selected row
// and closed; in the option box it created/toggled an option mid-
// composition instead of confirming the IME candidate.
describe('wave118 bulk edit IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const row = (id: string): PageMeta =>
    ({
      id,
      parentId: null,
      title: id,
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

  const mount = async (database: DatabaseDef) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(BulkEditBar, {
          dbId: 'db1',
          database,
          selectedRows: [row('r1'), row('r2')],
          onClear: () => {},
        }),
      );
    });
    const edit = document.querySelector<HTMLButtonElement>('.db-bulk-actions .button')!;
    await act(async () => {
      edit.click();
    });
    return document.querySelector<HTMLInputElement>('input.text-input')!;
  };
  const mountText = () =>
    mount({ properties: [{ id: 'p1', name: 'Note', type: 'text', options: [] }], views: [] });
  const mountSelect = () =>
    mount({
      properties: [
        {
          id: 'p1',
          name: 'Status',
          type: 'select',
          options: [{ id: 'o1', name: 'Alpha', color: 'gray' }],
        },
      ],
      views: [],
    });

  const type = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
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
    spies.setValues.mockReturnValue(true);
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 scalar: composing Enter (isComposing) does not bulk-apply or close', async () => {
    const input = await mountText();
    await type(input, 'hello');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.setValues).not.toHaveBeenCalled();
    expect(document.querySelector('input.text-input')).not.toBeNull();
  });

  it('A2 scalar: IME-confirming Enter (keyCode 229) does not bulk-apply', async () => {
    const input = await mountText();
    await type(input, 'hello');
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(spies.setValues).not.toHaveBeenCalled();
    expect(document.querySelector('input.text-input')).not.toBeNull();
  });

  it('A3 option: composing Enter (isComposing) does not create an option', async () => {
    const input = await mountSelect();
    await type(input, 'Beta');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.ensureOption).not.toHaveBeenCalled();
  });

  it('A4 option: IME-confirming Enter (keyCode 229) does not toggle the shown option', async () => {
    const input = await mountSelect();
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(document.querySelector('.option-row[aria-selected="true"]')).toBeNull();
    expect(spies.ensureOption).not.toHaveBeenCalled();
  });

  it('B1 scalar: plain Enter still bulk-applies to all selected rows and closes', async () => {
    const input = await mountText();
    await type(input, 'hello');
    await key(input, { key: 'Enter' });
    expect(spies.setValues).toHaveBeenCalledWith([
      { rowId: 'r1', propId: 'p1', value: 'hello' },
      { rowId: 'r2', propId: 'p1', value: 'hello' },
    ]);
    expect(document.querySelector('input.text-input')).toBeNull();
  });

  it('B2 option: plain Enter still creates the typed option', async () => {
    const input = await mountSelect();
    await type(input, 'Beta');
    await key(input, { key: 'Enter' });
    expect(spies.ensureOption).toHaveBeenCalledWith('db1', 'p1', 'Beta');
  });
});
