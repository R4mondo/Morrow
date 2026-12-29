import { canvasFromDoc } from './canvas';
import { fileIdsInProperties, fileValuesOf, mapPropertyFileIds } from './database';
import { cloneDoc, dropMissingFileRefs, fileIdsInDoc, isRecord } from './doc';
import { findDailyNote, findJournal } from './daily';
import { mimeType, readImportedFile } from './importer';
import { refreshLinkLabels } from './links';
import { MAX_MARKDOWN_INPUT } from './markdown/parse';
import { pageToMarkdown } from './markdown/serialize';
import { displayTitle, isGradientCover, MAX_TREE_DEPTH, newPageMeta, SCHEMA_VERSION } from './model';
import type { DocNode, FileId, FileMeta, PageId, PageMeta, Snapshot, WorkspaceState } from './model';
import { readWorkspace } from './migrations';
import { errorMessage, fail, ok } from './result';
import type { Result } from './result';
import { pageIdByTitle } from './search';
import { childrenOf, visibleTitleOf } from './tree';
import { readPageText } from './vault/pageFile';
import { pathKey, safeFileName } from './vault/paths';

export const BACKUP_FORMAT = 'morrow-backup';

// patrol 1012: exports had no aggregate budget — a whole-vault zip,
// site, backup (base64, ~4/3 the bytes) or single-page html built the
// entire payload in memory however large the vault. One cap, the same
// 500 MB the import side already enforces; callers check sizes before
// loading bytes, and zip assembly re-checks actual entry bytes.
export const MAX_EXPORT_TOTAL_BYTES = 500 * 1024 * 1024;

/** true only when every size is a real non-negative number and the sum fits */
export function exportTotalWithinBudget(
  sizes: Iterable<number>,
  cap: number = MAX_EXPORT_TOTAL_BYTES,
): boolean {
  let total = 0;
  for (const size of sizes) {
    if (!Number.isFinite(size) || size < 0) return false;
    total += size;
    if (total > cap) return false;
  }
  return true;
}

export interface BackupFile extends FileMeta {
  // base64 encoded bytes
  data: string;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  pages: PageMeta[];
  docs: Record<PageId, DocNode>;
  files: BackupFile[];
}

export interface ParsedBackup {
  pages: PageMeta[];
  docs: Record<PageId, DocNode>;
  files: BackupFile[];
  problems: string[];
}

export interface InsertPlan {
  pages: PageMeta[];
  docs: Record<PageId, DocNode>;
  skipped: number;
  problems: string[];
}

export function createBackup(
  state: WorkspaceState,
  now: Date,
  files: BackupFile[] = [],
  unreadable: ReadonlySet<PageId> = new Set(),
): Backup {
  // encrypted pages are left out, their encrypted files in the vault are their backup.
  // wave27: a doc whose page is not carried (encrypted, or deleted
  // with its doc left behind) is not carried either — it was plaintext
  // of a page the backup claims to leave out.
  // wave46: unreadable pages are left out too, as their notice
  // promises — corrupted in-session the retained doc is stale
  // plaintext, unreadable at load only an empty shell shipped.
  const pages = Object.values(state.pages).filter(
    (page) => !page.encrypted && !unreadable.has(page.id),
  );
  const carried = new Set(pages.map((page) => page.id));
  return {
    format: BACKUP_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    pages,
    docs: Object.fromEntries(Object.entries(state.docs).filter(([id]) => carried.has(id))),
    files,
  };
}

// every file referenced by any page, including pages in the trash
// the files pages use: images and attachments in them, their covers, and pictures placed on a canvas
export function referencedFileIds(state: WorkspaceState): Set<FileId> {
  const ids = collectFileIds(state, () => true);
  // a doc left behind by a deleted page still counts as using its
  // files here: garbage collection must not delete what it names
  for (const [id, doc] of Object.entries(state.docs))
    if (!state.pages[id]) for (const fileId of fileIdsInDoc(doc)) ids.add(fileId);
  return ids;
}

