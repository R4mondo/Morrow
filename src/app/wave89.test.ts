// @vitest-environment happy-dom
// wave89: the update state machine in updates.ts (never attacked before;
// grep of all 86 karpathy-wave ledgers shows zero hits for "updates").
// Encoded promise: nothing is installed until the person says so, and the
// Settings row disables its install button while installing. But the
// offer toast stays live for 15s beside Settings, so install can be
// asked twice (Settings first, then the toast), and a check already in
// flight can land after an install started from the toast. Neither the
// frontend nor the Rust update_install has an in-flight guard: two
// installs download the same asset and race the same temp installer /
// .AppImage.update path, and a late check result overwrites the
// installing state, re-enabling the install button mid-download.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateInfo } from './platform/desktop';
import type * as UpdatesModule from './updates';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type CheckResult = { ok: true; update: UpdateInfo | null } | { ok: false; error: string };
type InstallResult = { ok: true } | { ok: false; error: string };

const bridge = vi.hoisted(() => ({
  checkCalls: 0,
  installCalls: 0,
  checkImpl: null as null | (() => Promise<CheckResult>),
  installImpl: null as null | (() => Promise<InstallResult>),
  progress: new Set<(share: number) => void>(),
  toasts: [] as Array<{ message: string; action?: { label: string; run: () => void } }>,
  opened: [] as string[],
  checkUpdates: true,
}));

