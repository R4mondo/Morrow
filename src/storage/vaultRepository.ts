// stores the workspace as a folder of markdown files, one file per page with metadata in frontmatter
import { canvasDoc, canvasFromDoc, readCanvas, writeCanvas } from '../core/canvas';
import { fileIdsInProperties, mapPropertyFileIds } from '../core/database';
import {
  decryptFileBytes,
  decryptFileHeader,
  decryptPage,
  encryptFileBytes,
  encryptPage,
  ENCRYPTED_FILE_SUFFIX,
  hasSealedFileHeader,
  isEncryptedFileBytes,
  isEncryptedFilePath,
  isEncryptedFileV3,
  plainFileHeader,
  isEncryptedText,
  newPageKey,
  unwrapPlainFileBytes,
  wrapPlainFileBytes,
} from '../core/crypto';
import type { PageKey } from '../core/crypto';
import { fileIdsInDoc, isDocEmpty, isRecord, mapFileIdsInDoc, validateDoc, walk } from '../core/doc';
import { boundedSnapshotTags, snapshotsToPrune } from '../core/history';
import { parseWikiLink } from '../core/markdown/parse';
import { docToMarkdown } from '../core/markdown/serialize';
import { markdownToDoc } from '../core/markdown/parse';
import { displayTitle, emptyDoc, isGradientCover, newPageMeta, validCover } from '../core/model';
import type {
  DocNode,
  FileId,
  FileMeta,
  PageId,
  PageMeta,
  PropValue,
  Snapshot,
  WorkspaceState,
} from '../core/model';
import { errorMessage, fail, ok } from '../core/result';
import type { Result } from '../core/result';
import { childrenOf } from '../core/tree';
import { linkTargets, placePages } from '../core/vault/layout';
import type { Placement } from '../core/vault/layout';
import {
  loadVault,
  makeResolver,
  MAX_PAGE_BYTES,
  parseOptions,
  readRegistry,
  resolveFile,
} from '../core/vault/load';
import type { LoadedVault, RegistryEntry, Resolver } from '../core/vault/load';
import {
  composeFrontmatter,
  impliedTitle,
  managedFrontmatter,
  readPageText,
  takeProperties,
  renderPageText,
} from '../core/vault/pageFile';
import type { PageSource } from '../core/vault/pageFile';
import { splitFrontmatter } from '../core/vault/frontmatter';
import {
  ATTACHMENTS_DIR,
  basename,
  dirname,
  extension,
  hasStrandedMoveSegment,
  isHiddenPath,
  isAttachmentFolder,
  isImagePath,
  isInTrash,
  isPageFile,
  isReservedRef,
  joinPath,
  pathKey,
  MORROW_DIR,
  relativePath,
  safeFileName,
  stripExtension,
  TRASH_DIR,
} from '../core/vault/paths';
import { movedPath, planMoves, replayRename, withFolderMove } from '../core/vault/plan';
import type { FolderMoves, VaultOp, VaultOpResult } from '../core/vault/plan';
import type { LoadedWorkspace } from '../core/migrations';
import type { ExternalPatch, FilePlace, StoredFile, WorkspaceRepository, WriteBatch } from './repository';
import type { VaultBridge, VaultChange } from './vaultBridge';

export const REGISTRY_PATH = `${MORROW_DIR}/workspace.json`;
export const RECENT_PATH = `${MORROW_DIR}/recent.json`;
const HISTORY_DIR = `${MORROW_DIR}/history`;
const MAX_RECENT = 300;
const MAX_ACTIVITY_DAYS = 400;

function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
const DATE_NAME = /^\d{4}-\d{2}-\d{2}$/;
const WIKI_LINK = /(!?)\[\[([^[\]\n]{0,400}?)\]\]/g;

export class VaultRepository implements WorkspaceRepository {
  private layout = new Map<PageId, Placement>();
  private folderOnly = new Set<PageId>();
  private sources = new Map<PageId, PageSource>();
  // what each page file holds on disk, as far as morrow knows
  private texts = new Map<PageId, string>();
  private reserved = new Set<string>();
  // pages that could not be read, their files are never rewritten
  private locked = new Set<PageId>();
  private others = new Set<string>();
  // folders renamed with their pages since the vault was read. pages still name the files inside by where
  // they were, so each is looked up through these until the vault is read again
  private fileMoves: FolderMoves = [];
  private registryText: string | null = null;
  private recentText: string | null = null;
  // keys of unlocked encrypted pages, kept in memory only
  private readonly keys = new Map<PageId, PageKey>();
  // the plain text last encrypted for each page, to tell whether anything changed
  private readonly plainTexts = new Map<PageId, string>();
  private readonly pendingPlain = new Map<PageId, string>();
  // when morrow last wrote each path, lower case. a page moved and rewritten is renamed first and written
  // after, and the file watcher can catch it in between, still holding the text from before the move. such
  // a file is older than morrow's write, so it is not taken for an edit made elsewhere
  private readonly wroteAt = new Map<string, number>();
  // changes the watcher reports while a save is still writing files wait for it to finish. until then the
  // files written so far are not known as morrow's own, and would come back in as new pages
  private saving = 0;
  private held: VaultChange[] = [];
  private readonly historyCleared = new Set<PageId>();
  // saves per day, for the activity chart on the home page
  private readonly days = new Map<string, number>();
  private registryDirty = false;
  // wave23: registry entries for pages the scan could not see (truncated
  // scan, oversized file) survive a registry rewrite instead of losing
  // their ids, favorites and trash parents
  private oldRegistry = new Map<string, RegistryEntry>();
  private scanTruncated = false;
  // keyed by history file path, so a gone.JSON beside gone.json is
  // its own entry and neither shadows the other (patrol 1452 P2)
  private readonly history = new Map<string, Snapshot[]>();
  private readonly listeners = new Set<(patch: ExternalPatch) => PageId[]>();
  private readonly fileListeners = new Set<() => void>();
  private stopWatching: (() => void) | null = null;
  private currentState: () => WorkspaceState | null = () => null;
  private lastState: WorkspaceState | null = null;

  constructor(
    private readonly bridge: VaultBridge,
    private readonly newId: () => string,
  ) {}

  get location(): string {
    return this.bridge.root;
  }

  pathOf(id: PageId): string | null {
    const placement = this.layout.get(id);
    return placement ? (placement.file ?? placement.folder) : null;
  }

  // lets edits made elsewhere be read against the live workspace, not the last saved one
  attachState(getState: () => WorkspaceState): void {
    this.currentState = getState;
  }