// wave27: the files a backup may carry are the files of the pages it
// carries. referencedFileIds counts encrypted pages too (right for
// garbage collection), so backup used to ship an encrypted page's
// cover and attachment bytes in plaintext beside a page list that
// excluded it, plus snapshot files of encrypted/deleted pages that
// restore never brings back. A file shared with a carried page stays.
export function backupFileIds(
  state: WorkspaceState,
  // kept for call-site compatibility; snapshots are no longer read
  _snapshots: Snapshot[] = [],
  unreadable: ReadonlySet<PageId> = new Set(),
): Set<FileId> {
  // wave46: an unreadable page is not carried, so neither are files
  // only it names; a file shared with a carried page stays, same as
  // the encrypted rule.
  // B4 (2026-12-21): a backup carries no snapshots, so version-only
  // attachment bytes are not carried either — deleted content does
  // not ride the backup for a restore that cannot use it.
  const carried = collectFileIds(state, (page) => !page.encrypted && !unreadable.has(page.id));
  // S5: a file an encrypted page references never rides the backup,
  // even when a plain page copied the attachment node — while the
  // page is unlocked getFile would decrypt the blob into the
  // backup in plaintext. (A locked page's doc is absent here, but
  // then getFile cannot decrypt either.) A legacy plaintext file
  // shared with an encrypted page is held back the same way until
  // unlock migration separates the references.
  for (const id of collectFileIds(state, (page) => page.encrypted)) carried.delete(id);
  return carried;
}

// wave28: every file a page version holds — its doc's references and
// the cover it recorded. Garbage collection counted only the doc, so
// a cover a version could restore was listed unused and removable,
// and deleting the page forever never collected it once the cover had
// changed (the history goes with the page, the file stayed behind).
// wave29: and the files its recorded properties name. Which
// properties were files is read from the version's own record when it
// has one (the parent database may since have retyped the property),
// else from the parent database's current definition in state.
export function snapshotFileIds(snapshots: Snapshot[], state?: WorkspaceState): Set<FileId> {
  const ids = new Set<FileId>();
  for (const snapshot of snapshots) {
    for (const id of fileIdsInDoc(snapshot.doc)) ids.add(id);
    if (snapshot.cover && !isGradientCover(snapshot.cover)) ids.add(snapshot.cover);
    if (snapshot.fileProperties !== undefined)
      for (const id of fileValuesOf(snapshot.properties, snapshot.fileProperties)) ids.add(id);
    else if (state && snapshot.properties) {
      const page = state.pages[snapshot.pageId];
      const parent = page?.parentId ? state.pages[page.parentId] : undefined;
      if (parent?.kind === 'database' && parent.database)
        for (const id of fileIdsInProperties(parent.database, snapshot.properties)) ids.add(id);
    }
  }
  return ids;
}

// wave27: every file the given pages hold — body, canvas cards and
// cover. Delete-forever collected only body files, so a cover-only
// picture survived the page it belonged to, indefinitely.
export function fileIdsOfPages(state: WorkspaceState, ids: PageId[]): Set<FileId> {
  const wanted = new Set(ids);
  return collectFileIds(state, (page) => wanted.has(page.id));
}

function pageFileIds(state: WorkspaceState, page: PageMeta): Set<FileId> {
  const ids = new Set<FileId>();
  const doc = state.docs[page.id];
  if (doc) {
    for (const id of fileIdsInDoc(doc)) ids.add(id);
    const canvas = canvasFromDoc(doc);
    for (const node of canvas.nodes) if (node.type === 'file') ids.add(node.file);
    for (const item of canvas.keptNodes ?? [])
      if (
        item !== null &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'file' &&
        typeof (item as { file?: unknown }).file === 'string'
      )
        ids.add((item as { file: string }).file);
  }
  if (page.cover && !isGradientCover(page.cover)) ids.add(page.cover);
  // wave29: a row's files property values, by the parent database's
  // definition — the one reference shape doc and cover never named
  const parent = page.parentId ? state.pages[page.parentId] : undefined;
  if (parent?.kind === 'database' && parent.database)
    for (const id of fileIdsInProperties(parent.database, page.properties)) ids.add(id);
  return ids;
}

