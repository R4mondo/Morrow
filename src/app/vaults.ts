import { commitEditors } from './editor/commits';
import { COPY_LEGACY_KEY } from './legacy';
import { desktop } from './platform/desktop';
import { sealVaultIo, unsealVaultIo } from './platform/vaultGate';
import { t } from './i18n';
import { toast } from './ui';
import { getSession } from './workspace';

// opens another folder: pending edits are saved, then the window starts over with the new vault
let switching = false;
export async function switchVault(dir: string, options: { copyLegacy?: boolean } = {}): Promise<boolean> {
  const vault = desktop?.vault;
  if (!vault || switching) return false;
  switching = true;
  try {
    // patrol 1532 V1: an assistant turn still running would keep
    // writing (tool proposals, disclosure lines) through the
    // select/reload window — stop it and let it settle first.
    // Dynamic import: chat pulls in half the app, and the first-run
    // vault chooser should not have to.
    await import('./assistant/chat')
      .then(({ stopTurnAndWait }) => stopTurnAndWait())
      .catch(() => {});
    try {
      // awaited: a pdf highlight commit finishes writing asynchronously,
      // and the reload below must not beat it to disk
      await commitEditors();
      await getSession().flush();
    } catch {
      // no workspace is open yet when choosing the first vault
    }
    // seal relative-path vault IO before select: anything the old
    // session still tries after this refuses instead of landing in
    // whichever vault the shell resolves against (vaultGate)
    sealVaultIo();
    const result = await vault.select(dir).catch((error: unknown) => {
      // patrol 1552 P2: an IPC-level reject must not leave the
      // seal stuck on a vault that never switched
      unsealVaultIo();
      throw error;
    });
    if (!result.ok) {
      unsealVaultIo();
      toast(result.error ?? t('toasts.folderCouldNotOpen'), { tone: 'error' });
      return false;
    }
    if (options.copyLegacy) sessionStorage.setItem(COPY_LEGACY_KEY, '1');
    window.location.reload();
    return true;
  } finally {
    switching = false;
  }
}

// asks for a folder. a phone first asks to be allowed to read files outside the app, and says so when it is not
export async function chooseFolder(): Promise<string | null> {
  try {
    return (await desktop?.vault?.choose()) ?? null;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { tone: 'error', durationMs: 8000 });
    return null;
  }
}

export async function chooseVaultFolder(options: { copyLegacy?: boolean } = {}): Promise<void> {
  const dir = await chooseFolder();
  if (dir) await switchVault(dir, options);
}

export async function createVault(options: { copyLegacy?: boolean } = {}): Promise<void> {
  const vault = desktop?.vault;
  if (!vault) return;
  try {
    await switchVault(await vault.createDefault(), options);
  } catch (error) {
    toast(
      t('toasts.folderCouldNotCreate', { error: error instanceof Error ? error.message : String(error) }),
      {
        tone: 'error',
      },
    );
  }
}
