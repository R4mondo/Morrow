// Patrol 1532 V1 (kimi26): vault switching is select() then a
// whole-page reload. Between the two, the old page's async
// continuations (assistant turn, disclosure append, save queues,
// calendar save) are still alive, and every vault IO call they make
// is a bare relative path the shell resolves against its current
// vault. Sealing IO before select makes those late calls refuse
// instead of landing wherever the shell now points; reload starts
// a fresh context with the gate open, and a failed select unseals.
// (Today the Rust select() only records the choice and open()
// flips the root at boot, so the window is defence in depth — the
// seal keeps it closed if that ever changes.)
import type { DesktopVaultApi } from './desktop';

let sealed = false;

export function sealVaultIo(): void {
  sealed = true;
}

export function unsealVaultIo(): void {
  sealed = false;
}

export function vaultIoSealed(): boolean {
  return sealed;
}

const refuse = (): never => {
  throw new Error('Vault is switching; refusing vault IO from the old session.');
};

// relative-path IO against the open vault; state/choose/select and
// friends name a vault explicitly and stay usable while sealed
const GATED = [
  'open',
  'close',
  'scan',
  'apply',
  'readText',
  'readBytes',
  'createFile',
  'replaceFile',
  'exists',
  'list',
  'reveal',
  'openFile',
  'openLink',
  'copyImage',
  'manifest',
  'syncIgnored',
  'identity',
  'rename',
  'readSynced',
  'writeSynced',
  'prepareCopy',
  'copyInto',
  'syncBase',
  'saveSyncBase',
] as const;

export function gatedVaultApi(api: DesktopVaultApi): DesktopVaultApi {
  const gated: Record<string, unknown> = { ...api };
  for (const name of GATED) {
    const original = (api as unknown as Record<string, unknown>)[name];
    if (typeof original !== 'function') continue;
    gated[name] = async (...args: unknown[]) => {
      if (sealed) refuse();
      return (original as (...a: unknown[]) => unknown).apply(api, args);
    };
  }
  return gated as unknown as DesktopVaultApi;
}