vi.mock('./platform/desktop', () => ({
  desktop: {
    updates: {
      check: () => {
        bridge.checkCalls += 1;
        return bridge.checkImpl!();
      },
      install: () => {
        bridge.installCalls += 1;
        return bridge.installImpl!();
      },
      onProgress: (listener: (share: number) => void) => {
        bridge.progress.add(listener);
        return () => bridge.progress.delete(listener);
      },
    },
  },
}));
vi.mock('./editor/EditorMenus', () => ({
  openHref: (href: string) => bridge.opened.push(href),
}));
vi.mock('./platform/preferences', () => ({
  getPreferences: () => ({ checkUpdates: bridge.checkUpdates }),
}));
vi.mock('./ui', () => ({
  toast: (message: string, options?: { action?: { label: string; run: () => void } }) =>
    bridge.toasts.push({ message, action: options?.action }),
}));
vi.mock('./i18n', () => ({
  t: (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${Object.values(vars).join(',')}` : key,
}));

const update = (version: string, installable = true): UpdateInfo => ({
  version,
  notes: '',
  url: `https://example.invalid/releases/${version}`,
  installable,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

let updates: typeof UpdatesModule;
let seen: UpdatesModule.UpdateState;
let root: Root;

beforeEach(async () => {
  bridge.checkCalls = 0;
  bridge.installCalls = 0;
  bridge.checkImpl = null;
  bridge.installImpl = null;
  bridge.progress.clear();
  bridge.toasts = [];
  bridge.opened = [];
  bridge.checkUpdates = true;
  vi.resetModules();
  updates = await import('./updates');
  seen = { kind: 'idle' };
  const host = document.createElement('div');
  root = createRoot(host);
  const Probe = () => {
    seen = updates.useUpdateState();
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('wave89 update install/check reentrancy', () => {
  it('A1 asking to install twice starts one download', async () => {
    const install = deferred<InstallResult>();
    bridge.installImpl = () => install.promise;
    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = updates.installUpdate(update('2.5.0'));
      second = updates.installUpdate(update('2.5.0'));
    });
    expect(seen.kind).toBe('installing');
    expect(bridge.installCalls).toBe(1);
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await Promise.all([first, second]);
    });
  });

  it('A2 a check landing after install started does not overwrite installing', async () => {
    const check = deferred<CheckResult>();
    const install = deferred<InstallResult>();
    bridge.checkImpl = () => check.promise;
    bridge.installImpl = () => install.promise;
    let checking!: Promise<UpdateInfo | null>;
    let installing!: Promise<void>;
    await act(async () => {
      checking = updates.checkForUpdate();
      installing = updates.installUpdate(update('2.5.0'));
    });
    expect(seen.kind).toBe('installing');
    let returned: UpdateInfo | null = update('sentinel');
    await act(async () => {
      check.resolve({ ok: true, update: update('2.6.0') });
      returned = await checking;
    });
    expect(seen).toMatchObject({ kind: 'installing', update: { version: '2.5.0' } });
    // no fresh offer while a download is already running
    expect(returned).toBeNull();
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await installing;
    });
  });

  it('A3 a failed check landing after install started does not overwrite installing', async () => {
    const check = deferred<CheckResult>();
    const install = deferred<InstallResult>();
    bridge.checkImpl = () => check.promise;
    bridge.installImpl = () => install.promise;
    let checking!: Promise<UpdateInfo | null>;
    let installing!: Promise<void>;
    await act(async () => {
      checking = updates.checkForUpdate();
      installing = updates.installUpdate(update('2.5.0'));
    });
    await act(async () => {
      check.resolve({ ok: false, error: 'could not reach github' });
      await checking;
    });
    expect(seen).toMatchObject({ kind: 'installing', update: { version: '2.5.0' } });
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await installing;
    });
  });

  it('B1 a plain check reports the update and a second check while checking is one call', async () => {
    const check = deferred<CheckResult>();
    bridge.checkImpl = () => check.promise;
    let first!: Promise<UpdateInfo | null>;
    let second!: Promise<UpdateInfo | null>;
    await act(async () => {
      first = updates.checkForUpdate();
      second = updates.checkForUpdate();
    });
    expect(bridge.checkCalls).toBe(1);
    await act(async () => {
      check.resolve({ ok: true, update: update('2.5.0') });
      expect(await first).toMatchObject({ version: '2.5.0' });
      expect(await second).toBeNull();
    });
    expect(seen).toMatchObject({ kind: 'available', update: { version: '2.5.0' } });
  });

  it('B2 a failed install keeps the update for a retry, and the retry runs', async () => {
    bridge.installImpl = async () => ({ ok: false, error: 'offline' });
    await act(async () => updates.installUpdate(update('2.5.0')));
    expect(seen).toMatchObject({
      kind: 'error',
      message: 'offline',
      update: { version: '2.5.0' },
    });
    await act(async () => updates.installUpdate(update('2.5.0')));
    expect(bridge.installCalls).toBe(2);
  });

  it('B3 a non-installable update opens the release page and downloads nothing', async () => {
    bridge.installImpl = async () => ({ ok: true });
    await act(async () => updates.installUpdate(update('2.5.0', false)));
    expect(bridge.opened).toEqual(['https://example.invalid/releases/2.5.0']);
    expect(bridge.installCalls).toBe(0);
    expect(seen.kind).toBe('idle');
  });

  it('C1 install fails while a check is in flight, then the check lands as available', async () => {
    const check = deferred<CheckResult>();
    bridge.checkImpl = () => check.promise;
    bridge.installImpl = async () => ({ ok: false, error: 'offline' });
    let checking!: Promise<UpdateInfo | null>;
    await act(async () => {
      checking = updates.checkForUpdate();
      await updates.installUpdate(update('2.5.0'));
    });
    expect(seen.kind).toBe('error');
    await act(async () => {
      check.resolve({ ok: true, update: update('2.5.0') });
      await checking;
    });
    expect(seen).toMatchObject({ kind: 'available', update: { version: '2.5.0' } });
  });

  it('C2 progress moves the share, and a late progress event after failure resurrects nothing', async () => {
    const install = deferred<InstallResult>();
    bridge.installImpl = () => install.promise;
    let installing!: Promise<void>;
    await act(async () => {
      installing = updates.installUpdate(update('2.5.0'));
    });
    const listeners = [...bridge.progress];
    expect(listeners).toHaveLength(1);
    await act(async () => listeners[0]!(0.4));
    expect(seen).toMatchObject({ kind: 'installing', share: 0.4 });
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await installing;
    });
    expect(seen.kind).toBe('error');
    await act(async () => listeners[0]!(0.9));
    expect(seen.kind).toBe('error');
  });

  it('C3 a second install ask for a newer version is also refused mid-download', async () => {
    const install = deferred<InstallResult>();
    bridge.installImpl = () => install.promise;
    let installing!: Promise<void>;
    await act(async () => {
      installing = updates.installUpdate(update('2.5.0'));
      await updates.installUpdate(update('2.6.0'));
    });
    expect(bridge.installCalls).toBe(1);
    expect(seen).toMatchObject({ kind: 'installing', update: { version: '2.5.0' } });
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await installing;
    });
  });

  it('C4 checking while installing asks github nothing', async () => {
    const install = deferred<InstallResult>();
    bridge.installImpl = () => install.promise;
    bridge.checkImpl = async () => ({ ok: true, update: update('2.6.0') });
    let installing!: Promise<void>;
    await act(async () => {
      installing = updates.installUpdate(update('2.5.0'));
      expect(await updates.checkForUpdate()).toBeNull();
    });
    expect(bridge.checkCalls).toBe(0);
    expect(seen.kind).toBe('installing');
    await act(async () => {
      install.resolve({ ok: false, error: 'offline' });
      await installing;
    });
  });

  it('C5 automatic checks mention a version once, and stay silent when turned off', async () => {
    vi.useFakeTimers();
    bridge.checkImpl = async () => ({ ok: true, update: update('2.5.0') });
    const stop = updates.startUpdateChecks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(bridge.toasts).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    });
    expect(bridge.checkCalls).toBe(2);
    expect(bridge.toasts).toHaveLength(1);
    stop();

    bridge.checkUpdates = false;
    const stopOff = updates.startUpdateChecks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000 + 24 * 60 * 60 * 1000);
    });
    expect(bridge.checkCalls).toBe(2);
    stopOff();
  });
});
