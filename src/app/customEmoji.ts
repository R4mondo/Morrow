// pictures of your own used like emoji: as a page's icon, written emoji:name, and in the text as :name:,
// which other apps show as the words they are. kept in the vault in .morrow/emoji, one file each, named by
// the short name that calls it up, so they sync with the vault
import { useSyncExternalStore } from 'react';
import { desktop } from './platform/desktop';
import { recordedImport } from './platform/recordedSave';
import { vaultIoSealEpoch, vaultIoSealed } from './platform/vaultGate';

const FOLDER = '.morrow/emoji';
const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};
/** MIME type for an emoji file extension; prototype keys
 * (constructor, tostring…) are not types (patrol 1132) */
export function customEmojiType(ext: string): string | null {
  return Object.hasOwn(TYPES, ext) ? TYPES[ext]! : null;
}
export const MAX_EMOJI_BYTES = 1024 * 1024;
export const CUSTOM_PREFIX = 'emoji:';

export interface CustomEmoji {
  name: string;
  path: string;
  url: string;
}

let emoji: CustomEmoji[] = [];
let byName = new Map<string, CustomEmoji>();
// patrol 1312: content fingerprints of the published set, so an
// identical force reload does not republish (new object URLs, listener
// + editor redraw storm) while changed bytes still do
let fingerprints = new Map<string, string>();
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: (CustomEmoji & { fingerprint?: string })[]): void {
  fingerprints = new Map(next.map((item) => [item.path, item.fingerprint ?? '']));
  for (const item of emoji) if (!next.includes(item)) URL.revokeObjectURL(item.url);
  emoji = next.sort((a, b) => a.name.localeCompare(b.name));
  byName = new Map(next.map((item) => [item.name, item]));
  listeners.forEach((listener) => listener());
  // text showing :name: draws it again with its picture
  window.dispatchEvent(new Event('morrow:custom-emoji'));
}

// a short name as typed between colons: small letters, digits, - and _
export function emojiName(text: string): string {
  return text
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

// patrol 1252: a read refused by the vault IO seal (switch window)
// is not "file gone" — the load must abort unpublished and stay
// retryable, or a failed select + unseal leaves a partial set
// cached as the whole folder
const SEALED = Symbol('sealed');

async function read(
  path: string,
  size?: number,
): Promise<(CustomEmoji & { fingerprint: string }) | null | typeof SEALED> {
  // skip oversized files before reading them whole into memory
  if (size !== undefined && size > MAX_EMOJI_BYTES) return null;
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const type = customEmojiType(ext);
  const name = emojiName(path.split('/').pop() ?? '');
  if (!type || !name) return null;
  // patrol 1212: one unreadable file is skipped, never fatal to the
  // batch — Promise.all would otherwise drop every emoji
  // patrol 1342: capture the seal epoch before the read — if a seal
  // opened (and maybe already lifted) while this read was in
  // flight, its refusal is a switch window, not "file gone", and
  // the load must abort unpublished instead of caching a partial set
  const epoch = vaultIoSealEpoch();
  const bytes = await desktop?.vault
    ?.readBytes(path)
    .catch(() => (vaultIoSealed() || vaultIoSealEpoch() !== epoch ? SEALED : null));
  if (bytes === SEALED) return SEALED;
  // the add-entry cap must hold on load too: an honest size is
  // skipped before reading (above); a lying or racing size is read
  // then dropped here, so the cap holds either way (patrol 1152)
  if (!bytes || bytes.length === 0 || bytes.length > MAX_EMOJI_BYTES) return null;
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type }));
  // patrol 1342: length + FNV over every byte. The 1312 sampled
  // fingerprint (head/middle/tail) called a file "identical" when
  // only unsampled bytes changed, so a replaced picture never
  // republished. Files are capped at 1MB and already read whole;
  // the hash is one more linear pass over bytes in hand.
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return { name, path, url, fingerprint: `${bytes.length}:${hash >>> 0}` };
}

let loadGeneration = 0;

