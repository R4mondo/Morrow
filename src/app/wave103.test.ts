// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createVault = vi.fn();
const chooseVaultFolder = vi.fn();
const switchVault = vi.fn();
vi.mock('./vaults', () => ({
  createVault: (...args: unknown[]) => createVault(...args),
  chooseVaultFolder: (...args: unknown[]) => chooseVaultFolder(...args),
  switchVault: (...args: unknown[]) => switchVault(...args),
}));
vi.mock('./platform/desktop', () => ({
  canOpenFolders: true,
  desktop: {
    vault: {
      state: () =>
        Promise.resolve({
          recent: [
            { path: '/vaults/alpha', name: 'Alpha', exists: true },
            { path: '/vaults/gone', name: 'Gone', exists: false },
          ],
        }),
    },
  },
}));
vi.mock('./i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key, tp: (key: string) => key }),
}));
vi.mock('./components/primitives', () => ({ Logo: () => null }));

import { VaultChooser } from './components/VaultChooser';

// wave103: VaultChooser (zero hits in karpathy-wave ledgers before wave100
// listed it; only read since). Its three actions are async and unguarded:
// createVault creates a real folder on disk then switches/reloads,
// chooseVaultFolder opens a native picker, switchVault flushes and reloads.
// Elsewhere async submits carry a busy guard (EncryptDialog, SyncSettings),
// but here a double-click -- or clicking create then a recent vault -- runs
// two vault operations concurrently and races their reloads.
describe('wave103 vault chooser busy guard', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  let release: Array<() => void> = [];

  const pending = () =>
    new Promise<void>((resolve) => {
      release.push(resolve);
    });
  const settle = async () => {
    const waiting = release;
    release = [];
    await act(async () => {
      waiting.forEach((resolve) => resolve());
    });
  };

  const open = async (legacy = 0) => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(VaultChooser, { legacy }));
    });
  };
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.vault-chooser button')];
  const create = () => buttons()[0]!;
  const choose = () => buttons()[1]!;
  const recent = () => buttons()[2]!;
  const click = async (button: HTMLButtonElement) => {
    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
  };

  beforeEach(() => {
    release = [];
    createVault.mockReset().mockImplementation(pending);
    chooseVaultFolder.mockReset().mockImplementation(pending);
    switchVault.mockReset().mockImplementation(pending);
  });
  afterEach(async () => {
    await settle();
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('A1 double-clicking create while pending creates only one vault', async () => {
    await open();
    await click(create());
    await click(create());
    expect(createVault).toHaveBeenCalledTimes(1);
  });

  it('A2 while create is pending, open-folder and recent clicks do not start', async () => {
    await open();
    await click(create());
    await click(choose());
    await click(recent());
    expect(createVault).toHaveBeenCalledTimes(1);
    expect(chooseVaultFolder).not.toHaveBeenCalled();
    expect(switchVault).not.toHaveBeenCalled();
  });

  it('B1 after a failed create settles, the chooser works again', async () => {
    await open(2);
    await click(create());
    expect(createVault).toHaveBeenCalledWith({ copyLegacy: true });
    await settle();
    await click(create());
    expect(createVault).toHaveBeenCalledTimes(2);
  });

  it('B2 recent lists only existing vaults and switches with options', async () => {
    await open();
    expect(buttons()).toHaveLength(3);
    expect(document.body.textContent).not.toContain('Gone');
    await click(recent());
    expect(switchVault).toHaveBeenCalledWith('/vaults/alpha', { copyLegacy: false });
  });

  it('C1 while a recent switch is pending, create does not race it; after settle it can', async () => {
    await open();
    await click(recent());
    await click(recent());
    await click(create());
    expect(switchVault).toHaveBeenCalledTimes(1);
    expect(createVault).not.toHaveBeenCalled();
    await settle();
    await click(create());
    expect(createVault).toHaveBeenCalledTimes(1);
  });

  it('C2 unchecking legacy copy is honoured by the next create', async () => {
    await open(1);
    const checkbox = document.querySelector<HTMLInputElement>('.vault-legacy input')!;
    await act(async () => {
      checkbox.click();
    });
    await click(create());
    expect(createVault).toHaveBeenCalledWith({ copyLegacy: false });
  });
});