  async load(): Promise<Result<LoadedWorkspace & { firstRun: boolean }>> {
    try {
      const scan = await this.bridge.scan();
      const loaded = loadVault(scan, this.newId);
      this.adopt(loaded);
      this.others = new Set(scan.others);
      this.oldRegistry = readRegistry(scan.registry);
      this.scanTruncated = scan.truncated === true;
      this.registryText = scan.registry === null ? null : JSON.stringify(scan.registry);
      this.recentText = scan.recent === null ? null : JSON.stringify(scan.recent);
      const activity = (scan.recent as { activity?: unknown } | null)?.activity;
      if (activity && typeof activity === 'object') {
        for (const [day, count] of Object.entries(activity as Record<string, unknown>)) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && typeof count === 'number' && count > 0)
            this.days.set(day, count);
        }
      }
      this.registryDirty = loaded.registryChanged;
      this.lastState = {
        pages: Object.fromEntries(loaded.pages.map((page) => [page.id, page])),
        docs: loaded.docs,
      };
      this.stopWatching = this.bridge.onChange((changes) => this.onChanges(changes));
      const firstRun =
        scan.files.length === 0 &&
        scan.registry === null &&
        scan.folders.every((folder) => isHiddenPath(folder.path) || folder.path === TRASH_DIR);
      return ok({
        pages: loaded.pages,
        docs: loaded.docs,
        problems: loaded.problems,
        unreadable: loaded.unreadable,
        firstRun,
      });
    } catch (error) {
      return fail(`Could not open the folder ${this.bridge.root}: ${errorMessage(error)}`);
    }
  }

  private adopt(loaded: LoadedVault): void {
    this.layout = loaded.layout;
    this.folderOnly = loaded.folderOnly;
    this.sources = loaded.sources;
    this.texts = loaded.texts;
    this.reserved = loaded.reserved;
    this.locked = new Set(loaded.unreadable);
  }

  async markInitialized(): Promise<void> {
    if (!this.registryDirty || !this.lastState) return;
    await this.write({ pages: [], docs: [], removed: [], state: this.lastState });
  }

  async write(batch: WriteBatch): Promise<void> {
    const state = batch.state ?? this.lastState;
    if (!state) throw new Error('Nothing to write yet.');
    this.lastState = state;
    // second layer behind the session guard: a locked page's file is never rewritten from a plain
    // doc, an encrypted page without its key in memory has no way to be written safely, and a
    // version of an encrypted page is never kept as plain text. an unlocked encrypted page is
    // fine, its doc is encrypted below before it reaches disk
    for (const record of batch.docs) {
      if (this.locked.has(record.id)) {
        throw new Error(`Refusing to write plain content for locked page ${record.id}.`);
      }
      if (state.pages[record.id]?.encrypted && !this.keys.has(record.id)) {
        throw new Error(`Refusing to write plain content for encrypted page ${record.id} without its key.`);
      }
    }
    for (const snapshot of batch.snapshots ?? []) {
      if (this.locked.has(snapshot.pageId) || state.pages[snapshot.pageId]?.encrypted) {
        throw new Error(`Refusing to keep a plain version of encrypted page ${snapshot.pageId}.`);
      }
    }
    const docChanged = new Set(batch.docs.map((record) => record.id));
    const metaChanged = new Set(batch.pages.map((page) => page.id));
    const removed = new Set(batch.removed.filter((id) => !state.pages[id]));

    // a folder that gains content or properties gets a note of its own
    for (const id of [...docChanged, ...metaChanged]) {
      if (this.folderOnly.has(id) && this.wantsFile(state, id)) this.folderOnly.delete(id);
    }

    const previous = new Map([...this.layout].filter(([id]) => !removed.has(id)));
    const next = placePages(state, previous, this.folderOnly, this.reserved);
    const ops: VaultOp[] = [];

    for (const id of removed) {
      const before = this.layout.get(id);
      if (before?.file) ops.push({ op: 'remove', path: before.file });
      // a page deleted for good takes its history with it, which would otherwise keep its pictures and
      // files in the attachments folder for ever
      if (before) {
        ops.push({ op: 'delete', path: this.historyPath(id) });
        this.history.delete(this.historyPath(id));
      }
    }
    ops.push(...planMoves(previous, next));
    // a folder renamed with its page takes the pictures and files inside with it, such as a folder of
    // attachments beside its notes. links to them are written to where they will be after this save
    let planned = this.fileMoves;
    for (const op of ops)
      if (op.op === 'rename' && !isPageFile(op.from)) planned = withFolderMove(planned, op.from, op.to);
    const fileWas = (fileId: string) => movedPath(this.fileMoves, fileId);
    const fileAt = (fileId: string) => movedPath(planned, fileId);

    const oldTargets = linkTargets(previous);
    const newTargets = linkTargets(next);
    const retargeted = new Set<PageId>();
    for (const [id, target] of newTargets)
      if (oldTargets.has(id) && oldTargets.get(id) !== target) retargeted.add(id);
    const movedPages = new Set<PageId>();
    for (const [id, placement] of next) {
      const before = previous.get(id);
      if (before && (before.file !== placement.file || before.folder !== placement.folder))
        movedPages.add(id);
    }

    const candidates = new Set<PageId>([...docChanged, ...metaChanged]);
    for (const [id, placement] of next)
      if (!previous.has(id) || movedPages.has(id) || (placement.file && !this.texts.has(id)))
        candidates.add(id);
    if (retargeted.size > 0 || movedPages.size > 0) {
      for (const [id, doc] of Object.entries(state.docs)) {
        if (linksTo(doc, retargeted) || (state.pages[id]?.kind === 'canvas' && linksTo(doc, movedPages)))
          candidates.add(id);
      }
    }
    for (const id of metaChanged) {
      if (state.pages[id]?.kind === 'database')
        for (const child of childrenOf(state.pages, id, true)) candidates.add(child.id);
    }
    // pages anywhere that show a file which moves in this save are written again with its new place
    if (planned !== this.fileMoves)
      for (const [id, page] of Object.entries(state.pages)) {
        // wave29: a row naming the moved file in a files property is
        // rewritten too — it was the one reference rename never saw
        const parent = page.parentId ? state.pages[page.parentId] : undefined;
        const propertyFiles =
          parent?.kind === 'database' && parent.database
            ? fileIdsInProperties(parent.database, page.properties)
            : [];
        const refs = fileRefsOf(state.docs[id], page.cover, page.kind === 'canvas', propertyFiles);
        if (refs.some((fileId) => fileAt(fileId) !== fileWas(fileId))) candidates.add(id);
      }

    const resolveOld = retargeted.size > 0 ? makeResolver(state, previous, this.sources) : null;
    for (const id of candidates) {
      const placement = next.get(id);
      if (!state.pages[id] || !placement?.file || this.locked.has(id)) continue;
      const text = this.render(
        state,
        next,
        newTargets,
        id,
        docChanged.has(id),
        previous.get(id),
        resolveOld,
        retargeted,
        fileWas,
        fileAt,
      );
      if (text === null) continue;
      let written = text;
      if (state.pages[id]!.encrypted) {
        // encrypted pages are compared before encryption, a fresh nonce makes every encrypted copy differ
        const pageKey = this.keys.get(id);
        if (!pageKey) continue;
        if (text === this.plainTexts.get(id) && this.texts.has(id) && isEncryptedText(this.texts.get(id)!))
          continue;
        written = await encryptPage(text, pageKey);
        this.pendingPlain.set(id, text);
      } else if (text === this.texts.get(id)) continue;
      // wave20: never write a page file Morrow would refuse to reopen.
      // Past MAX_PAGE_BYTES the loader marks the page unreadable and the
      // session guard then blocks editing, trashing and deleting it, so
      // writing it would freeze the page with no in-app recovery. The
      // check is on the exact text headed for disk (ciphertext for an
      // encrypted page, whose base64 expansion crosses sooner), before
      // any op runs: the old file stays, the save queue surfaces this
      // error and keeps the change dirty, and shortening the page lets
      // the retry land. Command-layer caps are not a substitute —
      // wave19 showed they freeze values a file legitimately holds.
      if (written.length > MAX_PAGE_BYTES) {
        throw new Error(
          `“${state.pages[id]!.title || placement.file}” is too large to save: ` +
            `${written.length.toLocaleString('en-US')} characters, past the ` +
            `${MAX_PAGE_BYTES.toLocaleString('en-US')} limit Morrow can reopen. ` +
            'Nothing was written; shorten the page and it will save.',
        );
      }
      ops.push({
        op: 'write',
        path: placement.file,
        text: written,
        expect: this.texts.has(id) ? this.texts.get(id)! : null,
        id,
      });
    }
    // turning encryption on removes the plain versions kept in page history
    for (const id of metaChanged) {
      if (
        state.pages[id]?.encrypted &&
        this.layout.has(id) &&
        !this.history.get(this.historyPath(id))?.length &&
        !this.historyCleared.has(id)
      ) {
        ops.push({ op: 'delete', path: this.historyPath(id) });
        this.historyCleared.add(id);
      }
    }

    // folders emptied by removals and moves are tidied away, folders with other files stay
    const emptied = new Set<string>();
    for (const id of removed) {
      const before = this.layout.get(id);
      if (before) emptied.add(before.folder);
    }
    for (const id of movedPages) {
      const before = previous.get(id)!;
      const parentFolder = dirname(before.folder);
      if (parentFolder && parentFolder !== TRASH_DIR) emptied.add(parentFolder);
    }

    for (const snapshot of batch.snapshots ?? []) {
      const op = await this.historyOp(snapshot);
      if (op) ops.push(op);
    }

    const edited = batch.docs.length;
    if (edited > 0) {
      const day = localDay(new Date());
      this.days.set(day, (this.days.get(day) ?? 0) + edited);
    }
    const registry = this.registryFor(state, next);
    if (registry.workspace !== this.registryText)
      ops.push({ op: 'write', path: REGISTRY_PATH, text: registry.workspace });
    if (registry.recent !== this.recentText)
      ops.push({ op: 'write', path: RECENT_PATH, text: registry.recent });
    // the shell only removes empty folders, a folder page keeps its folder because the folder is the page
    const folderPages = new Set(
      [...next.values()].filter((p) => p.file === null).map((p) => p.folder.toLowerCase()),
    );
    for (const folder of [...emptied].sort((a, b) => b.length - a.length)) {
      if (!folderPages.has(folder.toLowerCase())) ops.push({ op: 'rmdir', path: folder });
    }

    await this.run(ops, next);
    this.registryText = registry.workspace;
    this.recentText = registry.recent;
    this.registryDirty = false;
  }

  private wantsFile(state: WorkspaceState, id: PageId): boolean {
    const page = state.pages[id];
    const doc = state.docs[id];
    if (!page) return false;
    if (doc && !isDocEmpty(doc)) return true;
    const parent = page.parentId ? state.pages[page.parentId] : undefined;
    const placement = this.layout.get(id);
    const managed = managedFrontmatter(
      page,
      placement ? basename(placement.folder) : '',
      parent?.kind === 'database' ? parent.database : null,
    );
    return managed.size > 0 || Object.keys(page.extra).length > 0;
  }

  private render(
    state: WorkspaceState,
    layout: Map<PageId, Placement>,
    targets: Map<PageId, string>,
    id: PageId,
    edited: boolean,
    before: Placement | undefined,
    resolveOld: Resolver | null,
    retargeted: Set<PageId>,
    fileWas: (fileId: string) => string = (fileId) => fileId,
    fileAt: (fileId: string) => string = (fileId) => fileId,
  ): string | null {
    const page = state.pages[id]!;
    const placement = layout.get(id)!;
    if (page.kind === 'canvas') {
      const canvas = canvasFromDoc(state.docs[id]);
      const nodes = canvas.nodes.map((node) =>
        node.type === 'file' ? { ...node, file: fileAt(node.file) } : node,
      );
      // kept cards (wave16) are raw, but a file card among them still
      // has to follow the file when the canvas or the file moves
      const keptNodes = canvas.keptNodes?.map((item) =>
        item !== null &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'file' &&
        typeof (item as { file?: unknown }).file === 'string'
          ? { ...(item as Record<string, unknown>), file: fileAt((item as { file: string }).file) }
          : item,
      );
      return writeCanvas(
        {
          ...canvas,
          nodes,
          ...(keptNodes ? { keptNodes } : {}),
          // S9: the stamp written back is the page's, not the doc's —
          // an edit cleared extra.synthetic, so the file loses it too
          synthetic:
            page.extra?.synthetic === true ||
            String(page.extra?.synthetic ?? '').trim().toLowerCase() === 'true'
              ? true
              : undefined,
        },
        (pageId) => layout.get(pageId)?.file ?? null,
      );
    }
    // a folder that just got a note of its own, for its tags, properties or kind, has no text yet
    const doc = state.docs[id] ?? emptyDoc();
    const dir = dirname(placement.file!);
    let source = this.sources.get(id) ?? null;
    // the note's own words are kept as they are unless a link to a picture or file in them would now lead
    // somewhere else, because the note moved away from it or it moved away from the note. a note moved
    // along with the folder of pictures beside it keeps every link as it was
    const dirBefore = before?.file ? dirname(before.file) : dir;
    const linksChange = fileRefsOf(doc, null, false).some(
      (fileId) => relativePath(dirBefore, fileWas(fileId)) !== relativePath(dir, fileAt(fileId)),
    );
    if (source && source.body !== null && (edited || linksChange)) {
      source = { ...source, body: null };
      this.sources.set(id, source);
    }
    let body: string;
    if (source && source.body !== null) {
      body = resolveOld
        ? retargetLinks(source.body, (target) => {
            const found = resolveOld.resolve(target, before ? dirname(before.folder) : dir);
            return found && retargeted.has(found) ? (targets.get(found) ?? null) : null;
          })
        : source.body;
      if (body !== source.body) {
        source = { ...source, body };
        this.sources.set(id, source);
      }
    } else {
      body = docToMarkdown(doc, {
        linkTarget: (pageId) => targets.get(pageId) ?? null,
        titleOf: (pageId) => (state.pages[pageId] ? displayTitle(state.pages[pageId]) : null),
        filePath: (fileId) =>
          fileId.includes('/') || fileId.includes('.') ? relativePath(dir, fileAt(fileId)) : null,
      });
    }
    const parent = page.parentId ? state.pages[page.parentId] : undefined;
    const cover = page.cover && !isGradientCover(page.cover) ? fileAt(page.cover) : page.cover;
    // wave29: files values are written where the file will be after
    // this save, like the cover — a folder rename used to leave the
    // row naming the file's old place
    const properties =
      parent?.kind === 'database' && parent.database
        ? mapPropertyFileIds(parent.database, page.properties, (fileId) => fileAt(fileId)).properties
        : page.properties;
    const managed = managedFrontmatter(
      cover === page.cover && properties === page.properties ? page : { ...page, cover, properties },
      basename(placement.folder),
      parent?.kind === 'database' ? parent.database : null,
    );
    const text = renderPageText(composeFrontmatter(managed, page.extra, source), source, body);
    // the next save starts from what this one wrote, so keys added in morrow keep their spelling and order
    if (source) {
      const written = splitFrontmatter(text);
      this.sources.set(id, {
        ...source,
        keyOrder: Object.keys(written.data ?? {}),
        rawData: written.data,
        rawHead: written.head,
        rawYaml: written.yaml,
      });
    }
    return text;
  }

  // carries out the operations and keeps track of what reached the disk, even when something fails halfway
  private async run(ops: VaultOp[], next: Map<PageId, Placement>): Promise<void> {
    const started = Date.now();
    for (const op of ops) if (op.op === 'write') this.wroteAt.set(op.path.toLowerCase(), started);
    this.saving++;
    try {
      await this.runOps(ops, next);
    } finally {
      this.saving--;
      if (this.saving === 0 && this.held.length > 0) {
        const held = this.held;
        this.held = [];
        this.onChanges(held);
      }
    }
  }

  private async runOps(ops: VaultOp[], next: Map<PageId, Placement>): Promise<void> {
    let pending = ops;
    const layout = new Map(this.layout);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (pending.length === 0) break;
      const results: VaultOpResult[] = await this.bridge.apply(pending);
      let failedAt = -1;
      for (let i = 0; i < results.length; i++) {
        if (results[i]!.ok) this.applied(pending[i]!, layout, next);
        else {
          failedAt = i;
          break;
        }
      }
      if (failedAt === -1 && results.length === pending.length) {
        pending = [];
        break;
      }
      if (failedAt === -1) throw new Error('The desktop shell stopped before finishing the save.');
      const failed = results[failedAt]!;
      const op = pending[failedAt]!;
      if (!failed.ok && failed.code === 'conflict' && op.op === 'write' && op.id) {
        // the file changed on disk in the meantime, that version is kept in page history before it is replaced
        if (failed.current !== null) await this.keepDiskVersion(op.id, failed.current);
        pending = [{ ...op, expect: failed.current }, ...pending.slice(failedAt + 1)];
        continue;
      }
      this.layout = layout;
      throw new Error(failed.ok ? 'Unknown error' : failed.message);
    }
    if (pending.length > 0) {
      this.layout = layout;
      throw new Error('The file kept changing on disk while Morrow tried to save it.');
    }
    this.layout = new Map(next);
  }

  private applied(op: VaultOp, layout: Map<PageId, Placement>, next: Map<PageId, Placement>): void {
    switch (op.op) {
      case 'write':
        if (op.id) {
          this.texts.set(op.id, op.text);
          const plain = this.pendingPlain.get(op.id);
          if (plain !== undefined) {
            this.plainTexts.set(op.id, plain);
            this.pendingPlain.delete(op.id);
          }
          const target = next.get(op.id);
          if (target) layout.set(op.id, { ...target });
        }
        break;
      case 'rename':
        replayRename(layout, op.from, op.to);
        // the pictures and files inside a renamed folder went with it
        if (!isPageFile(op.from)) {
          const moved: FolderMoves = [[op.from, op.to]];
          this.fileMoves = withFolderMove(this.fileMoves, op.from, op.to);
          this.others = new Set([...this.others].map((path) => movedPath(moved, path)));
        }
        break;
      case 'remove':
        for (const [id, placement] of layout) {
          if (placement.file !== op.path) continue;
          layout.delete(id);
          this.texts.delete(id);
          this.sources.delete(id);
          this.folderOnly.delete(id);
          this.locked.delete(id);
        }
        break;
      default:
        break;
    }
  }

  private registryFor(
    state: WorkspaceState,
    layout: Map<PageId, Placement>,
  ): { workspace: string; recent: string } {
    const pages: Record<string, RegistryEntry> = {};
    const opened: Array<[PageId, number]> = [];
    for (const [id, placement] of [...layout].sort(([, a], [, b]) =>
      (a.file ?? a.folder).localeCompare(b.file ?? b.folder),
    )) {
      const page = state.pages[id];
      if (!page) continue;
      const entry: RegistryEntry = { id, created: page.createdAt, order: page.order };
      if (page.favorite) entry.favorite = true;
      if (page.archivedAt !== null) entry.archived = page.archivedAt;
      if (page.hideTasks) entry.hideTasks = true;
      if (page.trashedAt !== null && isInTrash(placement.folder) && dirname(placement.folder) === TRASH_DIR) {
        entry.trashed = page.trashedAt;
        if (page.parentId) entry.parent = page.parentId;
      }
      if (page.icon && (page.kind === 'canvas' || placement.file === null)) entry.icon = page.icon;
      pages[placement.file ?? placement.folder] = entry;
      if (page.lastOpenedAt !== null) opened.push([id, page.lastOpenedAt]);
    }
    if (this.scanTruncated) {
      const knownIds = new Set(Object.values(pages).map((entry) => entry.id));
      for (const [key, entry] of this.oldRegistry)
        if (!(key in pages) && !knownIds.has(entry.id)) pages[key] = entry;
    }
    opened.sort((a, b) => b[1] - a[1]);
    const activity = Object.fromEntries(
      [...this.days].sort(([a], [b]) => b.localeCompare(a)).slice(0, MAX_ACTIVITY_DAYS),
    );
    return {
      workspace: `${JSON.stringify({ version: 1, pages }, null, 1)}\n`,
      recent: `${JSON.stringify({ version: 1, opened: Object.fromEntries(opened.slice(0, MAX_RECENT)), activity })}\n`,
    };
  }

  async readMeta(name: string): Promise<string | null> {
    if (!/^[\w-]+\.(json|jsonl|css)$/.test(name)) return null;
    return this.bridge.readText(`${MORROW_DIR}/${name}`);
  }

  async writeMeta(name: string, text: string): Promise<void> {
    if (!/^[\w-]+\.(json|jsonl|css)$/.test(name)) return;
    const [result] = await this.bridge.apply([{ op: 'write', path: `${MORROW_DIR}/${name}`, text }]);
    if (result && !result.ok) throw new Error(result.message);
  }

  activity(): Record<string, number> {
    return Object.fromEntries(this.days);
  }

  // ---- page history, one json file per page in .morrow/history

  private historyPath(pageId: PageId): string {
    return `${HISTORY_DIR}/${pageId}.json`;
  }

  private async historyOf(pageId: PageId, path = this.historyPath(pageId)): Promise<Snapshot[]> {
    const cached = this.history.get(path);
    if (cached) return cached;
    // patrol 1412 B2: a missing history file is an empty history;
    // a present-but-unreadable one (corrupt JSON, wrong shape,
    // malformed snapshot) throws, so carrier callers fail closed
    // instead of scanning an empty set. Not cached on failure.
    // patrol 1452 B2: null is missing, "" is present-but-empty (a
    // sync placeholder / external truncation) — the empty string
    // threw nowhere and cached as an empty history
    const text = await this.bridge.readText(path);
    if (text === null) {
      this.history.set(path, []);
      return [];
    }
    if (text === '') throw new Error(`Page history for ${pageId} is unreadable.`);
    const raw: unknown = JSON.parse(text);
    if (
      !raw ||
      typeof raw !== 'object' ||
      !Array.isArray((raw as { snapshots?: unknown }).snapshots)
    ) {
      throw new Error(`Page history for ${pageId} is unreadable.`);
    }
    const items = (raw as { snapshots: unknown[] }).snapshots;
    const list: Snapshot[] = items.map((item) => {
        if (!item || typeof item !== 'object') {
          throw new Error(`Page history for ${pageId} is unreadable.`);
        }
        const snapshot = item as Partial<Snapshot>;
        const doc = validateDoc(snapshot.doc);
        if (typeof snapshot.id !== 'string' || typeof snapshot.createdAt !== 'number' || !doc.ok) {
          throw new Error(`Page history for ${pageId} is unreadable.`);
        }
        return {
            id: snapshot.id,
            pageId,
            title: String(snapshot.title ?? ''),
            doc: doc.value,
            createdAt: snapshot.createdAt,
            ...(typeof snapshot.name === 'string' && snapshot.name
              ? { name: snapshot.name.slice(0, 200) }
              : {}),
            ...(isRecord(snapshot.properties)
              ? { properties: snapshot.properties as Record<string, PropValue> }
              : {}),
            ...(isRecord(snapshot.extra) ? { extra: snapshot.extra } : {}),
            // wave28: a recorded cover is read back only if it is a
            // cover morrow would accept; anything else (a scheme, a
            // reserved path, a non-string) leaves the field off, so
            // restoring that version leaves the cover as it is
            ...(snapshot.cover === null || validCover(snapshot.cover) !== null
              ? { cover: validCover(snapshot.cover) }
              : {}),
            // wave29: which recorded properties were files, kept only
            // as a bounded list of property ids; anything else leaves
            // the field off and the parent definition decides
            ...(Array.isArray(snapshot.fileProperties) &&
            snapshot.fileProperties.every((id) => typeof id === 'string' && id.length <= 128)
              ? { fileProperties: snapshot.fileProperties.slice(0, 512) }
              : {}),
            // patrol 1152 P1: the version's tag stamp, bounded like
            // fileProperties; absent stays absent (carrier fails closed)
            ...(Array.isArray(snapshot.tags) &&
            snapshot.tags.every((tag) => typeof tag === 'string' && tag.length <= 128)
              ? { tags: boundedSnapshotTags(snapshot.tags) }
              : {}),
        };
      });
    this.history.set(path, list);
    return list;
  }

  // the page is locked again, its key and plain text leave memory
  lockPage(id: PageId): void {
    this.keys.delete(id);
    this.plainTexts.delete(id);
    this.locked.add(id);
  }

  // a new password for a page, its next save is encrypted. S5: the
  // page's existing plaintext attachments are migrated to encrypted
  // blobs first — protecting only the page file left the exhibit
  // bytes and their original names readable in the vault. The
  // session rewrites the references from the returned map and,
  // once the encrypted page is on disk, the unshared originals are
  // removed. Any failure removes the blobs and the key again, so a
  // refused protect changes nothing.
  async protectPage(
    id: PageId,
    password: string,
    state?: WorkspaceState,
  ): Promise<Record<string, string>> {
    const key = await newPageKey(password);
    this.keys.set(id, key);
    this.history.set(this.historyPath(id), []);
    this.historyCleared.delete(id);
    const live = state ?? this.currentState() ?? this.lastState;
    if (!live?.pages[id]) return {};
    try {
      return await this.migratePlainAttachments(id, live, key);
    } catch (error) {
      this.keys.delete(id);
      throw error;
    }
  }

  async migrateAttachments(
    id: PageId,
    state: WorkspaceState,
  ): Promise<Record<string, string>> {
    const key = this.keys.get(id);
    if (!key) throw new Error('Unlock the page before encrypting its attachments.');
    return this.migratePlainAttachments(id, state, key);
  }

  // encrypts every plaintext file the page references (doc, cover,
  // files property) into an opaque-named blob beside the original.
  // Already-encrypted blobs and dangling references are left alone.
  // Originals stay until deleteMigratedOriginals, after the
  // rewritten page has been saved.
  private async migratePlainAttachments(
    id: PageId,
    state: WorkspaceState,
    key: PageKey,
  ): Promise<Record<string, string>> {
    const mapping: Record<string, string> = {};
    const created: string[] = [];
    try {
      for (const ref of new Set(this.pageFileRefs(state, id))) {
        const path = this.currentFileId(ref);
        if (isReservedRef(path) || mapping[path]) continue;
        const data = await this.bridge.readBytes(path);
        if (!data) continue;
        const bytes = new Uint8Array(data);
        if (isEncryptedFileBytes(bytes)) {
          // patrol 1752 P2: a legacy blob this key opens — v1 (name
          // listing decrypted it whole) or unbound v2 (a transplanted
          // header forged its display name) — is re-sealed v3 in
          // place, same path/name/bytes, bound to its basename.
          // Best-effort: a blob under another page's key, a vault
          // that cannot replace in place, or a failed rewrite leaves
          // the legacy blob readable as before; a format upgrade
          // must never keep the page locked.
          if (!isEncryptedFileV3(bytes) && this.bridge.replaceFile) {
            try {
              const opened = await decryptFileBytes(bytes, key, basename(path));
              if (opened) {
                const blob = await encryptFileBytes(
                  opened.data,
                  opened.name,
                  opened.type,
                  key,
                  basename(path),
                );
                await this.bridge.replaceFile(path, blob.buffer as ArrayBuffer);
              }
            } catch {
              // legacy blob stays; the next unlock retries
            }
          }
          continue;
        }
        const plain = unwrapPlainFileBytes(bytes);
        const folder = dirname(path) || ATTACHMENTS_DIR;
        let target = '';
        for (let attempt = 0; attempt < 8 && !target; attempt++) {
          const random = [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
          const candidate = joinPath(folder, `${random}${ENCRYPTED_FILE_SUFFIX}`);
          if (!this.others.has(candidate) && !(await this.bridge.exists(candidate)))
            target = candidate;
        }
        if (!target) throw new Error('Could not find a free name for the encrypted file.');
        // the target name is chosen first: the v3 header binds it
        const blob = await encryptFileBytes(
          plain ? plain.data : data,
          plain ? plain.name : basename(path),
          plain ? plain.type : mimeOf(path),
          key,
          basename(target),
        );
        await this.bridge.createFile(target, blob.buffer as ArrayBuffer);
        created.push(target);
        this.others.add(target);
        this.reserved.add(pathKey(target));
        mapping[path] = target;
      }
    } catch (error) {
      // Astra R4+R5: same reconciliation as putFiles — a blob that
      // could not be rolled back stays indexed and is named, and the
      // original migration error is preserved
      if (created.length) {
        const failed = await this.removeAndReconcile(created);
        if (failed.length)
          throw VaultRepository.cleanupError(
            `${errorMessage(error)} Cleanup also failed; these files could not be removed and remain in the vault: ${VaultRepository.cleanupDetail(failed)}`,
            failed,
            error,
          );
      }
      throw error;
    }
    return mapping;
  }

  // S5: after the rewritten page is saved, a migrated original is
  // removed unless another page — or a kept history snapshot of
  // one — still references it, where it is that page's plaintext
  // attachment and stays.
  async deleteMigratedOriginals(
    mapping: Record<string, string>,
    state: WorkspaceState,
  ): Promise<void> {
    const used = new Set<string>();
    for (const page of Object.values(state.pages))
      for (const ref of this.pageFileRefs(state, page.id)) used.add(this.currentFileId(ref));
    for (const snapshot of await this.allSnapshots()) {
      for (const ref of fileIdsInDoc(snapshot.doc)) used.add(this.currentFileId(ref));
      if (snapshot.cover && !isGradientCover(snapshot.cover))
        used.add(this.currentFileId(snapshot.cover));
      for (const propId of snapshot.fileProperties ?? []) {
        const value = snapshot.properties?.[propId];
        for (const item of Array.isArray(value) ? value : [value])
          if (typeof item === 'string' && item) used.add(this.currentFileId(item));
      }
    }
    const doomed = Object.keys(mapping).filter(
      (path) => !used.has(path) && !isReservedRef(path),
    );
    if (doomed.length === 0) return;
    // Astra R4: a plaintext original that could not be removed stays
    // indexed and is named in the error, never silently unindexed
    const failed = await this.removeAndReconcile(doomed);
    if (failed.length)
      throw VaultRepository.cleanupError(
        `The page is encrypted, but a plaintext attachment could not be removed: ${VaultRepository.cleanupDetail(failed)}`,
        failed,
      );
  }

  // S5: removing encryption also decrypts the page's encrypted
  // attachments in place (plain container, same opaque path), or
  // dropping the key would strand them as unreadable ciphertext.
  // A blob another encrypted page also references stays encrypted —
  // decrypting it would leak that page's attachment. Idempotent: a
  // half-finished run leaves readable files either way and a retry
  // resumes; any failure keeps the key so nothing is stranded.
  async unprotectPage(id: PageId): Promise<void> {
    const key = this.keys.get(id);
    const state = this.currentState() ?? this.lastState;
    if (key && state?.pages[id]) {
      const shared = new Set<string>();
      for (const page of Object.values(state.pages))
        if (page.id !== id && page.encrypted)
          for (const ref of this.pageFileRefs(state, page.id)) shared.add(this.currentFileId(ref));
      for (const ref of this.pageFileRefs(state, id)) {
        const path = this.currentFileId(ref);
        if (isReservedRef(path) || shared.has(path)) continue;
        const data = await this.bridge.readBytes(path);
        if (!data || !isEncryptedFileBytes(new Uint8Array(data))) continue;
        const opened = await decryptFileBytes(new Uint8Array(data), key, basename(path));
        if (!opened)
          throw new Error('An encrypted attachment could not be decrypted; encryption kept.');
        if (!this.bridge.replaceFile)
          throw new Error('This vault cannot decrypt attachments in place; encryption kept.');
        const plain = wrapPlainFileBytes(opened.data, opened.name, opened.type);
        await this.bridge.replaceFile(path, plain.buffer as ArrayBuffer);
      }
    }
    this.keys.delete(id);
    this.plainTexts.delete(id);
  }

  private pageFileRefs(state: WorkspaceState, id: PageId): string[] {
    const page = state.pages[id];
    if (!page) return [];
    const parent = page.parentId ? state.pages[page.parentId] : undefined;
    const propertyFiles =
      parent?.kind === 'database' && parent.database
        ? fileIdsInProperties(parent.database, page.properties)
        : [];
    return fileRefsOf(state.docs[id], page.cover, page.kind === 'canvas', propertyFiles);
  }

  // decrypts a locked page and reads it as if it had just been loaded
  async unlockPage(
    id: PageId,
    password: string,
    state: WorkspaceState,
  ): Promise<
    Result<{
      page: PageMeta;
      doc: DocNode;
      database?: PageMeta;
      migrated?: Record<string, string>;
    }>
  > {
    const text = this.texts.get(id);
    const placement = this.layout.get(id);
    const base = state.pages[id];
    if (!text || !placement?.file || !base) return fail('This page is not on disk.');
    const opened = await decryptPage(text, password);
    if (!opened) return fail('That password is not right.');
    const read = this.readFile(placement.file, opened.plain, base, state, this.layout);
    if (!read.ok) return fail('The page was decrypted but could not be read.');
    // S5: a page protected before attachment encryption (or one
    // that picked an existing plaintext file as cover/attachment)
    // still references plaintext bytes. Migrate them now the key
    // is in hand; a failure keeps the page locked rather than
    // unlocking it over plaintext it claims is encrypted.
    const page = { ...read.page, encrypted: true };
    const live: WorkspaceState = {
      pages: { ...state.pages, [id]: page },
      docs: { ...state.docs, [id]: read.doc },
    };
    let migrated: Record<string, string>;
    try {
      migrated = await this.migratePlainAttachments(id, live, opened.pageKey);
    } catch (error) {
      return fail(
        `The page was decrypted, but its plaintext attachments could not be encrypted: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    let doc = read.doc;
    if (Object.keys(migrated).length > 0) {
      const map = (fileId: string) => migrated[this.currentFileId(fileId)];
      doc = mapFileIdsInDoc(doc, map);
      if (page.cover && map(page.cover)) page.cover = map(page.cover)!;
      const parent = page.parentId ? live.pages[page.parentId] : undefined;
      if (parent?.kind === 'database' && parent.database)
        page.properties = mapPropertyFileIds(parent.database, page.properties, map).properties;
    }
    this.keys.set(id, opened.pageKey);
    this.plainTexts.set(id, opened.plain);
    if (read.source) this.sources.set(id, read.source);
    this.locked.delete(id);
    // wave43: read.database carries select options the row's values
    // taught the schema; dropping it left a dangling option id whose
    // frontmatter key was already deleted, so the next save lost the
    // value. Load and external change both keep it — unlock must too
    return ok({
      page,
      doc,
      ...(read.database ? { database: read.database } : {}),
      ...(Object.keys(migrated).length > 0 ? { migrated } : {}),
    });
  }

  // null when the page's newest version already holds exactly this
  private async historyOp(snapshot: Snapshot): Promise<VaultOp | null> {
    const existing = await this.historyOf(snapshot.pageId);
    const content = (item: Snapshot) =>
      JSON.stringify([
        item.title,
        item.doc,
        item.properties ?? {},
        item.extra ?? {},
        item.cover ?? null,
        item.fileProperties ?? null,
      ]);
    const newest = existing.reduce<Snapshot | null>(
      (latest, item) => (!latest || item.createdAt > latest.createdAt ? item : latest),
      null,
    );
    if (newest && content(newest) === content(snapshot)) return null;
    const list = [...existing, snapshot];
    const prune = new Set(snapshotsToPrune(list));
    const kept = list.filter((item) => !prune.has(item.id)).sort((a, b) => a.createdAt - b.createdAt);
    return this.writeHistory(snapshot.pageId, kept);
  }

  private writeHistory(pageId: PageId, kept: Snapshot[]): VaultOp {
    // patrol 1452 P2: bound tags on the write side too — read-back
    // already drops filler past 512 and any tag past 128 chars
    // (losing the stamp with it), so writing unbounded only bloats
    // the history file toward the MCP size cap. The stamp survives
    // boundedSnapshotTags; truncating a long tag preserves more
    // than the read side's drop-the-field rule would.
    const bounded = kept.map((snapshot) =>
      snapshot.tags
        ? { ...snapshot, tags: boundedSnapshotTags(snapshot.tags).map((tag) => tag.slice(0, 128)) }
        : snapshot,
    );
    this.history.set(this.historyPath(pageId), bounded);
    const text = JSON.stringify({
      version: 1,
      snapshots: bounded.map(({ pageId: _pageId, ...rest }) => rest),
    });
    return { op: 'write', path: this.historyPath(pageId), text };
  }

  async changeSnapshot(pageId: PageId, id: string, change: { name: string } | null): Promise<void> {
    const existing = await this.historyOf(pageId);
    if (!existing.some((item) => item.id === id)) return;
    const kept = existing.flatMap((item) => {
      if (item.id !== id) return [item];
      if (!change) return [];
      const { name: _old, ...rest } = item;
      return [change.name.trim() ? { ...rest, name: change.name.trim().slice(0, 200) } : rest];
    });
    const [result] = await this.bridge.apply([this.writeHistory(pageId, kept)]);
    if (result && !result.ok) throw new Error(result.message);
  }

  private async keepDiskVersion(pageId: PageId, text: string): Promise<void> {
    // a version of an encrypted page is never kept as plain text
    if (isEncryptedText(text) || this.lastState?.pages[pageId]?.encrypted) return;
    const page = this.lastState?.pages[pageId];
    const read = page?.kind === 'canvas' ? null : readPageText(text);
    const doc = page?.kind === 'canvas' ? safeCanvas(text) : markdownToDoc(read!.body);
    if (!doc) return;
    // patrol 1152 P1 + 1611 audit: stamp from the disk text, extra
    // included — a kept disk version judged by memory's stamps
    // could quote at the wrong level. The audit found the fallback
    // still doing exactly that: a canvas page (no frontmatter read)
    // and a broken-frontmatter file both kept external wording
    // under the memory stamp, and a disk stamp claiming below the
    // page's own level was trusted unreviewed (the applyExternal
    // downgrade guard never sees this path). Fail closed: the
    // kept version's stamp is the higher of the disk claim and the
    // page's current level (unmarked = L3), written as an l-tag —
    // tags are stamp-only, restore never writes them back. Canvas
    // and unreadable frontmatter have no disk claim at all: L3.
    const stampRank = (extra: Record<string, unknown>, tags: string[]): number | null => {
      let best: number | null = null;
      const consider = (rank: number) => {
        if (best === null || rank > best) best = rank;
      };
      for (const [key, value] of Object.entries(extra)) {
        if (key.toLowerCase() !== 'classification') continue;
        for (const entry of Array.isArray(value) ? value : [value]) {
          if (entry === null || entry === undefined) continue;
          const raw = String(entry).trim().toUpperCase();
          if (!raw) continue;
          consider(/^L[0-3]$/.test(raw) ? Number(raw[1]) : 3);
        }
      }
      for (const tag of tags) {
        const t = tag.trim().toLowerCase().replace(/^#/, '');
        if (/^l[0-3]$/.test(t)) consider(Number(t[1]));
      }
      return best;
    };
    const disk = read && !read.error ? { extra: read.extra, tags: read.tags } : null;
    const base = disk ?? (page ? { extra: page.extra, tags: page.tags } : null);
    const pageRank = page ? (stampRank(page.extra, page.tags) ?? 3) : 0;
    const diskRank = disk ? stampRank(disk.extra, disk.tags) : null;
    const finalRank = disk ? Math.max(diskRank ?? 3, pageRank) : 3;
    const tags = base ? [...base.tags] : [];
    if (!tags.some((tag) => tag.trim().toLowerCase().replace(/^#/, '') === `l${finalRank}`))
      tags.push(`l${finalRank}`);
    const snapshot: Snapshot = {
      id: this.newId(),
      pageId,
      // the title as the file on disk had it, judged at the stamp
      // above; memory's title only when the disk text had none
      title: read && !read.error && read.title ? read.title : (page?.title ?? ''),
      doc,
      createdAt: Date.now(),
      // the cover as the file on disk had it, not as memory last saw it
      cover: read && !read.error ? read.cover : (page?.cover ?? null),
      ...(base ? { extra: base.extra, tags } : { tags }),
    };
    const op = await this.historyOp(snapshot);
    if (op) await this.bridge.apply([op]);
  }

  async listSnapshots(pageId: PageId): Promise<Snapshot[]> {
    return [...(await this.historyOf(pageId))].sort((a, b) => b.createdAt - a.createdAt);
  }

  async allSnapshots(): Promise<Snapshot[]> {
    // patrol 1412 B2 + 1552 residual: the bridge contract is now
    // "only a genuinely missing dir lists as []" (1452), so a
    // listing failure is unreadable history and rethrows as-is —
    // the old exists() check could not tell missing from
    // unreachable (.morrow a plain file: list throws, exists says
    // false) and swallowed the error back into an empty set
    const files = await this.bridge.listFiles(HISTORY_DIR);
    const all: Snapshot[] = [];
    for (const file of files) {
      const id = basename(stripExtension(file.path));
      // read the file that is actually there: gone.JSON is history
      // too, and historyOf(id) alone would look for gone.json
      all.push(...(await this.historyOf(id, file.path)));
    }
    return all;
  }

  // ---- images and files, stored in the attachments folder and referenced by their path

  // Astra R4 (2026-12-22): remove files one result at a time and keep
  // disk and the `others` index in agreement. A path leaves `others`
  // only when its removal is confirmed — an ok result, or a failed /
  // unknown outcome reconciled by the file actually being gone. The
  // bridge stops a batch at the first failure, so paths with no result
  // were never attempted (or the batch was rejected wholesale and the
  // outcome is unknown): those are reconciled, then attempted on their
  // own so one bad file cannot strand the rest. Only paths the caller
  // named reach here — files this batch just wrote, or an explicit
  // delete list — never a scan for unreferenced files, so cleaning up
  // cannot delete a file another page references. Returns the failures
  // with their paths; retained files stay in `others`, stay listed in
  // Files, and can be removed from there once the cause is fixed.
  private async removeAndReconcile(
    paths: string[],
  ): Promise<Array<{ path: string; message: string }>> {
    const unique = [...new Set(paths)];
    const failed: Array<{ path: string; message: string }> = [];
    const gone = async (path: string): Promise<boolean> => {
      try {
        return !(await this.bridge.exists(path));
      } catch {
        return false; // cannot confirm: treat as still there
      }
    };
    const attemptOne = async (path: string): Promise<string | null> => {
      let message: string;
      try {
        const [result] = await this.bridge.apply([{ op: 'remove', path }]);
        if (result?.ok) return null;
        message = result ? result.message : 'the vault gave no result for the removal';
      } catch (error) {
        message = errorMessage(error);
      }
      return (await gone(path)) ? null : message;
    };
    let results: VaultOpResult[] | null = null;
    let batchMessage = '';
    try {
      results = await this.bridge.apply(unique.map((path) => ({ op: 'remove' as const, path })));
    } catch (error) {
      batchMessage = errorMessage(error);
    }
    for (let i = 0; i < unique.length; i++) {
      const path = unique[i]!;
      const result = results?.[i];
      if (result?.ok) {
        this.others.delete(path);
        continue;
      }
      if (result) {
        // an explicit refusal is not retried blind; reconcile only
        if (await gone(path)) this.others.delete(path);
        else failed.push({ path, message: result.message });
        continue;
      }
      if (results === null && (await gone(path))) {
        this.others.delete(path);
        continue;
      }
      const message = await attemptOne(path);
      if (message === null) this.others.delete(path);
      else
        failed.push({
          path,
          message: batchMessage ? `${batchMessage}; retry: ${message}` : message,
        });
    }
    if (unique.length) this.fileListeners.forEach((listener) => listener());
    return failed;
  }

  private static cleanupDetail(failed: Array<{ path: string; message: string }>): string {
    return failed.map((failure) => `${failure.path} (${failure.message})`).join(', ');
  }

  private static cleanupError(
    text: string,
    failed: Array<{ path: string; message: string }>,
    cause?: unknown,
  ): Error {
    const error = new Error(text, cause === undefined ? undefined : { cause });
    (error as Error & { failedPaths: string[] }).failedPaths = failed.map(
      (failure) => failure.path,
    );
    return error;
  }

  // the folder new files go in, for the page they were added to
  private attachmentFolder(place?: FilePlace): string {
    const placement = place?.pageId ? this.layout.get(place.pageId) : undefined;
    // a page not saved yet has no folder, its files go where the vault keeps them
    if (!place || place.layout === 'vault' || !placement) return ATTACHMENTS_DIR;
    const file = placement.file ?? `${placement.folder}.md`;
    if (isInTrash(file)) return ATTACHMENTS_DIR;
    if (place.layout === 'beside') return joinPath(dirname(file), ATTACHMENTS_DIR);
    return joinPath(ATTACHMENTS_DIR, safeFileName(basename(placement.folder), 80));
  }

  async putFiles(files: StoredFile[], place?: FilePlace): Promise<FileMeta[]> {
    const folder = this.attachmentFolder(place);
    // S5: files added to an encrypted page are encrypted with its
    // key under an opaque name. A locked encrypted page refuses —
    // writing plaintext beside its ciphertext is the leak this
    // closes. The key alone decides (protect sets it before the
    // page flag flips), the flag only gates the locked case.
    const ownerKey = place?.pageId ? this.keys.get(place.pageId) : undefined;
    const owner = place?.pageId
      ? (this.currentState() ?? this.lastState)?.pages[place.pageId]
      : undefined;
    if (!ownerKey && owner?.encrypted)
      throw new Error('Unlock the page before adding files to it.');
    const metas: FileMeta[] = [];
    try {
    for (const file of files) {
      if (ownerKey) {
        let path = '';
        for (let attempt = 0; attempt < 8 && !path; attempt++) {
          const random = [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
          const candidate = joinPath(folder, `${random}${ENCRYPTED_FILE_SUFFIX}`);
          if (!this.others.has(candidate) && !(await this.bridge.exists(candidate)))
            path = candidate;
        }
        if (!path) throw new Error('Could not find a free name for the encrypted file.');
        // the opaque name is chosen first: the v3 header binds it
        const blob = await encryptFileBytes(
          file.data,
          file.meta.name,
          file.meta.type,
          ownerKey,
          basename(path),
        );
        await this.bridge.createFile(path, blob.buffer as ArrayBuffer);
        this.others.add(path);
        this.reserved.add(pathKey(path));
        this.reserved.add(pathKey(folder));
        metas.push({ ...file.meta, id: path });
        continue;
      }
      const dot = file.meta.name.lastIndexOf('.');
      // wave23: "x.png." kept a trailing dot Windows strips, aliasing
      // another file; only a clean extension survives
      const rawExt = dot > 0 ? file.meta.name.slice(dot).toLowerCase() : '';
      const ext = /^\.[a-z0-9]{1,9}$/.test(rawExt) ? rawExt : '';
      const base = safeFileName(dot > 0 ? file.meta.name.slice(0, dot) : file.meta.name, 80);
      let path = joinPath(folder, `${base}${ext}`);
      for (let n = 2; this.others.has(path) || (await this.bridge.exists(path)); n++) {
        path = joinPath(folder, `${base} ${n}${ext}`);
      }
      await this.bridge.createFile(path, file.data);
      this.others.add(path);
      this.reserved.add(pathKey(path));
      this.reserved.add(pathKey(folder));
      metas.push({ ...file.meta, id: path, name: basename(path) });
    }
    } catch (error) {
      // NO-GO 4 / Astra R4+R5: a mid-batch failure removes the files
      // already written in this batch instead of orphaning them
      // without metas; a cleanup failure is reported with the paths
      // that remain, and never replaces the original error
      if (metas.length) {
        const failed = await this.removeAndReconcile(metas.map((meta) => meta.id));
        if (failed.length)
          throw VaultRepository.cleanupError(
            `${errorMessage(error)} Cleanup also failed; these files could not be removed and remain in the vault: ${VaultRepository.cleanupDetail(failed)}`,
            failed,
            error,
          );
      }
      throw error;
    }
    return metas;
  }

  currentFileId(id: FileId): FileId {
    return movedPath(this.fileMoves, id);
  }

  async getFile(id: FileId): Promise<StoredFile | null> {
    const path = this.currentFileId(id);
    // wave23: references into .morrow/.trash are never attachments
    if (isReservedRef(path)) return null;
    const data = await this.bridge.readBytes(path);
    if (!data) return null;
    const bytes = new Uint8Array(data);
    // S5: an encrypted blob reads only under an unlocked page's key
    // (whichever page owns it — GCM rejects the rest); locked or
    // tampered reads as missing, never as ciphertext or garbage
    if (isEncryptedFileBytes(bytes)) {
      for (const key of this.keys.values()) {
        const opened = await decryptFileBytes(bytes, key, basename(path));
        if (opened)
          return {
            meta: {
              id: path,
              name: opened.name,
              type: opened.type,
              size: opened.data.byteLength,
              createdAt: 0,
            },
            data: opened.data,
          };
      }
      return null;
    }
    const plain = unwrapPlainFileBytes(bytes);
    if (plain)
      return {
        meta: {
          id: path,
          name: plain.name,
          type: plain.type,
          size: plain.data.byteLength,
          createdAt: 0,
        },
        data: plain.data,
      };
    return {
      meta: { id: path, name: basename(path), type: mimeOf(path), size: data.byteLength, createdAt: 0 },
      data,
    };
  }

  // patrol 1732/1752 P2: name-only read. A v2/v3 blob seals its
  // header at the front (v3 bound to the basename) and a plain
  // container carries it there, so a bounded prefix suffices; only
  // a legacy v1 blob not yet re-sealed on unlock still needs the
  // full decrypt. Locked or tampered reads null, exactly like
  // getFile.
  async storedFileName(id: FileId): Promise<string | null> {
    const path = this.currentFileId(id);
    if (isReservedRef(path)) return null;
    const prefix = this.bridge.readBytesPrefix
      ? await this.bridge.readBytesPrefix(path, 64 * 1024).catch(() => null)
      : null;
    if (prefix) {
      const bytes = new Uint8Array(prefix);
      const plain = plainFileHeader(bytes);
      if (plain) return plain.name;
      if (hasSealedFileHeader(bytes)) {
        for (const key of this.keys.values()) {
          const header = await decryptFileHeader(bytes, key, basename(path));
          if (header) return header.name;
        }
        return null;
      }
      if (!isEncryptedFileBytes(bytes)) return basename(path);
      // v1: fall through to the whole-blob read
    }
    const file = await this.getFile(id);
    return file?.meta.name ?? null;
  }

  fileUrl(id: FileId): string | null {
    const path = this.currentFileId(id);
    if (isReservedRef(path)) return null;
    // S5: no direct disk url for an encrypted blob — renderers fall
    // back to decrypted bytes, which a locked page cannot produce
    if (isEncryptedFilePath(path)) return null;
    return this.bridge.fileUrl(path);
  }

  async replaceFile(id: FileId, data: ArrayBuffer): Promise<void> {
    if (!this.bridge.replaceFile) throw new Error('This vault cannot change files in place.');
    const path = this.currentFileId(id);
    if (isReservedRef(path)) throw new Error('That file is not an attachment.');
    // S5: rewriting an encrypted attachment (a highlighted pdf)
    // re-encrypts under the key that opened it, keeping its
    // name/type; with no unlocked key it refuses instead of
    // overwriting ciphertext with plaintext
    const existing = await this.bridge.readBytes(path);
    if (existing && isEncryptedFileBytes(new Uint8Array(existing))) {
      for (const key of this.keys.values()) {
        const opened = await decryptFileBytes(new Uint8Array(existing), key, basename(path));
        if (opened) {
          const blob = await encryptFileBytes(data, opened.name, opened.type, key, basename(path));
          await this.bridge.replaceFile(path, blob.buffer as ArrayBuffer);
          return;
        }
      }
      throw new Error('Unlock the page before changing its encrypted file.');
    }
    const plain = existing ? unwrapPlainFileBytes(new Uint8Array(existing)) : null;
    if (plain) {
      const blob = wrapPlainFileBytes(data, plain.name, plain.type);
      await this.bridge.replaceFile(path, blob.buffer as ArrayBuffer);
      return;
    }
    await this.bridge.replaceFile(path, data);
  }

  // the files in every attachments folder: the vault's own, and those beside notes
  async listFiles(): Promise<FileMeta[]> {
    const folders = new Set([ATTACHMENTS_DIR]);
    for (const path of this.others) {
      const parts = path.split('/');
      const at = parts.findIndex((part) => part.toLowerCase() === ATTACHMENTS_DIR);
      if (at > 0 && at < parts.length - 1) folders.add(parts.slice(0, at + 1).join('/'));
    }
    const seen = new Set<string>();
    const files: Array<{ path: string; size: number; mtime: number }> = [];
    for (const folder of folders) {
      if (isInTrash(folder)) continue;
      for (const file of await this.bridge.listFiles(folder).catch(() => [])) {
        if (seen.has(file.path) || !isAttachmentFolder(dirname(file.path))) continue;
        seen.add(file.path);
        files.push(file);
      }
    }
    return files.map((file) => ({
      id: file.path,
      name: basename(file.path),
      type: mimeOf(file.path),
      size: file.size,
      createdAt: file.mtime,
    }));
  }

  async deleteFiles(ids: FileId[]): Promise<void> {
    // wave23: deleting a page must never delete .morrow or .trash
    // through a crafted file reference
    const paths = ids.map((id) => this.currentFileId(id)).filter((path) => !isReservedRef(path));
    if (paths.length === 0) return;
    // Astra R4: reconcile disk and `others` per file first; only then
    // report every path that could not be removed
    const failed = await this.removeAndReconcile(paths);
    if (failed.length)
      throw VaultRepository.cleanupError(
        `These files could not be removed and remain in the vault: ${VaultRepository.cleanupDetail(failed)}`,
        failed,
      );
  }

  close(): void {
    this.stopWatching?.();
    this.stopWatching = null;
  }

  onExternalChange(listener: (patch: ExternalPatch) => PageId[]): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onFilesChange(listener: () => void): () => void {
    this.fileListeners.add(listener);
    return () => this.fileListeners.delete(listener);
  }

  // ---- edits made by other apps, sync tools or git

  private onChanges(changes: VaultChange[]): void {
    if (this.saving > 0) {
      this.held.push(...changes);
      return;
    }
    // files that are not pages, which Files lists, are read again there
    if (changes.some((change) => change.other && !isHiddenPath(change.path)))
      queueMicrotask(() => this.fileListeners.forEach((listener) => listener()));
    const state = this.currentState() ?? this.lastState;
    if (!state || this.listeners.size === 0) return;
    const result = this.readChanges(changes, state);
    if (!result) return;
    let accepted: PageId[] = [];
    for (const listener of this.listeners) accepted = listener(result.patch);
    result.commit(new Set(accepted));
  }

  readChanges(
    changes: VaultChange[],
    state: WorkspaceState,
  ): { patch: ExternalPatch; commit: (accepted: Set<PageId>) => void } | null {
    const latest = new Map<string, VaultChange>();
    for (const change of changes) {
      if (isHiddenPath(change.path)) continue;
      // wave24: .morrow-move-* churn is this save's own step-aside,
      // held watcher reports of it must not mint a duplicate page;
      // a truly stranded one is recovered at load, not live
      if (hasStrandedMoveSegment(change.path)) continue;
      latest.set(change.path, change);
    }
    const arrived: string[] = [];
    for (const change of latest.values()) {
      if (!change.other) continue;
      if (change.text === null) {
        this.others.delete(change.path);
        this.reserved.delete(pathKey(change.path));
      } else {
        if (!this.others.has(change.path)) arrived.push(change.path);
        this.others.add(change.path);
        this.reserved.add(pathKey(change.path));
      }
    }
    // a path that disappeared may have been a folder of pages
    const pageChanges = [...latest.values()].filter(
      (change) => (change.dir && change.text === null) || (!change.other && isPageFile(change.path)),
    );
    // sync brings files one at a time, so a picture can arrive after the note showing it. a note naming a
    // file that just arrived is read again from the text it already has, to find it
    const again = new Set<string>();
    for (const [id, text] of this.notesNaming(arrived)) {
      const file = this.layout.get(id)?.file;
      if (!file || latest.has(file)) continue;
      again.add(file);
      pageChanges.push({ path: file, text, mtime: 0, birthtime: 0 });
    }
    if (pageChanges.length === 0) return null;

    const byFile = new Map<string, PageId>();
    for (const [id, placement] of this.layout)
      if (placement.file) byFile.set(placement.file.toLowerCase(), id);
    const layout = new Map(this.layout);
    const pages = new Map<PageId, PageMeta>();
    const docs: Record<PageId, DocNode> = {};
    const removed = new Set<PageId>();
    const unreadable = new Set<PageId>();
    const readable = new Set<PageId>();
    const texts = new Map<PageId, string>();
    const sources = new Map<PageId, PageSource | null>();
    const becameFolders = new Set<PageId>();
    const pageOf = (id: PageId) => pages.get(id) ?? state.pages[id];

    // gone: a removed file whose text shows up at a new path is a rename and keeps its page
    const deleted = pageChanges.filter((change) => change.text === null);
    const written = pageChanges.filter((change) => change.text !== null && !change.dir);
    const moves = new Map<string, PageId>();
    for (const change of deleted) {
      const lower = change.path.toLowerCase();
      const inside = (path: string) => {
        const candidate = path.toLowerCase();
        return candidate === lower || candidate.startsWith(`${lower}/`);
      };
      // a page's note sits beside its subpage folder, so the folder going away only removes what was in it
      const ids = change.dir
        ? [...this.layout].filter(([, p]) => (p.file ? inside(p.file) : inside(p.folder))).map(([id]) => id)
        : [byFile.get(lower)].filter((id): id is PageId => id !== undefined);
      for (const id of ids) {
        const text = this.texts.get(id);
        const target =
          text !== undefined
            ? written.find(
                (candidate) =>
                  candidate.text === text &&
                  !byFile.has(candidate.path.toLowerCase()) &&
                  !moves.has(candidate.path),
              )
            : undefined;
        if (target) {
          moves.set(target.path, id);
          continue;
        }
        const hasChildren = childrenOf(state.pages, id, true).some((child) => !ids.includes(child.id));
        if (hasChildren && !change.dir) {
          becameFolders.add(id);
          layout.set(id, { file: null, folder: this.layout.get(id)!.folder });
          docs[id] = emptyDoc();
          pages.set(id, { ...state.pages[id]!, updatedAt: change.mtime || Date.now() });
          texts.delete(id);
        } else removed.add(id);
      }
    }

    const ownerOf = (folder: string): PageId | null => {
      const lower = folder.toLowerCase();
      for (const [id, placement] of layout)
        if (placement.folder.toLowerCase() === lower && !removed.has(id)) return id;
      return null;
    };
    const ensureFolder = (folder: string): PageId | null => {
      if (!folder || folder === TRASH_DIR) return null;
      const known = ownerOf(folder);
      if (known) return known;
      const parentId = ensureFolder(dirname(folder));
      const id = this.newId();
      const now = Date.now();
      pages.set(
        id,
        newPageMeta({
          id,
          parentId,
          title: basename(folder),
          createdAt: now,
          order: Number.MAX_SAFE_INTEGER,
        }),
      );
      docs[id] = emptyDoc();
      layout.set(id, { file: null, folder });
      becameFolders.add(id);
      return id;
    };

    for (const change of written) {
      const text = change.text!;
      const ours = this.wroteAt.get(change.path.toLowerCase());
      if (ours !== undefined && change.mtime > 0 && change.mtime < ours) continue;
      const known = byFile.get(change.path.toLowerCase()) ?? moves.get(change.path);
      const reread = again.has(change.path);
      // wave24: checked before the unchanged-text shortcut — invalid
      // bytes can lossy-render to exactly the current text (a file
      // legitimately holding U+FFFD), and keeping the page writable
      // would let the next save overwrite the original bytes
      if (
        known !== undefined &&
        !change.invalidUtf8 &&
        text === this.texts.get(known) &&
        !moves.has(change.path) &&
        !reread
      )
        continue;
      const folder = stripExtension(change.path);
      const parentFolder = dirname(folder);
      let id = known;
      if (id === undefined) {
        // a note appearing next to a folder page becomes that folder's note
        const folderPage = ownerOf(folder);
        id = folderPage && layout.get(folderPage)?.file === null ? folderPage : this.newId();
      }
      const current = pageOf(id);
      const parentId = parentFolder === TRASH_DIR ? (current?.parentId ?? null) : ensureFolder(parentFolder);
      const base =
        current ??
        newPageMeta({
          id,
          parentId,
          createdAt: change.birthtime || Date.now(),
          order: Number.MAX_SAFE_INTEGER,
        });
      // a note read again is unchanged, so it keeps the time it was last changed
      const updatedAt = reread ? base.updatedAt : change.mtime || Date.now();
      const page: PageMeta = { ...base, parentId, updatedAt };
      if (parentFolder === TRASH_DIR) page.trashedAt = page.trashedAt ?? Date.now();
      else if (dirname(this.layout.get(id)?.folder ?? '') === TRASH_DIR) page.trashedAt = null;
      layout.set(id, { file: change.path, folder });
      texts.set(id, text);
      if (change.invalidUtf8) {
        // shown read only with its old meta, lossy text never parsed;
        // a page first seen this way is named for its file
        pages.set(id, current ? page : { ...page, title: basename(folder) });
        unreadable.add(id);
        readable.delete(id);
        continue;
      }
      const read = this.readFile(change.path, text, page, state, layout);
      if (read.ok) {
        pages.set(id, read.page);
        if (read.database && !pages.has(read.database.id)) pages.set(read.database.id, read.database);
        docs[id] = read.doc;
        sources.set(id, read.source);
        if (this.locked.has(id)) readable.add(id);
      } else {
        pages.set(id, { ...page, encrypted: isEncryptedText(text) || page.encrypted });
        unreadable.add(id);
      }
    }

    if (pages.size === 0 && removed.size === 0) return null;
    const patch: ExternalPatch = {
      pages: [...pages.values()],
      docs,
      removed: [...removed],
      unreadable: [...unreadable],
      readable: [...readable],
    };
    return {
      patch,
      commit: (accepted) => {
        for (const id of accepted) {
          if (removed.has(id)) {
            this.layout.delete(id);
            this.texts.delete(id);
            this.sources.delete(id);
            this.folderOnly.delete(id);
            this.locked.delete(id);
            continue;
          }
          const placement = layout.get(id);
          if (placement) this.layout.set(id, placement);
          if (becameFolders.has(id)) this.folderOnly.add(id);
          else this.folderOnly.delete(id);
          if (texts.has(id)) this.texts.set(id, texts.get(id)!);
          else if (becameFolders.has(id)) this.texts.delete(id);
          const source = sources.get(id);
          if (source) this.sources.set(id, source);
          if (unreadable.has(id)) this.locked.add(id);
          if (readable.has(id)) this.locked.delete(id);
        }
        // registry ids for new pages are written with the next save
        if (patch.pages.some((page) => !this.registryHas(page.id))) this.registryDirty = true;
      },
    };
  }

  // the notes whose text names one of these files, the way a picture or a link to it would
  private notesNaming(paths: string[]): Map<PageId, string> {
    const found = new Map<PageId, string>();
    if (paths.length === 0) return found;
    const names = new Set<string>();
    for (const path of paths) {
      const name = basename(path).toLowerCase();
      names.add(name);
      names.add(encodeURIComponent(name).toLowerCase());
    }
    for (const [id, text] of this.texts) {
      // wave24: a locked page's stored text may be a lossy rendering
      // of non-UTF-8 bytes; rereading it would parse that rendering
      // and unlock the page over the original bytes
      if (this.locked.has(id)) continue;
      if (!isPageFile(this.layout.get(id)?.file ?? '') || isEncryptedText(text)) continue;
      const lower = text.toLowerCase();
      for (const name of names)
        if (lower.includes(name)) {
          found.set(id, text);
          break;
        }
    }
    return found;
  }

  private registryHas(id: PageId): boolean {
    if (!this.registryText) return false;
    try {
      return [...readRegistry(JSON.parse(this.registryText)).values()].some((entry) => entry.id === id);
    } catch {
      return false;
    }
  }

  private readFile(
    path: string,
    text: string,
    base: PageMeta,
    state: WorkspaceState,
    layout: Map<PageId, Placement>,
  ):
    | { ok: true; page: PageMeta; doc: DocNode; source: PageSource | null; database?: PageMeta }
    | { ok: false } {
    if (text.length > MAX_PAGE_BYTES || isEncryptedText(text)) return { ok: false };
    const folder = stripExtension(path);
    const name = basename(folder);
    const parent = base.parentId ? state.pages[base.parentId] : undefined;
    const dailyDate = parent?.kind === 'journal' && DATE_NAME.test(name) ? name : null;
    const merged = { ...state, pages: { ...state.pages, [base.id]: base } };
    const resolver = makeResolver(merged, layout, this.sources);
    if (extension(path) === 'canvas') {
      try {
        const data = readCanvas(JSON.parse(text || '{}'), (target) =>
          resolver.byPath(stripExtension(target)),
        );
        if (!data) return { ok: false };
        return {
          ok: true,
          // S2: the file on disk decides encryption, not the retained
          // meta — a plaintext swap must surface as plaintext (the
          // session then quarantines its stamps), never as an
          // "encrypted" page carrying a readable doc
          // S9: the file's synthetic stamp is the canvas's extra;
          // a stamp the file no longer carries does not ride along
          page: {
            ...base,
            kind: 'canvas',
            title: name,
            encrypted: false,
            extra: data.synthetic
              ? { ...base.extra, synthetic: true }
              : Object.fromEntries(
                  Object.entries(base.extra).filter(([k]) => k.toLowerCase() !== 'synthetic'),
                ),
          },
          doc: canvasDoc(data),
          source: null,
        };
      } catch {
        return { ok: false };
      }
    }
    const read = readPageText(text);
    if (read.error) return { ok: false };
    const page: PageMeta = {
      ...base,
      encrypted: false, // S2: file decides, see canvas branch above
      title: read.title ?? impliedTitle(name, dailyDate),
      icon: read.icon,
      cover: read.cover,
      kind: read.kind ?? 'page',
      tags: read.tags,
      database: read.database,
      dailyDate,
      properties: {},
      extra: read.extra,
    };
    // select values the database has not seen become options of a copy, the state itself is never changed here
    let database: PageMeta | undefined;
    if (parent?.kind === 'database' && parent.database) {
      const copy = structuredClone(parent.database);
      takeProperties(copy, page.extra, page.properties, this.newId);
      const added = copy.properties.some(
        (prop, i) => prop.options.length !== parent.database!.properties[i]!.options.length,
      );
      if (added) database = { ...parent, database: copy };
    }
    const index = new Map([...this.others].map((other) => [other.toLowerCase(), other]));
    const names = new Map<string, string[]>();
    for (const other of this.others)
      names.set(basename(other).toLowerCase(), [...(names.get(basename(other).toLowerCase()) ?? []), other]);
    const dir = dirname(path);
    const doc = markdownToDoc(
      read.body,
      parseOptions(dir, resolver, (href) => resolveFile(dir, href, index, names)),
    );
    const valid = validateDoc(doc);
    if (!valid.ok) return { ok: false };
    return { ok: true, page, doc: valid.value, source: read.source, ...(database ? { database } : {}) };
  }
}

function linksTo(doc: DocNode, ids: Set<PageId>): boolean {
  if (ids.size === 0) return false;
  let found = false;
  walk(doc, (node) => {
    if (found) return false;
    if (node.type === 'pageLink' && typeof node.attrs?.id === 'string' && ids.has(node.attrs.id))
      found = true;
    if (node.type === 'canvas' && Array.isArray(node.attrs?.nodes)) {
      for (const item of node.attrs.nodes as Array<{ type?: string; pageId?: string }>) {
        if (item.type === 'page' && item.pageId && ids.has(item.pageId)) found = true;
      }
    }
    return !found;
  });
  return found;
}

// the vault paths of the pictures and files a page shows: in its
// words, as its cover, on a canvas, or in a files property (wave29)
function fileRefsOf(
  doc: DocNode | undefined,
  cover: string | null,
  canvas: boolean,
  propertyFiles: string[] = [],
): string[] {
  const refs = [...(cover && !isGradientCover(cover) ? [cover] : []), ...propertyFiles];
  if (!doc) return refs;
  if (canvas) {
    const data = canvasFromDoc(doc);
    for (const node of data.nodes) if (node.type === 'file') refs.push(node.file);
    for (const item of data.keptNodes ?? [])
      if (
        item !== null &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'file' &&
        typeof (item as { file?: unknown }).file === 'string'
      )
        refs.push((item as { file: string }).file);
    return refs;
  }
  return [...refs, ...fileIdsInDoc(doc).filter(Boolean)];
}

// rewrites [[links]] in a file morrow has not otherwise touched, outside code
export function retargetLinks(body: string, newTarget: (target: string) => string | null): string {
  let fenced = false;
  return body
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced || !line.includes('[[')) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, index) =>
          index % 2 === 1
            ? part
            : part.replace(WIKI_LINK, (match, bang: string, inner: string) => {
                const link = parseWikiLink(inner, bang === '!');
                const target = newTarget(link.target);
                if (!target || target === link.target) return match;
                const rest = inner.slice(inner.indexOf(link.target) + link.target.length);
                return `${bang}[[${target}${rest}]]`;
              }),
        )
        .join('');
    })
    .join('\n');
}

function safeCanvas(text: string): DocNode | null {
  try {
    const data = readCanvas(JSON.parse(text), () => null);
    return data ? canvasDoc(data) : null;
  } catch {
    return null;
  }
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

export function mimeOf(path: string): string {
  return MIME[extension(path)] ?? (isImagePath(path) ? 'image/*' : 'application/octet-stream');
}