function collectFileIds(state: WorkspaceState, include: (page: PageMeta) => boolean): Set<FileId> {
  const ids = new Set<FileId>();
  for (const page of Object.values(state.pages)) {
    if (!include(page)) continue;
    for (const id of pageFileIds(state, page)) ids.add(id);
  }
  return ids;
}

// slice3 (kimi26): the one file-use index every surface reads — GC,
// FilesView, the cover picker. Before it, each computed its own set:
// cleanup deleted a locked page's body attachments (its doc is not in
// memory, so nothing named them), FilesView showed every file's name
// and thumbnail with no encrypted filter, and its usedBy ignored the
// trash and page versions so those files looked deletable there.
// - used: every file any page (trash included), page version or
//   orphan doc names. Nothing in it is ever a cleanup candidate.
// - knownOpen: files a readable, unencrypted page or its versions
//   name — the only files a listing may show by name or picture. A
//   file shared with such a page is already known through it.
// - unknown: a locked encrypted or unreadable page exists, so an
//   unattributed file might be its attachment. Cleanup pauses and
//   unattributed files are concealed until it can be read again.
// S5: an encrypted page's attachment bytes are encrypted blobs
// under opaque names; concealment covers the rest (legacy plaintext
// not yet migrated, shared originals), fail-closed.
export interface FileUseIndex {
  used: Set<FileId>;
  knownOpen: Set<FileId>;
  unknown: boolean;
  // readable unencrypted pages naming each file, trash included;
  // encrypted/unreadable pages are never named as a file's user
  usedBy: Map<FileId, PageMeta[]>;
}

export function fileUseIndex(
  state: WorkspaceState,
  snapshots: Snapshot[] = [],
  unreadable: ReadonlySet<PageId> = new Set(),
): FileUseIndex {
  const open = (page: PageMeta) => !page.encrypted && !unreadable.has(page.id);
  const used = referencedFileIds(state);
  for (const id of snapshotFileIds(snapshots, state)) used.add(id);
  const knownOpen = collectFileIds(state, open);
  for (const snapshot of snapshots) {
    const page = state.pages[snapshot.pageId];
    if (page && open(page)) for (const id of snapshotFileIds([snapshot], state)) knownOpen.add(id);
  }
  // an orphan doc is plaintext already in memory naming its files;
  // showing them leaks nothing the doc itself does not, and `used`
  // still keeps them out of cleanup
  for (const [id, doc] of Object.entries(state.docs))
    if (!state.pages[id]) for (const fileId of fileIdsInDoc(doc)) knownOpen.add(fileId);
  const usedBy = new Map<FileId, PageMeta[]>();
  for (const page of Object.values(state.pages)) {
    if (!open(page)) continue;
    for (const id of pageFileIds(state, page)) usedBy.set(id, [...(usedBy.get(id) ?? []), page]);
  }
  const unknown = Object.values(state.pages).some(
    (page) => unreadable.has(page.id) || (page.encrypted && !state.docs[page.id]),
  );
  return { used, knownOpen, unknown, usedBy };
}

// a file no readable page names is concealed when something sealed
// might own it: it is used only by encrypted/unreadable pages or
// their versions, or a locked/unreadable page makes every
// unattributed file suspect. Concealed means no name, thumbnail,
// open, reveal or delete in any listing.
export function isConcealedFile(index: FileUseIndex, id: FileId): boolean {
  return !index.knownOpen.has(id) && (index.used.has(id) || index.unknown);
}

// cleanup candidates: named by nothing, and only while every page
// can be read — otherwise "named by nothing" may just mean locked
export function unusedFileIds(index: FileUseIndex, ids: Iterable<FileId>): FileId[] {
  if (index.unknown) return [];
  return [...ids].filter((id) => !index.used.has(id));
}

export interface BackupLimits {
  maxTextChars?: number;
  maxPages?: number;
  maxFiles?: number;
  maxDecodedBytes?: number;
}

