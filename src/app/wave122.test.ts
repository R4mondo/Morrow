// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ setPreferences: vi.fn() }));

vi.mock('./actions', () => ({ formatShortcut: () => '' }));
vi.mock('./assistant/AssistantSettings', () => ({ AssistantSettings: () => null }));
vi.mock('./customCss', () => ({
  previewCustomCss: () => {},
  saveCustomCss: () => {},
  useCustomCss: () => '',
}));
vi.mock('./editor/EditorMenus', () => ({ openHref: () => {} }));
vi.mock('./editor/commits', () => ({ commitEditors: () => {} }));
vi.mock('./i18n', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./legacy', () => ({ copyLegacyInto: () => {}, legacyPageCount: () => 0 }));
vi.mock('./operations', () => ({
  deleteUnusedFiles: () => {},
  emptyOldTrash: () => {},
  exportAllMarkdown: () => {},
  exportBackup: () => {},
  importMarkdown: () => {},
  restoreBackup: () => {},
  unusedFiles: () => [],
}));
vi.mock('./platform/attachments', () => ({ formatBytes: () => '' }));
vi.mock('./platform/desktop', () => ({ canOpenFolders: false, desktop: null, isMobile: false }));
vi.mock('./platform/preferences', () => ({
  ACCENTS: [],
  PALETTES: [],
  resolvedTheme: () => 'light',
  SIDEBAR_FIXED: [],
  SIDEBAR_GROUPS: { top: [], sections: [] },
  SIDEBAR_MODULES: [],
  setPreferences: spies.setPreferences,
  usePreferences: () => ({ name: 'Ray', hiddenModules: [], startPage: 'home', autoDaily: false }),
  tidySidebarOrder: (order: unknown) => order,
}));
vi.mock('./ui', () => ({
  closeDialog: () => {},
  confirmAction: () => {},
  openDialog: () => {},
  toast: () => {},
}));
vi.mock('./platform/vault', () => ({
  useVaultName: () => '',
  VAULT_RENAMED: 'vault-renamed',
  vaultName: () => '',
}));
vi.mock('./vaults', () => ({ chooseVaultFolder: () => {}, switchVault: () => {} }));
vi.mock('./sidebarSections', () => ({
  addSection: () => {},
  moveSection: () => {},
  removeSection: () => {},
  updateSection: () => {},
  useSidebarSections: () => [],
}));
vi.mock('./updates', () => ({
  checkForUpdate: () => {},
  installUpdate: () => {},
  useUpdateState: () => ({}),
}));
vi.mock('./workspace', () => ({ getSession: () => ({ location: '' }) }));
vi.mock('./components/primitives', async () => {
  const { createElement: h } = await import('react');
  return {
    Dialog: ({ children }: { children: unknown }) => h('div', null, children as never),
    Logo: () => null,
    Switch: () => null,
  };
});
vi.mock('./components/Select', () => ({ Select: () => null }));
vi.mock('./components/SettingsRows', async () => {
  const { createElement: h } = await import('react');
  return {
    Segmented: () => null,
    SettingRow: ({ children }: { children: unknown }) => h('div', null, children as never),
    SettingsGroup: ({ children }: { children: unknown }) => h('div', null, children as never),
  };
});
vi.mock('./components/LanguageSettings', () => ({ LanguageSettings: () => null }));
vi.mock('./components/SyncSettings', () => ({
  CloudSettings: () => null,
  NetworkSettings: () => null,
}));

import { SettingsDialog } from './components/Settings';

// wave122: wave121 uncertain (6) continued -- Settings blur-save inputs were
// named among the Enter surfaces never judged one by one. The general
// settings "your name" input blurs on plain Enter (blur persists the name
// via setPreferences) with no IME guard, unlike DraftInput/BulkEdit/
// Select/EmojiPicker/FormulaField, which treat isComposing and keyCode 229
// as IME-owned (shell/ime.ts). A composing Enter confirming a Chinese name
// blurred the field and persisted the half-composed name.
describe('wave122 settings name input IME keys', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;

  const mount = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SettingsDialog));
    });
    return document.querySelector<HTMLInputElement>(
      'input[aria-label="settings.general.yourName"]',
    )!;
  };

  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      input.focus();
      input.value = value;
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

  it('A1 composing Enter (isComposing) does not blur or persist the half-composed name', async () => {
    const input = await mount();
    await type(input, '张晓');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.setPreferences).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('张晓');
  });

  it('A2 IME-confirming Enter (keyCode 229) does not blur or persist the name', async () => {
    const input = await mount();
    await type(input, '李雷');
    await key(input, { key: 'Enter', keyCode: 229 });
    expect(spies.setPreferences).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('A3 composing Enter then plain Enter persists exactly once, with the final name', async () => {
    const input = await mount();
    await type(input, '韩梅梅');
    await key(input, { key: 'Enter', isComposing: true });
    expect(spies.setPreferences).not.toHaveBeenCalled();
    await key(input, { key: 'Enter' });
    expect(spies.setPreferences).toHaveBeenCalledTimes(1);
    expect(spies.setPreferences).toHaveBeenCalledWith({ name: '韩梅梅' });
  });

  it('B1 plain Enter still blurs and persists the trimmed name', async () => {
    const input = await mount();
    await type(input, '  Raymond  ');
    await key(input, { key: 'Enter' });
    expect(spies.setPreferences).toHaveBeenCalledTimes(1);
    expect(spies.setPreferences).toHaveBeenCalledWith({ name: 'Raymond' });
    expect(document.activeElement).not.toBe(input);
  });

  it('B2 a non-Enter key still does not blur or persist', async () => {
    const input = await mount();
    await type(input, 'Raymond');
    await key(input, { key: 'a' });
    expect(spies.setPreferences).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('B3 blur itself still persists the name', async () => {
    const input = await mount();
    await type(input, 'Raymond');
    await act(async () => {
      input.blur();
    });
    expect(spies.setPreferences).toHaveBeenCalledTimes(1);
    expect(spies.setPreferences).toHaveBeenCalledWith({ name: 'Raymond' });
  });
});
