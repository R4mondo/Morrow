// pulls changes from your other computers into this vault, the files then flow in like any other outside edit
import { foldersToTidy, planPull, rememberWithheld, withheldKey } from '../core/sync';
import { guardIncomingSyncFile, guardSyncDelete } from '../core/syncGate';
import { commitEditors } from './editor/commits';
import { desktop } from './platform/desktop';
import { sealVaultIo, unsealVaultIo } from './platform/vaultGate';
import type { SyncStatus } from './platform/desktop';
import { recordedImport } from './platform/recordedSave';
import { t, tp } from './i18n';
import { toast } from './ui';
import { getSession } from './workspace';

const AUTO_SYNC_MS = 90_000;
const AFTER_EDIT_MS = 12_000;

export interface SyncResult {
  ok: boolean;
  received: number;
  conflicts: number;
  // S4: files the classification gate kept from crossing, either way
  withheld: number;
  error?: string;
}

// S4: a withheld file keeps its old base, so every auto-sync would
// plan (and disclosure-record) the same refusal again. Remember the
// exact peer/path/hash refused; a changed hash is a new question.
const withheldSeen = new Set<string>();

function decodeText(base64: string): string | null {
  try {
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function encodeText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

let running: Promise<SyncResult> | null = null;
let runningKey: string | null = null;
let queued: { key: string; promise: Promise<SyncResult> } | null = null;

// one pull from one computer, then that computer is asked to pull from this one
// the last things that went wrong with sync on this device, for the diagnostics copied from settings
const log: string[] = [];
export function noteSyncProblem(message: string): void {
  log.push(`${new Date().toISOString()} ${message}`);
  if (log.length > 30) log.shift();
}

// what someone helping with a sync problem needs to know about this device, as text to paste
export async function syncDiagnostics(): Promise<string> {
  const status = await desktop?.sync?.status().catch(() => null);
  const lines = [
    `Morrow ${status?.version ?? '?'} on ${desktop?.platform ?? 'web'}`,
    `Sync: ${status?.enabled ? 'on' : 'off'}, name "${status?.name ?? ''}"`,
    `Listening on port ${status?.port ?? '?'} at ${(status?.addresses ?? []).join(', ') || 'no address found'}`,
    `Pairing: ${status?.pairingCode ? 'waiting for a code' : 'not pairing'}`,
    ...(status?.peers ?? []).map(
      (peer) =>
        `Paired: ${peer.name}, ${peer.online ? 'seen on the network' : 'not seen lately'}, version ${peer.version ?? '?'}, last sync ${peer.lastSync ? new Date(peer.lastSync).toISOString() : 'never'}`,
    ),
    ...(status?.waiting ?? []).map(
      (device) =>
        `Waiting to pair: ${device.name} at ${device.address}:${device.port}, version ${device.version ?? '?'}`,
    ),
    'Problems:',
    ...(log.length ? log : ['none']),
  ];
  return lines.join('\n');
}

export async function syncWith(
  peerId: string,
  options: { askBack?: boolean; retryWithheld?: boolean } = {},
): Promise<SyncResult> {
  const key = `${peerId}\0${options.askBack !== false}\0${options.retryWithheld === true}`;
  if (running) {
    // patrol 1732 P2: joining a running pull is only right for the
    // same ask. A manual retryWithheld (or another peer) arriving
    // during an auto-sync used to be silently dropped — the UI
    // reported completion while withheld files were never re-judged.
    // Queue it as a follow-up pull instead; identical queued asks join.
    if (runningKey === key) return running;
    if (queued?.key === key) return queued.promise;
    const followUp = running.then(() => {
      if (queued?.promise === followUp) queued = null;
      return syncWith(peerId, options);
    });
    queued = { key, promise: followUp };
    return followUp;
  }
  runningKey = key;
  running = pullFrom(peerId, options.askBack !== false, options.retryWithheld === true).finally(
    () => {
      running = null;
      runningKey = null;
    },
  );
  return running;
}

async function pullFrom(peerId: string, askBack: boolean, retryWithheld = false): Promise<SyncResult> {
  const sync = desktop?.sync;
  const vault = desktop?.vault;
  if (!sync || !vault) return { ok: false, received: 0, conflicts: 0, withheld: 0, error: t('toasts.syncNeedsDesktop') };
  try {
    const status = await sync.status();
    const here = await vault.identity();
    const hello = (await sync.request(peerId, { op: 'hello' })) as {
      vaultId: string | null;
      vaultName: string | null;
      name: string;
    };
    if (hello.vaultId !== here.id) {
      return {
        ok: false,
        received: 0,
        conflicts: 0,
        withheld: 0,
        error: hello.vaultId
          ? t('toasts.peerDifferentVault', { name: hello.name, vault: hello.vaultName ?? '' })
          : t('toasts.peerNoVault', { name: hello.name }),
      };
    }
    commitEditors();
    await getSession().flush();
    const local = await vault.manifest();
    const answer = (await sync.request(peerId, { op: 'manifest', vaultId: here.id })) as {
      manifest?: Record<string, string>;
      ignore?: string;
      error?: string;
    };
    if (!answer.manifest) throw new Error(answer.error ?? t('toasts.noFileList'));
    const remote = answer.manifest;
    const base = await vault.syncBase(peerId);
    const every = [...new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)])];
    const ignored = new Set(
      (await vault.syncIgnored?.(answer.ignore ?? '', every).catch(() => [] as string[])) ?? [],
    );
    const plan = planPull(local, remote, base, status.name, new Date(), ignored);
    const nextBase = { ...plan.base };
    let received = 0;
    let conflicts = 0;
    let withheld = 0;
    let deleted = 0;
    const removed: string[] = [];
    const seenKey = (path: string, hash: string) => withheldKey(peerId, path, hash);
    // a manual sync is the user asking again: withheld files are
    // re-judged (the gate still decides), auto-sync stays quiet
    const fresh = retryWithheld
      ? plan.actions
      : plan.actions.filter((action) => !withheldSeen.has(seenKey(action.path, action.hash)));
    withheld = plan.actions.length - fresh.length;
    const fetchFile = async (path: string) => {
      const file = (await sync.request(peerId, { op: 'get', vaultId: here.id, path })) as {
        data?: string | null;
        withheld?: boolean;
      };
      return file;
    };
    const apply = async (): Promise<string | null> => {
      for (const action of fresh) {
        const refuse = () => {
          withheld++;
          rememberWithheld(withheldSeen, seenKey(action.path, action.hash));
          restore(nextBase, base, action.path);
        };
        if (action.kind === 'delete') {
          // S4: a peer deletion never deletes a local encrypted/L3 page
          const ours =
            local[action.path] === undefined ? null : await vault.readSynced(action.path);
          const localText = ours === null ? null : decodeText(ours);
          // C3: exists-but-unreadable must not read as "nothing here"
          if (!guardSyncDelete(action.path, localText, local[action.path] !== undefined)) {
            refuse();
            continue;
          }
          const results = (await vault.apply([{ op: 'remove', path: action.path }])) as Array<{
            ok: boolean;
          }>;
          if (!results[0]?.ok) restore(nextBase, base, action.path);
          else {
            removed.push(action.path);
            deleted++;
          }
          continue;
        }
        const file = await fetchFile(action.from ?? action.path);
        if (file.data == null) {
          // the peer's classification gate withheld it, or it vanished
          if (file.withheld) refuse();
          else restore(nextBase, base, action.path);
          continue;
        }
        let data = file.data;
        if (!action.path.toLowerCase().endsWith('.md')) {
          // C3: non-page files are gated by kind before any write —
          // canvas/attachment/bookkeeping overwrites never land
          if (guardIncomingSyncFile(action.path, '', null).action === 'withhold') {
            refuse();
            continue;
          }
        } else {
          // S4: stamps are gated on the bytes before anything is
          // written — downgrades quarantine on disk, plaintext never
          // replaces ciphertext, synthetic/claim never copy
          const incoming = decodeText(data);
          const ours =
            local[action.path] === undefined ? null : await vault.readSynced(action.path);
          const localText = ours === null ? null : decodeText(ours);
          if (incoming === null || (local[action.path] !== undefined && localText === null)) {
            refuse();
            continue;
          }
          const gated = guardIncomingSyncFile(action.path, incoming, localText);
          if (gated.action === 'withhold') {
            refuse();
            continue;
          }
          data = encodeText(gated.text);
        }
        if (action.kind === 'conflict') {
          // our version keeps living under a conflict name before theirs takes the file's name
          const ours = await vault.readSynced(action.path);
          if (ours === null || !(await vault.writeSynced(action.copy, ours, null)).ok) {
            restore(nextBase, base, action.path);
            continue;
          }
          conflicts++;
        }
        const written = await vault.writeSynced(action.path, data, local[action.path] ?? null);
        if (written.ok) received++;
        // changed here while syncing, the next sync sorts it out
        else restore(nextBase, base, action.path);
      }
      return fresh.length
        ? `${received} received, ${deleted} deleted, ${conflicts} conflicts, ${withheld} withheld by classification gate`
        : null;
    };
    // S4: what crosses between computers is disclosure-recorded like
    // any other import — intent first, counts only, log broken means
    // nothing is fetched or written
    if (fresh.length) await recordedImport('LAN sync pull', apply);
    if (withheld > 0)
      noteSyncProblem(
        `${withheld} file(s) withheld by the classification gate during sync with ${hello.name}`,
      );
    // folders left empty go too, a folder that still holds something stays
    const tidy = foldersToTidy(removed);
    if (tidy.length) await vault.apply(tidy.map((path) => ({ op: 'rmdir', path }))).catch(() => undefined);
    await vault.saveSyncBase(peerId, nextBase);
    await sync.mark(peerId);
    if (askBack) await sync.request(peerId, { op: 'pull' }).catch(() => undefined);
    return { ok: true, received, conflicts, withheld };
  } catch (error) {
    return {
      ok: false,
      received: 0,
      conflicts: 0,
      withheld: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function restore(next: Record<string, string>, base: Record<string, string>, path: string): void {
  if (base[path] === undefined) delete next[path];
  else next[path] = base[path]!;
}

export async function syncAll(quiet = true): Promise<void> {
  const sync = desktop?.sync;
  if (!sync) return;
  let status: SyncStatus;
  try {
    status = await sync.status();
  } catch {
    return;
  }
  if (!status.enabled) return;
  for (const peer of status.peers.filter((item) => item.online || item.reachable)) {
    const result = await syncWith(peer.id);
    if (!result.ok && !quiet)
      toast(t('toasts.syncFailed', { name: peer.name, error: result.error ?? '' }), { tone: 'error' });
    else if (result.conflicts > 0)
      toast(tp('toasts.syncConflicts', result.conflicts), { durationMs: 12_000 });
  }
}

// syncs every so often, soon after edits, and whenever another computer says it has changes
export function startAutoSync(): () => void {
  const sync = desktop?.sync;
  if (!sync) return () => {};
  const interval = setInterval(() => void syncAll(), AUTO_SYNC_MS);
  let soon: ReturnType<typeof setTimeout> | null = null;
  const stopSaves = getSession().queue.subscribe(() => {
    if (getSession().queue.status.state !== 'saved') return;
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => void syncAll(), AFTER_EDIT_MS);
  });
  const stopEvents = sync.onEvent((event) => {
    if (event.type === 'pull-requested') void syncWith(event.peerId, { askBack: false });
    if (event.type === 'paired') toast(t('toasts.pairedWith', { name: event.name }));
  });
  const first = setTimeout(() => void syncAll(), 5000);
  return () => {
    clearInterval(interval);
    clearTimeout(first);
    if (soon) clearTimeout(soon);
    stopSaves();
    stopEvents();
  };
}

// makes a chosen empty folder a copy of the vault open on another computer, then opens it
export async function copyVaultFrom(peerId: string, dir: string): Promise<{ ok: boolean; error?: string }> {
  const sync = desktop?.sync;
  const vault = desktop?.vault;
  if (!sync || !vault) return { ok: false, error: t('toasts.syncNeedsDesktop') };
  const hello = (await sync.request(peerId, { op: 'hello' })) as { vaultId: string | null; name: string };
  if (!hello.vaultId) return { ok: false, error: t('toasts.peerNoVault', { name: hello.name }) };
  const prepared = await vault.prepareCopy(dir, hello.vaultId);
  if (!prepared.ok) return prepared;
  // patrol 1552 P2: the other select+reload point gets the same
  // guard as switchVault — stop the turn, flush, seal IO before
  // select, unseal if the switch does not happen
  await import('./assistant/chat')
    .then(({ stopTurnAndWait }) => stopTurnAndWait())
    .catch(() => {});
  try {
    await commitEditors();
    await getSession().flush();
  } catch {
    // no workspace open yet
  }
  sessionStorage.setItem('morrow.syncAfterOpen', peerId);
  sealVaultIo();
  const selected = await vault.select(dir).catch((error: unknown) => {
    unsealVaultIo();
    throw error;
  });
  if (!selected.ok) {
    unsealVaultIo();
    return { ok: false, error: selected.error ?? t('toasts.folderNotOpened') };
  }
  window.location.reload();
  return { ok: true };
}