// wave7: a backup is untrusted input — cap the text, the page/file
// counts, and the total base64-decoded attachment bytes before any
// of it is materialised (a small JSON can carry gigabytes of base64
// only by being gigabytes itself, but counts/decoded totals are the
// cheap, explicit budget the restore path then works within)
export function parseBackup(text: string, limits: BackupLimits = {}): Result<ParsedBackup> {
  const maxText = limits.maxTextChars ?? 512 * 1024 * 1024;
  const maxPages = limits.maxPages ?? 100_000;
  const maxFiles = limits.maxFiles ?? 20_000;
  const maxDecoded = limits.maxDecodedBytes ?? 500 * 1024 * 1024;
  if (text.length > maxText) return fail('This backup is too large to restore (size limit).');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return fail(`This file is not valid JSON (${errorMessage(error)}).`);
  }
  if (!isRecord(data) || data.format !== BACKUP_FORMAT) return fail('This file is not a Morrow backup.');
  if (!Array.isArray(data.pages) || !isRecord(data.docs)) return fail('The backup is incomplete.');
  if (data.pages.length > maxPages || Object.keys(data.docs).length > maxPages)
    return fail('This backup is too large to restore (page limit).');
  if (Array.isArray(data.files)) {
    if (data.files.length > maxFiles) return fail('This backup is too large to restore (file limit).');
    let decoded = 0;
    for (const raw of data.files) {
      if (isRecord(raw) && typeof raw.data === 'string') decoded += Math.floor((raw.data.length * 3) / 4);
      if (decoded > maxDecoded) return fail('This backup is too large to restore (attachment size limit).');
    }
  }
  const loaded = readWorkspace(Number(data.schemaVersion), { pages: data.pages, docs: data.docs });
  if (!loaded.ok) return loaded;
  const files: BackupFile[] = [];
  const problems = [...loaded.value.problems];
  const seenFileIds = new Set<string>();
  for (const raw of Array.isArray(data.files) ? data.files : []) {
    const file = readBackupFile(raw);
    if (!file) {
      problems.push('An attachment in the backup could not be read and was skipped.');
    } else if (seenFileIds.has(file.id)) {
      // wave11: a second attachment under one id used to vanish (or
      // overwrite) silently; keep the first and say so
      problems.push('A duplicate attachment id in the backup was skipped.');
    } else {
      seenFileIds.add(file.id);
      files.push(file);
    }
  }
  return ok({ pages: loaded.value.pages, docs: loaded.value.docs, files, problems });
}