export function loadCustomEmoji(force = false): Promise<void> {
  // patrol 1312: while vault IO is sealed (switch window) a load does
  // no IO at all — plain load is called on every render, so retrying
  // list() per render is a refused-IO storm. Bump the generation so
  // a pre-seal in-flight load cannot publish the old vault's set, and
  // clear the cache so the first plain load after unseal retries.
  if (vaultIoSealed()) {
    loadGeneration++;
    loaded = null;
    return Promise.resolve();
  }
  if (force) loaded = null;
  // patrol 1212: a slower older load must never publish over a newer
  // one (removed emoji resurrecting, live URLs revoked)
  const generation = force ? ++loadGeneration : loadGeneration;
  loaded ??= (async () => {
    try {
      const files = (await desktop?.vault?.list(FOLDER)) ?? [];
      // patrol 1232: sort by path in code units before the cap, so
      // which files load — and which duplicate-name file wins — is
      // the same across restarts, list() enumeration orders and
      // locales (localeCompare collation varies by machine)
      const byPath = (a: { path: string }, b: { path: string }) => {
        const [x, y] = [a.path.toLowerCase(), b.path.toLowerCase()];
        if (x !== y) return x < y ? -1 : 1;
        return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      };
      // bounded batches (patrol 1152): 500 files at up to 1MB each
      // must not all be in flight — and in memory — at once
      // patrol 1252: files that can never publish (unsupported
      // type, empty name, known-oversized) must not consume cap
      // slots and push the dedupe winner past 500
      const eligible = files.filter((file) => {
        if (file.size !== undefined && (file.size === 0 || file.size > MAX_EMOJI_BYTES)) return false;
        const ext = file.path.split('.').pop()?.toLowerCase() ?? '';
        return customEmojiType(ext) !== null && emojiName(file.path.split('/').pop() ?? '') !== '';
      });
      const queue = [...eligible].sort(byPath).slice(0, 500);
      const items: ((CustomEmoji & { fingerprint: string }) | null | typeof SEALED)[] = [];
      for (let i = 0; i < queue.length; i += 16) {
        // patrol 1232: a superseded load stops reading instead of
        // walking the whole folder for a result nobody publishes
        if (generation !== loadGeneration) break;
        items.push(...(await Promise.all(queue.slice(i, i + 16).map((file) => read(file.path, file.size)))));
        // patrol 1312: sealed mid-load — stop walking the folder;
        // the abort below already discards this load
        if (items.includes(SEALED)) break;
      }
      if (generation !== loadGeneration || items.includes(SEALED)) {
        // patrol 1232: unpublished object URLs are revoked, not leaked
        for (const item of items) if (item && item !== SEALED) URL.revokeObjectURL(item.url);
        // patrol 1252: sealed mid-load — publish nothing, keep the
        // previous set, and let the next plain load retry
        if (generation === loadGeneration) loaded = null;
        return;
      }
      // patrol 1212: two files answering to one name (dup.png/dup.gif)
      // publish once — first by path, deterministic; the rest stay
      // taken names for addCustomEmoji via takenNames
      const seen = new Set<string>();
      const unique = items
        .filter((item): item is CustomEmoji & { fingerprint: string } => item !== null && item !== SEALED)
        .sort(byPath)
        .filter((item) => !seen.has(item.name) && seen.add(item.name));
      for (const item of items) {
        if (item && item !== SEALED && !unique.includes(item)) URL.revokeObjectURL(item.url);
      }
      // patrol 1312: identical set (same names, paths, bytes) — keep
      // the published URLs, skip listener/event republication
      const identical =
        unique.length === emoji.length &&
        unique.every(
          (item) => byName.get(item.name)?.path === item.path && fingerprints.get(item.path) === item.fingerprint,
        );
      if (identical) {
        for (const item of unique) URL.revokeObjectURL(item.url);
        return;
      }
      publish(unique);
    } catch {
      // patrol 1232: a failed load (vault locked/sealed, transient
      // IO) must not cache the failure forever — the next plain
      // load retries. A newer load's promise is never cleared.
      if (generation === loadGeneration) loaded = null;
    }
  })();
  return loaded;
}

export function useCustomEmoji(): CustomEmoji[] {
  void loadCustomEmoji();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => emoji,
  );
}

export function customEmoji(name: string): CustomEmoji | null {
  void loadCustomEmoji();
  return byName.get(name) ?? null;
}

export function customEmojiList(): CustomEmoji[] {
  return emoji;
}

