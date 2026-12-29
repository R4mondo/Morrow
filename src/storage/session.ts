import { backRelationUpdates } from '../core/backRelations';
import { applyCommand, clearSynthetic, guardExternalStamps } from '../core/commands';
import type { Command } from '../core/commands';
import { filesPropIds, mapPropertyFileIds } from '../core/database';
import { isDocEmpty, mapFileIdsInDoc } from '../core/doc';
import { snapshotDue } from '../core/history';
import { emptyWorkspace, validCover } from '../core/model';
import type { DocNode, FileId, FileMeta, PageId, Snapshot, WorkspaceState } from '../core/model';
import { fail, ok } from '../core/result';
import type { Result } from '../core/result';
import { descendantsOf, isEffectivelyTrashed, livePages } from '../core/tree';
import { openRepository } from './repository';
import type { ExternalPatch, FilePlace, StoredFile, WorkspaceRepository } from './repository';
import { SaveQueue } from './saveQueue';
import type { SaveQueueOptions, SaveStatus } from './saveQueue';

// the single place where commands run, state lives and changes are queued for disk
export class WorkspaceSession {
  private state: WorkspaceState;
  private readonly listeners = new Set<() => void>();
  private readonly lastSnapshot = new Map<PageId, number>();
  // what each page held when it was last kept as a version, or when it was opened. a page saved with
  // nothing really different, such as only its edit time, gets no new version
  private readonly lastKept = new Map<PageId, string>();
  private readonly externalListeners = new Set<(patch: ExternalPatch, accepted: PageId[]) => void>();
  // runs before edits made elsewhere are applied, the app saves open editors here
  beforeExternal: () => void = () => {};
  readonly queue: SaveQueue;
  // patrol 1732 P1: bumped whenever key availability changes
  // (lock/unlock/protect/unprotect/external unreadable flips), so
  // name caches keyed on it cannot outlive a lock
  private lockEpochValue = 0;
  get lockEpoch(): number {
    return this.lockEpochValue;
  }
  // one write to the vault at a time. a version kept for the assistant while the queue was still saving
  // could otherwise read a page's history before the other write added to it
  private writing: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly repository: WorkspaceRepository,
    initial: WorkspaceState,
    readonly unreadable: Set<PageId>,
    readonly problems: readonly string[],
    readonly firstRun: boolean,
    options: SaveQueueOptions,
  ) {
    this.state = initial;
    this.queue = new SaveQueue(
      { write: (batch) => this.exclusive(() => repository.write(batch)) },
      () => this.state,
      {
        ...options,
        snapshotsFor: (ids, state) => {
          const now = Date.now();
          return ids
            .filter((id) => {
              const doc = state.docs[id];
              // an empty page has nothing worth going back to, an encrypted one never keeps a plain copy
              return (
                doc &&
                !isDocEmpty(doc) &&
                !state.pages[id]?.encrypted &&
                snapshotDue(this.lastSnapshot.get(id), now) &&
                this.keptKey(id, state) !== (this.lastKept.get(id) ?? this.keptKey(id, initial))
              );
            })
            .map((id) => this.snapshotOf(id, state, now));
        },
        onSnapshotsWritten: (snapshots) => {
          for (const snapshot of snapshots) this.noteKept(snapshot);
        },
      },
    );
    repository.onExternalChange?.((patch) => this.applyExternal(patch));
  }

  get location(): string | null {
    return this.repository.location ?? null;
  }

  get supportsEncryption(): boolean {
    return this.repository.unlockPage !== undefined;
  }

  async unlockPage(id: PageId, password: string): Promise<Result<WorkspaceState>> {
    if (!this.repository.unlockPage) return fail('Encrypted pages need a vault folder.');
    const opened = await this.repository.unlockPage(id, password, this.state);
    if (!opened.ok) return opened;
    this.unreadable.delete(id);
    this.lockEpochValue++;
    // wave43: apply the parent database copy readFile grew with new
    // select options (see vaultRepository.unlockPage), and queue it
    // for disk — unless the parent itself is unreadable, where the
    // copy only keeps the row's value renderable in memory and the
    // vault would refuse to rewrite the parent file anyway
    const database = opened.value.database;
    this.state = {
      pages: {
        ...this.state.pages,
        [id]: opened.value.page,
        ...(database ? { [database.id]: database } : {}),
      },
      docs: { ...this.state.docs, [id]: opened.value.doc },
    };
    if (database && !this.unreadable.has(database.id))
      this.queue.enqueue({ pages: new Set([database.id]), docs: new Set(), removed: new Set() });
    // S5: plaintext attachments were migrated to encrypted blobs
    // during unlock and the references rewritten — persist the
    // rewritten page, then remove the unshared plaintext originals
    const migrated = opened.value.migrated;
    if (migrated && Object.keys(migrated).length > 0) {
      this.queue.enqueue({ pages: new Set([id]), docs: new Set([id]), removed: new Set() });
      for (const listener of this.listeners) listener();
      if (!(await this.queue.flush()))
        return fail(
          'Page unlocked, but its migrated attachments could not be saved; the plaintext originals were kept.',
        );
      try {
        await this.repository.deleteMigratedOriginals?.(migrated, this.state);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      return ok(this.state);
    }
    for (const listener of this.listeners) listener();
    return ok(this.state);
  }

  // S5: point the page's doc/cover/files-property at the encrypted
  // blobs a migration created. Synchronous command executes only —
  // callers flush (and only then remove originals) themselves.
  private rewriteMigrated(id: PageId, migrated: Record<string, string>): void {
    if (Object.keys(migrated).length === 0) return;
    const map = (fileId: string) => migrated[this.currentFileId(fileId)];
    const doc = this.state.docs[id];
    if (doc) {
      const next = mapFileIdsInDoc(doc, map);
      if (next !== doc) this.execute({ type: 'page.setDoc', id, doc: next, now: Date.now() });
    }
    const cover = this.state.pages[id]?.cover;
    if (cover && map(cover))
      this.execute({ type: 'page.setCover', id, cover: map(cover)!, now: Date.now() });
    const pageNow = this.state.pages[id];
    const parent = pageNow?.parentId ? this.state.pages[pageNow.parentId] : undefined;
    if (pageNow && parent?.kind === 'database' && parent.database) {
      const properties = mapPropertyFileIds(parent.database, pageNow.properties, map).properties;
      if (properties !== pageNow.properties)
        this.execute({ type: 'page.setProperties', id, values: properties, now: Date.now() });
    }
  }

  // saves the page, then forgets its key and its content until it is unlocked again
  async lockPage(id: PageId): Promise<void> {
    // wave22: locking anything but an unlocked encrypted page freezes it
    // with no unlock path (a plain page has no password to reopen with)
    const page = this.state.pages[id];
    if (!page) throw new Error('That page no longer exists.');
    if (!page.encrypted || this.unreadable.has(id))
      throw new Error('Only an unlocked encrypted page can be locked.');
    if (!(await this.queue.flush())) throw new Error('Save failed; page left unlocked so no edit is lost.');
    await this.purgeRevisions(id);
    // S5: a plaintext file picked up during the unlocked session
    // (cover picker, copied node) is migrated before the key goes,
    // or locking would leave its bytes readable beside the
    // ciphertext. Failure leaves the page unlocked.
    if (this.repository.migrateAttachments) {
      const migrated = await this.repository.migrateAttachments(id, this.state);
      if (Object.keys(migrated).length > 0) {
        this.rewriteMigrated(id, migrated);
        if (!(await this.queue.flush()))
          throw new Error(
            'Save failed; page left unlocked and the plaintext originals were kept.',
          );
        await this.repository.deleteMigratedOriginals?.(migrated, this.state);
      }
    }
    this.repository.lockPage?.(id);
    this.unreadable.add(id);
    this.lockEpochValue++;
    const docs = { ...this.state.docs };
    delete docs[id];
    this.state = { pages: this.state.pages, docs };
    for (const listener of this.listeners) listener();
  }

  async protectPage(id: PageId, password: string): Promise<Result<WorkspaceState>> {
    if (!this.repository.protectPage) return fail('Encrypted pages need a vault folder.');
    // wave22: check eligibility before the repository takes a key, or a
    // refused protect leaves the key behind in memory
    const page = this.state.pages[id];
    if (!page) return fail('That page no longer exists.');
    if (page.kind !== 'page') return fail('Only ordinary pages can be encrypted.');
    if (page.encrypted) return fail('This page is already encrypted.');
    if (this.unreadable.has(id)) return fail('This page could not be read, so it is protected from changes.');
    if (!(await this.queue.flush())) return fail('Save failed; page not protected.');
    this.protectingPages.add(id);
    try {
      try {
        await this.purgeRevisions(id);
      } catch (error) {
        return fail(
          `Page not protected: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      let migrated: Record<string, string> = {};
      try {
        migrated = (await this.repository.protectPage(id, password, this.state)) ?? {};
      } catch (error) {
        return fail(
          `Page not protected: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // S5: rewrite references to the migrated encrypted blobs in
      // the same synchronous step as flipping the encrypted flag,
      // so no save can land the plaintext references — or the
      // rewritten ones — in a plain page file
      this.rewriteMigrated(id, migrated);
      this.protecting = true;
      let result: Result<WorkspaceState>;
      try {
        result = this.execute({ type: 'page.setEncrypted', id, encrypted: true, now: Date.now() });
      } finally {
        this.protecting = false;
      }
      if (result.ok && !(await this.queue.flush()))
        return fail('Save failed after protecting; check the page state.');
      if (result.ok) this.lockEpochValue++;
      if (result.ok && Object.keys(migrated).length > 0) {
        try {
          await this.repository.deleteMigratedOriginals?.(migrated, this.state);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }
      if (result.ok) {
        // D2 belt: purge again now the flag has flipped, in case a
        // sidecar write bypassed the filter during the window
        try {
          await this.purgeRevisions(id);
        } catch (error) {
          return fail(
            `Page protected, but its pending revisions could not be purged: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      return result;
    } finally {
      this.protectingPages.delete(id);
    }
  }

  async unprotectPage(id: PageId): Promise<Result<WorkspaceState>> {
    const page = this.state.pages[id];
    if (!page) return fail('That page no longer exists.');
    if (!page.encrypted) return fail('This page is not encrypted.');
    if (this.unreadable.has(id)) return fail('Unlock the page before removing its encryption.');
    const result = this.execute({ type: 'page.setEncrypted', id, encrypted: false, now: Date.now() });
    if (!result.ok) return result;
    if (!(await this.queue.flush())) {
      // R1: never leave memory claiming plain while disk still holds
      // ciphertext — the save queue retries with the latest state, so
      // roll the flag back before that retry can write plain text out
      this.protecting = true;
      try {
        this.execute({ type: 'page.setEncrypted', id, encrypted: true, now: Date.now() });
      } finally {
        this.protecting = false;
      }
      return fail('Save failed; key kept, page still encrypted on disk.');
    }
    try {
      // S5: this also decrypts the page's encrypted attachments;
      // it keeps the key on failure, so roll the flag back and
      // re-encrypt the page rather than stranding either side
      await this.repository.unprotectPage?.(id);
    } catch (error) {
      this.protecting = true;
      try {
        this.execute({ type: 'page.setEncrypted', id, encrypted: true, now: Date.now() });
      } finally {
        this.protecting = false;
      }
      await this.queue.flush();
      this.lockEpochValue++;
      return fail(
        `Encryption kept: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.lockEpochValue++;
    return result;
  }

  // meta carries the disclosure log: if a repository somehow lacks
  // meta storage, fail loudly instead of silently dropping lines
  readMeta(name: string): Promise<string | null> {
    if (typeof this.repository.readMeta !== 'function') {
      return Promise.reject(new Error('Repository has no meta storage; refusing to pretend the disclosure log persisted.'));
    }
    return this.repository.readMeta(name);
  }

  async writeMeta(name: string, text: string): Promise<void> {
    if (typeof this.repository.writeMeta !== 'function') {
      throw new Error('Repository has no meta storage; refusing to pretend the disclosure log persisted.');
    }
    await this.repository.writeMeta(name, this.withoutEncryptedRevisions(name, text));
  }

  // S5: the pending-revision sidecar holds marked plaintext per page.
  // An encrypted page's revisions are never persisted there — the
  // sidecar sits in .morrow next to the ciphertext and would keep
  // the wording readable after protect/lock. Malformed sidecar
  // content is refused, not passed through (1222 P2-3), and entries
  // for pages that no longer exist are dropped with the encrypted
  // ones. The filename mirrors REVISIONS_FILE in shell/revisionStore.
  private parseSidecar(text: string): {
    raw: Record<string, unknown>;
    docs: Record<string, unknown>;
  } {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error('Pending revisions could not be read, so they could not be purged.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('Pending revisions could not be read, so they could not be purged.');
    const docs = (raw as { docs?: unknown }).docs;
    if (!docs || typeof docs !== 'object' || Array.isArray(docs))
      throw new Error('Pending revisions could not be read, so they could not be purged.');
    return { raw: raw as Record<string, unknown>, docs: docs as Record<string, unknown> };
  }

  private sidecarEntryKept(id: string): boolean {
    const page = this.state.pages[id];
    return page !== undefined && !page.encrypted && !this.protectingPages.has(id);
  }

  private withoutEncryptedRevisions(name: string, text: string): string {
    if (name !== 'whoop-revisions.json') return text;
    const { raw, docs } = this.parseSidecar(text);
    let changed = false;
    for (const id of Object.keys(docs))
      if (!this.sidecarEntryKept(id)) {
        delete docs[id];
        changed = true;
      }
    return changed ? JSON.stringify(raw) : text;
  }

  // S5+D1: protecting or locking a page first purges its pending
  // revisions from the sidecar; a sidecar that cannot be read
  // (absent is fine, an IO error is not) or rewritten fails the
  // operation closed instead of leaving marked plaintext behind
  // the ciphertext.
  private async purgeRevisions(id: PageId): Promise<void> {
    const text = await this.readMeta('whoop-revisions.json');
    if (!text) return;
    const { raw, docs } = this.parseSidecar(text);
    if (!(id in docs)) return;
    delete docs[id];
    await this.repository.writeMeta('whoop-revisions.json', JSON.stringify(raw));
  }

  // D3: sidecar entries written before a page was encrypted (or
  // before this gate existed) are migrated away when the session
  // opens, not left as plaintext beside the ciphertext until some
  // later write happens to filter them.
  private async migrateSidecar(): Promise<void> {
    // no meta storage means no sidecar can exist; meta access itself
    // still rejects loudly through readMeta/writeMeta (W-07)
    if (typeof this.repository.readMeta !== 'function') return;
    const text = await this.readMeta('whoop-revisions.json');
    if (!text) return;
    const { raw, docs } = this.parseSidecar(text);
    let changed = false;
    for (const id of Object.keys(docs))
      if (!this.sidecarEntryKept(id)) {
        delete docs[id];
        changed = true;
      }
    if (changed)
      await this.repository.writeMeta('whoop-revisions.json', JSON.stringify(raw));
  }

  activity(): Record<string, number> {
    return this.repository.activity?.() ?? {};
  }

  pathOf(id: PageId): string | null {
    return this.repository.pathOf?.(id) ?? null;
  }

  fileUrl(id: FileId): string | null {
    return this.repository.fileUrl?.(id) ?? null;
  }

  // whether stored files can be changed in place, as a pdf is when highlighted
  get canReplaceFiles(): boolean {
    return typeof this.repository.replaceFile === 'function';
  }

  async replaceFile(id: FileId, data: ArrayBuffer): Promise<Result<void>> {
    if (!this.repository.replaceFile) return fail('Files kept here cannot be changed.');
    try {
      await this.repository.replaceFile(id, data);
      return ok(undefined);
    } catch (error) {
      return fail(`The file could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // a file's id as it is now, the folders of pages can be renamed with the files inside them
  currentFileId(id: FileId): FileId {
    return this.repository.currentFileId?.(id) ?? id;
  }

  onExternal(listener: (patch: ExternalPatch, accepted: PageId[]) => void): () => void {
    this.externalListeners.add(listener);
    return () => this.externalListeners.delete(listener);
  }

  // takes in pages changed by another app, a page with unsaved changes here keeps them
  // and the other version is kept in its history when this one is saved
  applyExternal(patch: ExternalPatch): PageId[] {
    this.beforeExternal();
    const pages = { ...this.state.pages };
    const docs = { ...this.state.docs };
    const accepted: PageId[] = [];
    const restamp: PageId[] = [];
    for (const page of patch.pages) {
      if (this.queue.isDirty(page.id)) continue;
      // wave6: an external rewrite is an edit like any other — real
      // text synced into a synthetic page must not keep the stamp
      const before = this.state.pages[page.id];
      const docChanged =
        patch.docs[page.id] !== undefined &&
        JSON.stringify(patch.docs[page.id]) !== JSON.stringify(this.state.docs[page.id]);
      // S2: external stamps never downgrade silently (frontmatter-only
      // rewrites and mid-session arrivals included); see commands.ts
      const guarded = guardExternalStamps(before, page);
      pages[page.id] =
        before && (docChanged || before.title !== page.title) ? clearSynthetic(guarded) : guarded;
      if (patch.docs[page.id]) docs[page.id] = patch.docs[page.id]!;
      // S5: the quarantine must reach the file, not just memory — an
      // external plaintext replacement of a ciphertext page (or a
      // frontmatter-only downgrade) left on disk as written was
      // trusted again after a restart. Queue the guarded stamps for
      // write-back; the watcher echo of that write guards to itself.
      const stamps = (p: typeof page) => JSON.stringify([p.extra, p.properties, p.tags]);
      if (docs[page.id] !== undefined && stamps(pages[page.id]!) !== stamps(page))
        restamp.push(page.id);
      accepted.push(page.id);
    }
    for (const id of patch.removed) {
      if (this.queue.isDirty(id)) continue;
      delete pages[id];
      delete docs[id];
      this.unreadable.delete(id);
      accepted.push(id);
    }
    const acceptedSet = new Set(accepted);
    for (const id of patch.unreadable) {
      if (!acceptedSet.has(id)) continue;
      this.unreadable.add(id);
      // S2: the file was swapped for ciphertext/corrupt/oversize bytes;
      // the retained plaintext doc must not stay searchable/displayable
      // behind the locked page. Unlock re-reads from disk.
      if (patch.docs[id] === undefined) delete docs[id];
    }
    for (const id of patch.readable) if (acceptedSet.has(id)) this.unreadable.delete(id);
    if (accepted.length > 0) {
      this.state = { pages, docs };
      // an external swap can lock/unlock a page under a mounted chip
      this.lockEpochValue++;
      for (const listener of this.listeners) listener();
    }
    const writable = restamp.filter((id) => !this.unreadable.has(id) && docs[id] !== undefined);
    if (writable.length > 0)
      this.queue.enqueue({ pages: new Set(writable), docs: new Set(), removed: new Set() });
    for (const listener of this.externalListeners) listener(patch, accepted);
    return accepted;
  }

  static async open(
    repository?: WorkspaceRepository,
    options: SaveQueueOptions = {},
  ): Promise<Result<WorkspaceSession>> {
    const repo = repository ?? (await openRepository());
    const loaded = await repo.load();
    if (!loaded.ok) return loaded;
    const state = emptyWorkspace();
    const pages = Object.fromEntries(loaded.value.pages.map((page) => [page.id, page]));
    const session = new WorkspaceSession(
      repo,
      { ...state, pages, docs: loaded.value.docs },
      new Set(loaded.value.unreadable),
      loaded.value.problems,
      loaded.value.firstRun,
      options,
    );
    repo.attachState?.(session.getState);
    try {
      await session.migrateSidecar();
    } catch (error) {
      repo.close();
      return fail(
        `Pending revisions beside encrypted pages could not be purged, so the workspace was not opened: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return ok(session);
  }

  getState = (): WorkspaceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get saveStatus(): SaveStatus {
    return this.queue.status;
  }

  // the one guard every command passes, however it arrives: a page whose content could not be read
  // (locked encrypted or corrupt) is never rewritten, copied or deleted, and an encrypted page is
  // never duplicated or inserted with a plain doc, which would strand plain content with no key.
  // wave22: frontmatter-backed meta writes (tags, cover, properties, fields, database def, a
  // non-canvas icon) are guarded too — the vault skips rendering a locked page, so they reported
  // success and silently reverted on reload. Restore persists via
  // the registry and stays allowed; rename/move/favourite/archive
  // refuse while sealed (S11/1352/1352r). setKind is limited to the supported
  // page <-> database conversions: crossing to or from canvas renames the file extension and
  // renders over the other format, which strands ciphertext as a broken .canvas. A doc whose
  // shape does not match the page kind (markdown on a canvas, canvas node on a text page) would
  // render as an empty canvas / dropped node, so it is refused instead of silently cleared.
  private protecting = false;
  // D2: pages inside the protect window — their sidecar entries are
  // filtered from writes before the encrypted flag flips, so a
  // RevisionStore save landing mid-protect cannot resurrect them
  private readonly protectingPages = new Set<PageId>();
  private guard(command: Command, state: WorkspaceState): Result<null> {
    const unreadable = (id: PageId) => this.unreadable.has(id);
    const protectedFromChanges = fail('This page could not be read, so it is protected from changes.');
    const shape = (kind: string | undefined, doc: DocNode | undefined): Result<null> => {
      if (!doc) return ok(null);
      const canvasNode = (doc.content ?? []).some((child) => child.type === 'canvas');
      if (kind === 'canvas' && !canvasNode && !isDocEmpty(doc))
        return fail('A canvas page can only be given canvas content.');
      if (kind !== 'canvas' && canvasNode)
        return fail('Canvas content can only be given to a canvas page.');
      return ok(null);
    };
    switch (command.type) {
      case 'page.setDoc': {
        if (unreadable(command.id)) return protectedFromChanges;
        const page = state.pages[command.id];
        // a canvas page set to an empty text doc would clear every card;
        // clearing a canvas goes through a canvas doc with no nodes
        if (page?.kind === 'canvas' && !(command.doc.content ?? []).some((c) => c.type === 'canvas'))
          return fail('A canvas page can only be given canvas content.');
        return shape(page?.kind, command.doc);
      }
      case 'page.create':
        // 1352 P1: creating under a locked parent hides the new
        // page behind the lock, same as move-under-locked
        if (command.parentId !== null && unreadable(command.parentId))
          return protectedFromChanges;
        return shape(command.kind ?? 'page', command.doc);
      case 'page.setArchived':
      case 'page.setFavorite':
        // archiving/favouriting a locked page rewrites its visibility
        // metadata while its content is sealed, rename/move口径
        // (1352r: favourite persisted via the registry and stayed
        // allowed under wave22; the archive precedent closed it)
        return unreadable(command.id) ? protectedFromChanges : ok(null);
      case 'page.setTags':
      case 'page.setCover':
      case 'page.setProperties':
      case 'page.setFields':
      case 'database.set':
        return unreadable(command.id) ? protectedFromChanges : ok(null);
      case 'page.setIcon':
        // a canvas icon persists in the registry; other icons live in the
        // frontmatter the vault will not rewrite for an unreadable page
        return unreadable(command.id) && state.pages[command.id]?.kind !== 'canvas'
          ? protectedFromChanges
          : ok(null);
      case 'page.setKind': {
        const page = state.pages[command.id];
        if (!page) return ok(null); // the command layer reports the missing page
        if (unreadable(command.id)) return protectedFromChanges;
        if (page.encrypted) return fail('An encrypted page cannot change kind.');
        const supported =
          page.kind === command.kind ||
          (page.kind === 'page' && command.kind === 'database') ||
          (page.kind === 'database' && command.kind === 'page');
        return supported
          ? ok(null)
          : fail(`A ${page.kind} cannot be turned into a ${command.kind}.`);
      }
      case 'page.trash':
        return unreadable(command.id) ? protectedFromChanges : ok(null);
      // S11: renaming or moving a locked page rewrites its title/path
      // metadata while its content is sealed, and moving a live page
      // under a locked parent hides it behind the lock — both refuse
      // until the page is readable again. Restore stays allowed: it
      // changes no content and is how a trashed locked page returns.
      case 'page.rename':
        return unreadable(command.id) ? protectedFromChanges : ok(null);
      case 'page.move':
        return unreadable(command.id) ||
          (command.parentId !== null && unreadable(command.parentId))
          ? protectedFromChanges
          : ok(null);
      case 'page.setEncrypted':
        if (unreadable(command.id)) return protectedFromChanges;
        // encrypting without a key strands plain content / poisons saves;
        // only protectPage (which sets the key first) may flip it on
        return command.encrypted && !this.protecting
          ? fail('Use protectPage to encrypt a page.')
          : ok(null);
      case 'task.setChecked':
        return unreadable(command.pageId) ? protectedFromChanges : ok(null);
      case 'page.deleteForever': {
        const removed = [command.id, ...descendantsOf(state.pages, command.id).map((page) => page.id)];
        return removed.some(unreadable) ? protectedFromChanges : ok(null);
      }
      case 'trash.empty': {
        const live = new Set(livePages(state.pages).map((page) => page.id));
        return Object.keys(state.pages).some((id) => !live.has(id) && unreadable(id))
          ? protectedFromChanges
          : ok(null);
      }
      case 'page.duplicate':
        if (unreadable(command.id)) return protectedFromChanges;
        return state.pages[command.id]?.encrypted
          ? fail('An encrypted page cannot be duplicated.')
          : ok(null);
      case 'pages.insert': {
        if (command.pages.some((page) => page.encrypted))
          return fail('An encrypted page cannot be inserted with plain content.');
        // inserting under a locked parent hides the pages behind
        // the lock (a parent inside the inserted set itself is fine)
        const inserted = new Set(command.pages.map((page) => page.id));
        if (
          command.pages.some(
            (page) =>
              page.parentId !== null && !inserted.has(page.parentId) && unreadable(page.parentId),
          )
        )
          return protectedFromChanges;
        for (const page of command.pages) {
          const checked = shape(page.kind, command.docs[page.id]);
          if (!checked.ok) return checked;
        }
        return ok(null);
      }
      default:
        return ok(null);
    }
  }

  execute(command: Command): Result<WorkspaceState> {
    // 1352r: opening a locked page must not stamp lastOpenedAt into
    // the registry — automatic, so a silent no-op, never an error
    // toast on the lock screen
    if (command.type === 'page.markOpened' && this.unreadable.has(command.id))
      return ok(this.state);
    const guarded = this.guard(command, this.state);
    if (!guarded.ok) return guarded;
    const result = applyCommand(this.state, command);
    if (!result.ok) return result;
    const { state, changes } = result.value;
    if (state === this.state) return ok(state);
    this.state = state;
    this.queue.enqueue(changes, command.type === 'page.markOpened');
    for (const listener of this.listeners) listener();
    return ok(state);
  }

  // runs several commands as one unit, nothing is applied if any of them fails
  executeAll(commands: Command[]): Result<WorkspaceState> {
    let draft = this.state;
    const all = { pages: new Set<PageId>(), docs: new Set<PageId>(), removed: new Set<PageId>() };
    for (const command of commands) {
      if (command.type === 'page.markOpened' && this.unreadable.has(command.id)) continue;
      const guarded = this.guard(command, draft);
      if (!guarded.ok) return guarded;
      const result = applyCommand(draft, command);
      if (!result.ok) return result;
      draft = result.value.state;
      for (const id of result.value.changes.pages) all.pages.add(id);
      for (const id of result.value.changes.docs) all.docs.add(id);
      for (const id of result.value.changes.removed) all.removed.add(id);
    }
    this.state = draft;
    this.queue.enqueue(all);
    for (const listener of this.listeners) listener();
    return ok(draft);
  }

  flush(): Promise<boolean> {
    return this.queue.flush();
  }

  markInitialized(): Promise<void> {
    return this.repository.markInitialized();
  }

  // files are written straight away, a page only references them once they are safely stored
  async addFiles(files: StoredFile[], place?: FilePlace): Promise<Result<FileMeta[]>> {
    try {
      return ok(await this.repository.putFiles(files, place));
    } catch (error) {
      return fail(`The file could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  getFile(id: FileId): Promise<StoredFile | null> {
    return this.repository.getFile(id);
  }

  async storedFileName(id: FileId): Promise<string | null> {
    if (this.repository.storedFileName) return this.repository.storedFileName(id);
    const file = await this.repository.getFile(id);
    return file?.meta.name ?? null;
  }

  listFiles(): Promise<FileMeta[]> {
    return this.repository.listFiles();
  }

  deleteFiles(ids: FileId[]): Promise<void> {
    return this.repository.deleteFiles(ids);
  }

  // files that are not pages arriving or going, outside morrow or from it
  onFilesChange(listener: () => void): () => void {
    return this.repository.onFilesChange?.(listener) ?? (() => {});
  }

  listSnapshots(pageId: PageId): Promise<Snapshot[]> {
    // S3: versions kept before a page was encrypted (or turned
    // unreadable) are plain text; previewing them behind the lock
    // would make encryption cosmetic. Withheld whole, like restore.
    if (
      this.state.pages[pageId]?.encrypted ||
      this.unreadable.has(pageId) ||
      // patrol 1152 P2: a trashed page's versions previewed in plain
      // text while restore already refused inside the trash
      isEffectivelyTrashed(this.state.pages, pageId)
    )
      return Promise.resolve([]);
    return this.repository.listSnapshots(pageId);
  }

  allSnapshots(): Promise<Snapshot[]> {
    return this.repository.allSnapshots();
  }

  changeSnapshot(pageId: PageId, id: string, change: { name: string } | null): Promise<void> {
    return this.repository.changeSnapshot(pageId, id, change);
  }

  // earlier versions brought over from another storage, written as they are. an encrypted page
  // never keeps a plain copy, so its versions are refused rather than imported in plain text
  async importSnapshots(snapshots: Snapshot[]): Promise<void> {
    if (snapshots.length === 0) return;
    if (snapshots.some((snapshot) => this.state.pages[snapshot.pageId]?.encrypted)) {
      throw new Error('Versions of an encrypted page cannot be imported as plain text.');
    }
    await this.queue.flush();
    await this.exclusive(() =>
      this.repository.write({ pages: [], docs: [], removed: [], snapshots, state: this.state }),
    );
  }

  // the current content is kept as a version first, so restoring can always be undone
  async restoreSnapshot(snapshot: Snapshot): Promise<Result<WorkspaceState>> {
    if (!this.state.pages[snapshot.pageId]) return fail('That page no longer exists.');
    // restoring keeps the current content as a plain version first, which an encrypted page must
    // never have, and an unreadable page has no current content to keep
    if (this.state.pages[snapshot.pageId]?.encrypted) {
      return fail('Versions of an encrypted page cannot be restored.');
    }
    if (this.unreadable.has(snapshot.pageId)) {
      return fail('This page could not be read, so it is protected from changes.');
    }
    // S3: restore rewrites doc+fields; a trashed page is restored to
    // the workspace first, never rewritten inside the trash
    if (isEffectivelyTrashed(this.state.pages, snapshot.pageId)) {
      return fail('Restore this page from the trash before restoring a version of it.');
    }
    // wave22: a doc whose shape does not match the page kind would clear
    // the canvas (or drop its node) at render; refuse before keeping the
    // current version, so a refused restore writes nothing
    const kind = this.state.pages[snapshot.pageId]?.kind;
    const canvasNode = (snapshot.doc?.content ?? []).some((child) => child.type === 'canvas');
    if (kind === 'canvas' && !canvasNode) return fail('A canvas page can only be given canvas content.');
    if (kind !== 'canvas' && canvasNode) return fail('Canvas content can only be given to a canvas page.');
    // wave28: a recorded cover that is not a cover morrow would accept
    // (a scheme, a reserved path) refuses the whole restore up front,
    // rather than restoring the doc and then failing on the cover
    if (
      snapshot.cover !== undefined &&
      snapshot.cover !== null &&
      validCover(snapshot.cover) !== snapshot.cover
    )
      return fail('This version records a cover that cannot be restored.');
    await this.queue.flush();
    try {
      const current = this.snapshotOf(snapshot.pageId, this.state, Date.now());
      await this.exclusive(() =>
        this.repository.write({ pages: [], docs: [], removed: [], snapshots: [current] }),
      );
      this.noteKept(current);
    } catch (error) {
      return fail(`The current version could not be kept, so nothing was restored: ${String(error)}`);
    }
    const prior = this.state;
    const restored = this.execute({
      type: 'page.setDoc',
      id: snapshot.pageId,
      doc: snapshot.doc,
      now: Date.now(),
    });
    if (!restored.ok) return restored;
    // a version kept before properties were part of history leaves them as they are
    let result: Result<WorkspaceState> = restored;
    if (snapshot.properties || snapshot.extra) {
      // S3: the old version's stamps are not a silent downgrade
      // channel — guard them against the page as it stands after the
      // doc restore (which already cleared a synthetic claim), exactly
      // like an external rewrite; a downgrade quarantines to L3 with
      // the claim kept for the user's explicit banner decision
      const current = this.state.pages[snapshot.pageId]!;
      const guarded = guardExternalStamps(current, {
        ...current,
        ...(snapshot.properties ? { properties: snapshot.properties } : {}),
        ...(snapshot.extra ? { extra: snapshot.extra } : {}),
      });
      result = this.execute({
        type: 'page.setFields',
        id: snapshot.pageId,
        ...(snapshot.properties ? { properties: guarded.properties } : {}),
        ...(snapshot.extra ? { extra: guarded.extra } : {}),
        now: Date.now(),
      });
    }
    if (!result.ok) return result;
    // wave34: restored property values are a property write, so a
    // two-way relation link they restore or remove reaches the other
    // side; a target that could not be read is left alone rather than
    // refusing the whole batch
    if (snapshot.properties) {
      const updates = backRelationUpdates(prior, this.state, [snapshot.pageId], {
        trashedRows: true,
      }).filter(({ id }) => !this.unreadable.has(id));
      if (updates.length) {
        const now = Date.now();
        result = this.executeAll(
          updates.map(({ id, values }) => ({ type: 'page.setProperties' as const, id, values, now })),
        );
        if (!result.ok) return result;
      }
    }
    // wave28: the cover the version recorded comes back with it; a
    // version kept before covers were part of history leaves it alone
    if (snapshot.cover !== undefined)
      result = this.execute({
        type: 'page.setCover',
        id: snapshot.pageId,
        cover: snapshot.cover,
        now: Date.now(),
      });
    if (!result.ok) return result;
    // patrol 1712: tags come back with the version, like properties
    // and cover — but classification stamps (l0-l3) never travel
    // with a restore: the snapshot's stamp could downgrade a level
    // raised since, and dropping the current stamp could do the
    // same. Ordinary tags restore, current stamps stay exactly.
    // A version kept before tags were recorded leaves them alone.
    if (Array.isArray(snapshot.tags)) {
      const stamp = /^#?l[0-3]$/i;
      const currentTags = this.state.pages[snapshot.pageId]?.tags ?? [];
      const restoredTags = [
        ...snapshot.tags.filter((tag) => typeof tag === 'string' && !stamp.test(tag.trim())),
        ...currentTags.filter((tag) => stamp.test(tag.trim())),
      ];
      result = this.execute({
        type: 'page.setTags',
        id: snapshot.pageId,
        tags: restoredTags,
        now: Date.now(),
      });
    }
    return result;
  }

  // the page as it is now is kept in its history, before the assistant changes it for you
  async keepVersion(pageId: PageId): Promise<void> {
    const doc = this.state.docs[pageId];
    if (!doc || isDocEmpty(doc) || this.state.pages[pageId]?.encrypted) return;
    await this.queue.flush();
    // the page as it is was already kept, a second copy of it would only push older versions out
    if (this.lastKept.get(pageId) === this.keptKey(pageId, this.state)) return;
    const current = this.snapshotOf(pageId, this.state, Date.now());
    await this.exclusive(() =>
      this.repository.write({ pages: [], docs: [], removed: [], snapshots: [current] }),
    );
    this.noteKept(current);
  }

  private exclusive<T>(write: () => Promise<T>): Promise<T> {
    const next = this.writing.then(write, write);
    this.writing = next.catch(() => {});
    return next;
  }

  // a version is a copy, nothing done to the page afterwards can reach into it
  private snapshotOf(pageId: PageId, state: WorkspaceState, now: number): Snapshot {
    const page = state.pages[pageId];
    const parent = page?.parentId ? state.pages[page.parentId] : undefined;
    return structuredClone({
      id: crypto.randomUUID(),
      pageId,
      title: page?.title ?? '',
      doc: state.docs[pageId] as DocNode,
      createdAt: now,
      properties: page?.properties ?? {},
      extra: page?.extra ?? {},
      cover: page?.cover ?? null,
      // wave29: which recorded properties were files, so the version
      // keeps those files alive even if the database later retypes
      // or drops the property
      fileProperties: parent?.kind === 'database' && parent.database ? filesPropIds(parent.database) : [],
      // patrol 1152 P1: tags stamp the version for the carrier scan
      tags: page?.tags ?? [],
    });
  }

  // everything a version holds, as one string to compare
  private keptKey(pageId: PageId, state: WorkspaceState): string {
    const page = state.pages[pageId];
    return JSON.stringify([
      page?.title ?? '',
      state.docs[pageId] ?? null,
      page?.properties ?? {},
      page?.extra ?? {},
      page?.cover ?? null,
      page?.tags ?? [],
    ]);
  }

  private noteKept(snapshot: Snapshot): void {
    this.lastSnapshot.set(snapshot.pageId, snapshot.createdAt);
    this.lastKept.set(
      snapshot.pageId,
      JSON.stringify([
        snapshot.title,
        snapshot.doc,
        snapshot.properties ?? {},
        snapshot.extra ?? {},
        snapshot.cover ?? null,
        snapshot.tags ?? [],
      ]),
    );
  }

  async close(): Promise<void> {
    await this.queue.flush();
    this.queue.dispose();
    this.repository.close();
  }
}