function readBackupFile(raw: unknown): BackupFile | null {
  // wave15: a vault file's id is its vault path (attachments/exhibit.pdf),
  // which the old id alphabet rejected — every attachment in a vault
  // backup was skipped on restore. Accept a safe relative path (the
  // cover rule), never a scheme, traversal or absolute path.
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    raw.id.length > 500 ||
    /^[a-z][a-z0-9+.-]*:/i.test(raw.id) ||
    raw.id.startsWith('/') ||
    raw.id.includes('\\') ||
    raw.id.split('/').includes('..') ||
    [...raw.id].some((char) => char.charCodeAt(0) < 32)
  )
    return null;
  if (typeof raw.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw.data)) return null;
  const name = typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 255) : 'file';
  // patrol definite 10: size/type are recomputed from the actual
  // bytes and name — a backup cannot claim text/html for a .png or a
  // size the bytes do not have
  const padding = raw.data.endsWith('==') ? 2 : raw.data.endsWith('=') ? 1 : 0;
  return {
    id: raw.id,
    name,
    type: mimeType(name),
    size: Math.max(0, Math.floor((raw.data.length * 3) / 4) - padding),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    data: raw.data,
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface BackupFilePlan {
  // files to store; freshId ones must be stored under a new id so the
  // file already holding their id here is never overwritten
  store: Array<{ file: BackupFile; freshId: boolean }>;
  identical: number;
  conflicts: number;
  // ids whose backup bytes are not what this workspace already holds
  // under that id (missing, different, or unreadable here)
  differingIds: Set<string>;
}

/** wave15: attachment identity is content, not id. Restore used to drop
 *  any backup file whose id already existed, without comparing bytes —
 *  the restored page then pointed at whatever different file held that
 *  id here, and the backup's bytes vanished silently. Identical bytes
 *  skip; missing bytes store under their id; different (or unreadable)
 *  existing bytes store beside, under a fresh id. */
export function planBackupFiles(
  files: BackupFile[],
  existingIds: ReadonlySet<string>,
  existingBytes: ReadonlyMap<string, Uint8Array>,
): BackupFilePlan {
  const store: BackupFilePlan['store'] = [];
  const differingIds = new Set<string>();
  let identical = 0;
  let conflicts = 0;
  for (const file of files) {
    if (!existingIds.has(file.id)) {
      differingIds.add(file.id);
      store.push({ file, freshId: false });
      continue;
    }
    const here = existingBytes.get(file.id);
    const incoming = base64ToBytes(file.data);
    if (here && here.length === incoming.length && here.every((byte, index) => byte === incoming[index])) {
      identical++;
      continue;
    }
    differingIds.add(file.id);
    conflicts++;
    store.push({ file, freshId: true });
  }
  return { store, identical, conflicts, differingIds };
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  ) ?? '';

/** wave11: identity is content, not a proxy. id+title+updatedAt used to
 *  skip a backup page whose body or classification differed — restore
 *  reported "already present" while the differing (e.g. L3) version was
 *  silently dropped. Only a page+doc that are deep-identical (volatile
 *  lastOpenedAt aside) may skip; anything else restores as a copy. */
function samePageContent(
  existing: PageMeta,
  existingDoc: DocNode | undefined,
  incoming: PageMeta,
  incomingDoc: DocNode | undefined,
): boolean {
  const strip = (page: PageMeta) => ({ ...page, lastOpenedAt: null });
  return (
    canonical(strip(existing)) === canonical(strip(incoming)) &&
    canonical(existingDoc ?? null) === canonical(incomingDoc ?? null)
  );
}

// restoring only ever adds pages, conflicting ids get fresh ids and identical pages are skipped.
// wave15: differingFileIds are attachments whose backup bytes are not
// what this workspace holds under that id; a page pointing at one is
// not identical here even when page+doc match, so it restores as a copy
// that can point at the stored backup bytes instead of the local file
export function planRestore(
  state: WorkspaceState,
  backup: ParsedBackup,
  newId: () => PageId,
  differingFileIds: ReadonlySet<string> = new Set(),
  // wave27: file ids the backup itself carries. A path cover naming
  // anything else (a backup made without attachments, a hand-edited
  // one) would dangle — or worse, land on whatever different local
  // file holds that id — so it is dropped and said, the same rule
  // archive and lone-markdown import already apply to covers.
  carriedFileIds?: ReadonlySet<string>,
): InsertPlan {
  const problems = [...backup.problems];
  const remap = new Map<PageId, PageId>();
  const skip = new Set<PageId>();
  // wave29: a row's files values are read by its parent database's
  // definition — the backup's own copy when the parent travels with
  // it, else the database already here the row will sit under
  const incomingByIdEarly = new Map(backup.pages.map((page) => [page.id, page]));
  const databaseOf = (page: PageMeta) => {
    const parent = page.parentId
      ? (incomingByIdEarly.get(page.parentId) ?? state.pages[page.parentId])
      : undefined;
    return parent?.kind === 'database' ? parent.database : null;
  };
  const pointsAtDifferingFile = (page: PageMeta): boolean => {
    if (page.cover && !isGradientCover(page.cover) && differingFileIds.has(page.cover)) return true;
    if (fileIdsInProperties(databaseOf(page), page.properties).some((id) => differingFileIds.has(id)))
      return true;
    const doc = backup.docs[page.id];
    return doc ? fileIdsInDoc(doc).some((id) => differingFileIds.has(id)) : false;
  };
  for (const page of backup.pages) {
    const existing = state.pages[page.id];
    if (!existing) continue;
    if (samePageContent(existing, state.docs[page.id], page, backup.docs[page.id]) && !pointsAtDifferingFile(page))
      skip.add(page.id);
    else remap.set(page.id, newId());
  }
  // wave12: an identical page may only skip if its restored ancestors are
  // the originals too. When a parent restores as a copy, skipping the
  // identical child left it solely under the original parent — the
  // restored tree silently came back missing that subtree. Such pages
  // restore as copies under the copied ancestor instead (the original
  // stays untouched; restoring only ever adds).
  const incomingById = new Map(backup.pages.map((page) => [page.id, page]));
  for (const page of backup.pages) {
    if (!skip.has(page.id)) continue;
    const seen = new Set<PageId>([page.id]);
    let ancestor = page.parentId;
    while (ancestor !== null && !seen.has(ancestor)) {
      if (remap.has(ancestor)) {
        skip.delete(page.id);
        remap.set(page.id, newId());
        break;
      }
      seen.add(ancestor);
      ancestor = incomingById.get(ancestor)?.parentId ?? null;
    }
  }
  const hasJournal = findJournal(state) !== null;
  const mapId = (id: PageId) => remap.get(id) ?? id;
  const incomingIds = new Set(backup.pages.map((page) => page.id));
  const pages: PageMeta[] = [];
  const docs: Record<PageId, DocNode> = {};
  for (const page of backup.pages) {
    if (skip.has(page.id)) continue;
    const id = mapId(page.id);
    const parentKnown =
      page.parentId !== null && (incomingIds.has(page.parentId) || state.pages[page.parentId]);
    let cover = page.cover;
    if (carriedFileIds && cover && !isGradientCover(cover) && !carriedFileIds.has(cover)) {
      problems.push(
        `The cover of ${page.title || 'Untitled'} (${cover}) was not in the backup, so the page was restored without a cover.`,
      );
      cover = null;
    }
    // wave29: the same rule for a row's files values — one the backup
    // does not carry is unlinked and said, never left to dangle or
    // land on a different local file holding that path
    let properties = page.properties;
    if (carriedFileIds) {
      const unlinked = mapPropertyFileIds(databaseOf(page), properties, (fileId) =>
        carriedFileIds.has(fileId) ? undefined : null,
      );
      properties = unlinked.properties;
      if (unlinked.dropped.length > 0)
        problems.push(
          `${unlinked.dropped.length} attachment(s) on ${page.title || 'Untitled'} were not in the backup, so the page was restored without them.`,
        );
    }
    pages.push({
      ...page,
      cover,
      properties,
      // wave11: a relation property points at a database page by id;
      // leaving it unremapped wired the restored database to the
      // pre-existing page it was supposed to be a copy beside
      ...(page.database
        ? {
            database: {
              ...page.database,
              properties: page.database.properties.map((prop) =>
                prop.relation ? { ...prop, relation: mapId(prop.relation) } : prop,
              ),
            },
          }
        : {}),
      id,
      parentId: parentKnown ? mapId(page.parentId!) : null,
      title: remap.has(page.id) ? `${page.title || 'Untitled'} (restored)` : page.title,
      kind: page.kind === 'journal' && hasJournal ? 'page' : page.kind,
      dailyDate: page.dailyDate && findDailyNote(state, page.dailyDate) ? null : page.dailyDate,
    });
    const doc = backup.docs[page.id];
    if (doc) {
      // wave28: the cover rule, inside the doc — a reference to a file
      // the backup does not carry is unlinked and said, never left to
      // dangle or land on a different local file holding that id
      let restored = doc;
      if (carriedFileIds) {
        const unlinked = dropMissingFileRefs(doc, carriedFileIds);
        restored = unlinked.doc;
        if (unlinked.dropped.length > 0)
          problems.push(
            `${unlinked.dropped.length} attachment(s) on ${page.title || 'Untitled'} were not in the backup, so the page was restored without them.`,
          );
      }
      docs[id] = remapLinks(restored, mapId);
    }
  }
  return { pages, docs, skipped: skip.size, problems };
}

function remapLinks(doc: DocNode, mapId: (id: PageId) => PageId): DocNode {
  const visit = (node: DocNode): DocNode => {
    let next: DocNode = node.content ? { ...node, content: node.content.map(visit) } : node;
    if (node.type === 'pageLink' && typeof node.attrs?.id === 'string') {
      next = { ...next, attrs: { ...node.attrs, id: mapId(node.attrs.id) } };
    }
    // wave11: page references also ride in ordinary link marks
    // (#/page/<id>) and canvas page nodes (attrs.nodes[].pageId);
    // remapping only pageLink left restored copies pointing at the
    // original page — a cross-contamination between the two versions
    if (next.marks?.some((mark) => typeof mark.attrs?.href === 'string' && mark.attrs.href.startsWith('#/page/'))) {
      next = {
        ...next,
        marks: next.marks.map((mark) => {
          const href = mark.attrs?.href;
          if (typeof href !== 'string') return mark;
          const match = /^#\/page\/([A-Za-z0-9_-]+)(.*)$/.exec(href);
          return match
            ? { ...mark, attrs: { ...mark.attrs, href: `#/page/${mapId(match[1]!)}${match[2] ?? ''}` } }
            : mark;
        }),
      };
    }
    if (next.type === 'canvas') {
      const remapCards = (list: unknown) =>
        Array.isArray(list)
          ? (list as Array<Record<string, unknown>>).map((canvasNode) =>
              canvasNode?.type === 'page' && typeof canvasNode.pageId === 'string'
                ? { ...canvasNode, pageId: mapId(canvasNode.pageId) }
                : canvasNode,
            )
          : list;
      next = {
        ...next,
        attrs: {
          ...next.attrs,
          nodes: remapCards(next.attrs?.nodes),
          ...(Array.isArray(next.attrs?.keptNodes) ? { keptNodes: remapCards(next.attrs.keptNodes) } : {}),
        },
      };
    }
    return next;
  };
  return visit(cloneDoc(doc));
}

export interface MarkdownFile {
  name: string;
  text: string;
}

// each file becomes a page, [[links]] resolve against existing and imported pages
export function planMarkdownImport(
  state: WorkspaceState,
  files: MarkdownFile[],
  parentId: PageId | null,
  newId: () => PageId,
  now: number,
): InsertPlan {
  const base = childrenOf(state.pages, parentId).length;
  const drafts = files.map((file) => {
    const fallback = file.name.replace(/\.(md|markdown|mdown|txt)$/i, '').trim() || 'Untitled';
    const read = readPageText(file.text);
    const body = read.error ? file.text : read.body;
    const firstLine = /^#\s+(.+)$/m.exec(body.split('\n').find((line) => line.trim()) ?? '');
    const title = (read.error ? null : read.title) ?? firstLine?.[1]?.trim() ?? fallback;
    return { id: newId(), file, fallback, title };
  });
  const resolvePage = (title: string): PageId | null => {
    const imported = drafts.find((draft) => draft.title.toLowerCase() === title.toLowerCase());
    return imported?.id ?? pageIdByTitle(state, title);
  };
  const pages: PageMeta[] = [];
  const docs: Record<PageId, DocNode> = {};
  const problems: string[] = [];
  drafts.forEach((draft, index) => {
    if (draft.file.text.length > MAX_MARKDOWN_INPUT)
      problems.push(
        `Only the first ${MAX_MARKDOWN_INPUT} characters of ${draft.file.name} were imported; the rest was truncated.`,
      );
    const parsed = readImportedFile(draft.file.text, draft.fallback, { resolvePage });
    // a lone markdown file brings no image with it: a gradient cover
    // travels, a path cover would dangle, so it is dropped and said
    const cover = parsed.fields.cover;
    if (cover && !isGradientCover(cover)) {
      delete parsed.fields.cover;
      problems.push(
        `The cover of ${draft.file.name} (${cover}) was not imported with the file, so the page was imported without a cover.`,
      );
    }
    pages.push(
      newPageMeta({
        id: draft.id,
        parentId,
        title: parsed.title,
        order: base + index,
        createdAt: now,
        ...parsed.fields,
      }),
    );
    docs[draft.id] = parsed.doc;
  });
  return { pages, docs, skipped: 0, problems };
}

export function pageMarkdown(
  state: WorkspaceState,
  id: PageId,
  filePath?: (fileId: FileId) => string | null,
  unreadable: ReadonlySet<PageId> = new Set(),
): string {
  const page = state.pages[id];
  const doc = state.docs[id];
  if (!page || !doc) return '';
  // B2/B5: concealed link titles stay concealed (stored label too)
  // and the markdown carries no active content
  const titleOf = (target: PageId) => visibleTitleOf(state.pages, target, unreadable);
  return pageToMarkdown(displayTitle(page), refreshLinkLabels(doc, titleOf), {
    titleOf,
    safeExport: true,
    ...(filePath ? { filePath } : {}),
  });
}

// attachments share one folder, each file gets a stable unique name
export function attachmentNames(ids: FileId[], files: Record<FileId, FileMeta>): Map<FileId, string> {
  const names = new Map<FileId, string>();
  const used = new Set<string>();
  for (const id of ids) {
    const meta = files[id];
    if (!meta || names.has(id)) continue;
    const dot = meta.name.lastIndexOf('.');
    const rawExtension = dot > 0 ? meta.name.slice(dot) : '';
    const extension = /^\.[A-Za-z0-9]{1,9}$/.test(rawExtension) ? rawExtension : '';
    const base = safeFileName(dot > 0 ? meta.name.slice(0, dot) : meta.name);
    // wave26: the counter goes before the extension — uniquifying
    // the whole name shipped 'photo.png (2)', whose type no reader
    // (reimport's mimeType included) could see past the suffix
    let candidate = `${base}${extension}`;
    for (let n = 2; used.has(pathKey(candidate)); n++) candidate = `${base} (${n})${extension}`;
    used.add(pathKey(candidate));
    names.set(id, candidate);
  }
  return names;
}

export interface ExportFile {
  path: string;
  content: string;
}

// a page with subpages exports as title.md next to a folder named after it, files go in attachments
export function workspaceMarkdownFiles(
  state: WorkspaceState,
  fileMetas: Record<FileId, FileMeta> = {},
  // wave45: a page the session cannot read is excluded like an
  // encrypted one — corrupted in-session its stale doc would ship,
  // locked at load an empty file would pose as its export
  unreadable: ReadonlySet<PageId> = new Set(),
): { files: ExportFile[]; attachments: Map<FileId, string> } {
  // B3: attachments are collected from the pages actually exported
  // (the visit below), not every live page — a child under an
  // encrypted/unreadable parent, or past the depth cap, exports no
  // page, so its attachment bytes must not ride the zip either.
  const exported: PageMeta[] = [];
  const collect = (parentId: PageId | null, depth: number) => {
    if (depth > MAX_TREE_DEPTH) return;
    for (const page of childrenOf(state.pages, parentId)) {
      if (page.encrypted || unreadable.has(page.id)) continue;
      exported.push(page);
      collect(page.id, depth + 1);
    }
  };
  collect(null, 0);
  const referenced = exported.flatMap((page) => (state.docs[page.id] ? fileIdsInDoc(state.docs[page.id]!) : []));
  const attachments = new Map(
    [...attachmentNames(referenced, fileMetas)].map(([id, name]) => [id, `attachments/${name}`]),
  );
  const files: ExportFile[] = [];
  const visit = (parentId: PageId | null, folder: string, depth: number) => {
    // wave14: the cap is the tree model's own depth limit (and a cycle
    // guard) — at 32 a deeper subtree silently vanished from what
    // looked like a full export
    if (depth > MAX_TREE_DEPTH) return;
    const used = new Set<string>(['attachments']);
    const up = '../'.repeat(depth);
    for (const page of childrenOf(state.pages, parentId)) {
      if (page.encrypted || unreadable.has(page.id)) continue;
      const name = uniqueName(safeFileName(displayTitle(page)), used);
      const filePath = (id: FileId) => {
        const target = attachments.get(id);
        return target ? `${up}${target}` : null;
      };
      files.push({ path: `${folder}${name}.md`, content: pageMarkdown(state, page.id, filePath, unreadable) });
      visit(page.id, `${folder}${name}/`, depth + 1);
    }
  };
  visit(null, '', 0);
  return { files, attachments };
}

// wave23: export naming is vault naming — one safeFileName, so a title
// cannot be safe in the vault and a Windows device name in the zip
export { safeFileName };

function uniqueName(name: string, used: Set<string>): string {
  let candidate = name;
  // wave25: pathKey, not toLowerCase (see paths.uniqueName)
  for (let n = 2; used.has(pathKey(candidate)); n++) candidate = `${name} (${n})`;
  used.add(pathKey(candidate));
  return candidate;
}