// every short name the folder already answers to, including files the load could not
// show (unreadable, or past its cap): those names are taken all the same
async function takenNames(): Promise<Set<string>> {
  const taken = new Set(byName.keys());
  try {
    for (const file of (await desktop?.vault?.list(FOLDER)) ?? []) {
      const ext = file.path.split('.').pop()?.toLowerCase() ?? '';
      const name = customEmojiType(ext) ? emojiName(file.path.split('/').pop() ?? '') : '';
      if (name) taken.add(name);
    }
  } catch {
    // the loaded names still count
  }
  return taken;
}

// a picture added under a short name, a number after it when that name is taken
export async function addCustomEmoji(file: File, wanted?: string): Promise<CustomEmoji | null> {
  await loadCustomEmoji();
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  // patrol 1312: a declared type wins over the extension — HTML
  // renamed .svg must not enter the vault, an SVG renamed .png is
  // stored as svg. Extension is only the fallback when the browser
  // declares nothing (or a generic type).
  const declared = file.type.toLowerCase().split(';')[0]!.trim();
  const aliases: Record<string, string> = {
    'image/x-png': 'png',
    'image/pjpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/svg': 'svg',
  };
  const fromType =
    Object.entries(TYPES).find(([, type]) => type === declared)?.[0] ?? aliases[declared];
  const kind =
    fromType ?? (!declared || declared === 'application/octet-stream' ? (customEmojiType(ext) ? ext : undefined) : undefined);
  if (!kind || file.size === 0 || file.size > MAX_EMOJI_BYTES || !desktop?.vault) return null;
  const base = emojiName(wanted ?? file.name) || 'emoji';
  const data = await file.arrayBuffer();
  // patrol 1652: the picture enters the vault (.morrow/emoji, syncs
  // with it) — recorded like every other import entrance, counts
  // only, never the file name. No workspace session must not block
  // a decoration; a broken disclosure log fails closed.
  let stored: CustomEmoji | null = null;
  await recordedImport(
    'custom emoji import',
    async () => {
      stored = await storeCustomEmoji(base, kind, data);
      return stored ? '1 emoji image stored' : null;
    },
    { optionalLog: true },
  );
  return stored;
}

async function storeCustomEmoji(
  base: string,
  kind: string,
  data: ArrayBuffer,
): Promise<CustomEmoji | null> {
  if (!desktop?.vault) return null;
  const vault = desktop.vault;
  let taken = await takenNames();
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `_${n}`;
    // the number must fit inside the 32 the name is read back with, or the picture
    // lands under a name that truncates back onto the one it was numbered away from
    const name = `${base.slice(0, 32 - suffix.length)}${suffix}`;
    if (taken.has(name)) continue;
    try {
      await vault.createFile(`${FOLDER}/${name}.${kind}`, data);
    } catch (error) {
      // someone took the name between listing and creating: number past it, else fail
      taken = await takenNames();
      if (!taken.has(name)) throw error;
      continue;
    }
    await loadCustomEmoji(true);
    // created is created, even when the reload's cap leaves it out of the list
    const path = `${FOLDER}/${name}.${kind}`;
    return (
      byName.get(name) ?? {
        name,
        path,
        url: URL.createObjectURL(new Blob([data], { type: customEmojiType(kind) ?? undefined })),
      }
    );
  }
}

export async function removeCustomEmoji(name: string, path?: string): Promise<void> {
  // two files can answer to one name; the one picked is the one removed.
  // patrol 1232: since dedupe publishes only the winner, the picked
  // loser is not in the list — an explicit path inside the emoji
  // folder still deletes that file, never anything outside it
  const item = path ? emoji.find((entry) => entry.path === path) : byName.get(name);
  // patrol 1342 (1322 P2): the segment after the folder must be one
  // plain file name — bare '.'/'..'/empty, backslash forms, control
  // chars and trailing dot/space (Windows strips those, so '.. '
  // and '...' resolve upward) never reach a delete op
  const segment = path?.startsWith(`${FOLDER}/`) ? path.slice(FOLDER.length + 1) : '';
  const plainSegment =
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    ![...segment].some((ch) => {
      const code = ch.charCodeAt(0);
      return ch === '/' || ch === '\\' || code <= 0x1f || code === 0x7f;
    }) &&
    !/[. ]$/.test(segment);
  const target = item?.path ?? (plainSegment ? path : undefined);
  if (!target) return;
  await desktop?.vault?.apply([{ op: 'delete', path: target }]);
  await loadCustomEmoji(true);
}
