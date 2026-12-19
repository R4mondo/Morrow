import { isMcpConfigEnabled } from './config';
// Standalone vault manager for Morrow MCP server.
// Directly interacts with the file system and uses Morrow's core pure logic without requiring Electron.

import { lstat, mkdir, readdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { displayTitle, emptyDoc } from '../core/model';
import type { PageId, PageMeta, WorkspaceState } from '../core/model';
import { applyCommand } from '../core/commands';
import type { Command } from '../core/commands';
import { searchWorkspace } from '../core/search';
import type { SearchResult } from '../core/search';
import { collectTags } from '../core/tags';
import type { TagSummary } from '../core/tags';
import { buildGraph, DEFAULT_GRAPH_OPTIONS } from '../core/graph';
import type { GraphOptions, GraphNode, GraphLink } from '../core/graph';
import { loadVault, MAX_PAGE_BYTES, readRegistry } from '../core/vault/load';
import type { ScannedFile, ScannedFolder, VaultScan, RegistryEntry } from '../core/vault/load';
import { linkTargets, placePages } from '../core/vault/layout';
import type { Placement } from '../core/vault/layout';
import { composeFrontmatter, managedFrontmatter, renderPageText } from '../core/vault/pageFile';
import { splitFrontmatter } from '../core/vault/frontmatter';
import type { PageSource } from '../core/vault/pageFile';
import {
  basename,
  dirname,
  isHiddenPath,
  isInTrash,
  isPageFile,
  MORROW_DIR,
  TRASH_DIR,
} from '../core/vault/paths';
import { childrenOf, descendantsOf, isEffectivelyTrashed, livePages } from '../core/tree';
import { markdownToDoc } from '../core/markdown/parse';
import { docToMarkdown } from '../core/markdown/serialize';
import {
  dailyInsertIndex,
  dailyTitle,
  dateKey,
  findDailyNote,
  findJournal,
  JOURNAL_TITLE,
} from '../core/daily';

const MAX_DEPTH = 64;
const MAX_FILES = 200_000;
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const TEMP_PREFIX = '.morrow-tmp-';

// wave58: tool content is a page body, never frontmatter — the same
// rule the assistant applies to whole-body markdown. Written verbatim
// under an empty managed block, a leading --- block became the file's
// real frontmatter on reload: Status landed as a database property,
// kind/tags/classification as managed fields, and a non-map block
// bricked the page unreadable.
const bodyOf = (content: string): string => {
  const split = splitFrontmatter(content);
  return split.head ? split.body : content;
};

export class McpVaultManager {
  private state: WorkspaceState = { pages: {}, docs: {} };
  private layout: Map<PageId, Placement> = new Map();
  private sources: Map<PageId, PageSource> = new Map();
  private texts: Map<PageId, string> = new Map();
  private folderOnly: Set<PageId> = new Set();
  private reserved: Set<string> = new Set();
  // wave21: pages whose content could not be read at load (locked
  // encrypted, corrupt, oversized, broken canvas). The session guard and
  // the assistant tools refuse to read or change them; MCP must too, or
  // an external caller overwrites ciphertext/corrupt files it cannot see.
  private unreadable: Set<PageId> = new Set();
  // wave23: registry entries for pages a truncated scan could not see
  private oldRegistry = new Map<string, RegistryEntry>();
  private scanTruncated = false;

  private constructor(public readonly vaultPath: string) {}

  public static async open(customPath?: string): Promise<McpVaultManager> {
    const resolvedPath = await resolveVaultPath(customPath);
    const manager = new McpVaultManager(resolvedPath);
    await manager.reload();
    return manager;
  }

  public async assertEnabled(): Promise<void> {
    const enabled = await isMcpConfigEnabled(this.vaultPath);
    if (!enabled) {
      throw new Error(
        'Morrow MCP is disabled in settings. Please enable the MCP switch in Morrow (Settings > Assistant).',
      );
    }
  }

  public getState(): WorkspaceState {
    return this.state;
  }

  public getLayout(): ReadonlyMap<PageId, Placement> {
    return this.layout;
  }

  public async reload(): Promise<void> {
    const scan = await this.scanDisk();
    const loaded = loadVault(scan, () => randomUUID().slice(0, 8));
    this.state = {
      pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])),
      docs: loaded.docs,
    };
    this.folderOnly = loaded.folderOnly;
    this.unreadable = new Set(loaded.unreadable);
    this.sources = loaded.sources;
    this.texts = loaded.texts;
    this.reserved = loaded.reserved;
    this.oldRegistry = readRegistry(scan.registry);
    this.scanTruncated = scan.truncated === true;
    this.layout = placePages(this.state, loaded.layout, this.folderOnly, this.reserved);

    if (loaded.registryChanged) {
      await this.saveRegistry();
    }
  }

  private async scanDisk(): Promise<VaultScan> {
    const files: ScannedFile[] = [];
    const folders: ScannedFolder[] = [];
    const others: string[] = [];
    const symlinks: string[] = [];
    let truncated = false;
    let count = 0;

    const toRelative = (absolute: string) =>
      path.relative(this.vaultPath, absolute).split(path.sep).join('/');

    // wave24: the one hidden-path rule, stranded .morrow-move-*
    // folders included, same as the desktop scanner and load
    const isHidden = isHiddenPath;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || count > MAX_FILES) {
        truncated = true;
        return;
      }
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (++count > MAX_FILES) {
          truncated = true;
          return;
        }
        const absolute = path.join(dir, entry.name);
        const rel = toRelative(absolute);
        if (entry.isSymbolicLink()) {
          if (isPageFile(rel) && !isHidden(rel)) symlinks.push(rel);
          continue;
        }
        if (entry.name.startsWith(TEMP_PREFIX) || isHidden(rel)) {
          continue;
        }

        if (entry.isDirectory()) {
          const info = await stat(absolute).catch(() => null);
          const children = await readdir(absolute).catch(() => ['?']);
          folders.push({
            path: rel,
            mtime: info?.mtimeMs ?? 0,
            empty: children.length === 0,
          });
          await walk(absolute, depth + 1);
        } else if (entry.isFile()) {
          if (isPageFile(rel)) {
            const info = await stat(absolute).catch(() => null);
            if (!info || info.size > MAX_TEXT_BYTES) {
              others.push(rel);
              continue;
            }
            const bytes = await readFile(absolute).catch(() => null);
            if (bytes === null) continue;
            // wave23: lossy utf8 decoding then overwriting destroyed
            // non-UTF-8 bytes; mark the page unreadable instead
            let text: string;
            let invalidUtf8 = false;
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch {
              text = bytes.toString('utf8');
              invalidUtf8 = true;
            }
            files.push({
              path: rel,
              text,
              ...(invalidUtf8 ? { invalidUtf8 } : {}),
              mtime: info.mtimeMs,
              birthtime: info.birthtimeMs || info.ctimeMs,
            });
          } else {
            others.push(rel);
          }
        }
      }
    };

    await walk(this.vaultPath, 0);

    const morrowLinked = await lstat(path.join(this.vaultPath, MORROW_DIR))
      .then((info) => info.isSymbolicLink())
      .catch(() => false);
    const readJson = async (rel: string): Promise<unknown> => {
      if (morrowLinked) return null;
      try {
        const text = await readFile(path.join(this.vaultPath, rel), 'utf8');
        return JSON.parse(text);
      } catch {
        return null;
      }
    };

    return {
      files,
      folders,
      others,
      registry: await readJson(`${MORROW_DIR}/workspace.json`),
      recent: await readJson(`${MORROW_DIR}/recent.json`),
      truncated,
      symlinks,
    };
  }

  public resolvePage(identifier: string): PageMeta | null {
    const trimmed = identifier.trim();
    if (!trimmed) return null;
    // wave21: a trashed page is not addressable by id either, same as
    // the assistant's findPage; it cannot be read back or edited in
    // .trash behind the app's back
    const byId = this.state.pages[trimmed];
    if (byId && !isEffectivelyTrashed(this.state.pages, byId.id)) {
      return byId;
    }
    const lower = trimmed.toLowerCase();
    for (const page of livePages(this.state.pages)) {
      if (page.id.toLowerCase() === lower || displayTitle(page).toLowerCase() === lower) {
        return page;
      }
    }
    return null;
  }

  // same口径 as the assistant tools' guarded(): a locked or unreadable
  // page is private and protected, never reported as empty or rewritten
  private guarded(page: PageMeta): PageMeta {
    if (page.encrypted || this.unreadable.has(page.id)) {
      throw new Error(
        `"${displayTitle(page)}" is locked. Its content could not be read, ` +
          'so it is protected from changes and cannot be read or changed over MCP.',
      );
    }
    return page;
  }

  // same口径 as the assistant tools' writable(): markdown edits only
  // ever land on text pages, never inside a .canvas file or a database
  private writable(page: PageMeta): PageMeta {
    this.guarded(page);
    if (page.kind === 'canvas') {
      throw new Error(
        `"${displayTitle(page)}" is a canvas and cannot be changed over MCP; ` +
          'edit a text page it references by that page’s name.',
      );
    }
    if (page.kind === 'database') {
      throw new Error(`"${displayTitle(page)}" is a database, only its row pages can be changed over MCP.`);
    }
    return page;
  }

  public listPages(parentId?: string | null): PageMeta[] {
    // wave58: an unknown or trashed parent is not the root — falling
    // back listed the whole top level to a caller naming a page that
    // is not addressable, where every other tool refuses
    if (!parentId) return childrenOf(this.state.pages, null);
    const parent = this.resolvePage(parentId);
    if (!parent) throw new Error(`Parent page "${parentId}" not found in vault.`);
    return childrenOf(this.state.pages, parent.id);
  }

  public readPage(identifier: string): { page: PageMeta; markdown: string; path: string } {
    const page = this.resolvePage(identifier);
    if (!page) {
      throw new Error(`Page "${identifier}" not found in vault.`);
    }
    this.guarded(page);

    const doc = this.state.docs[page.id] ?? emptyDoc();
    const source = this.sources.get(page.id);
    const placement = this.layout.get(page.id);
    const filePath = placement?.file ?? '';

    const markdown =
      source && source.body !== null
        ? source.body
        : docToMarkdown(doc, {
            linkTarget: (id) => linkTargets(this.layout).get(id) ?? null,
            titleOf: (id) => (this.state.pages[id] ? displayTitle(this.state.pages[id]!) : null),
          });

    return { page, markdown, path: filePath };
  }

  public searchPages(query: string, limit = 20): SearchResult[] {
    // wave48: same口径 as the assistant's search_pages (wave22) —
    // a locked or unreadable page read_page refuses must not answer
    // an external caller with its title, tags or snippets
    return searchWorkspace(this.state, query, limit, 1, {
      exclude: (page) => page.encrypted || this.unreadable.has(page.id),
    });
  }

  public listTags(): TagSummary[] {
    return collectTags(this.state, this.unreadable);
  }

  public getGraph(options?: Partial<GraphOptions>): { nodes: GraphNode[]; links: GraphLink[] } {
    return buildGraph(this.state, { ...DEFAULT_GRAPH_OPTIONS, ...options });
  }

  public async createPage(params: {
    title: string;
    content?: string;
    parent?: string | null;
    tags?: string[];
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const title = params.title.trim();
    if (!title) throw new Error('Page title cannot be empty.');

    let parentId: PageId | null = null;
    if (params.parent) {
      const parentPage = this.resolvePage(params.parent);
      if (!parentPage) {
        throw new Error(`Parent page "${params.parent}" not found.`);
      }
      this.guarded(parentPage);
      parentId = parentPage.id;
    }

    const id = randomUUID().slice(0, 8);
    const now = Date.now();
    const content = params.content ? bodyOf(params.content) : undefined;
    const doc = content ? markdownToDoc(content) : emptyDoc();

    const command: Command = {
      type: 'page.create',
      id,
      parentId,
      title,
      now,
      doc,
      tags: params.tags ?? [],
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to create page: ${applied.error}`);
    }

    // wave20: a refused write (oversized page) must not leave the
    // in-memory vault claiming a page the disk does not have
    const checkpoint = this.checkpoint();
    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const page = this.state.pages[id]!;
    const placement = this.layout.get(id);
    if (!placement?.file) {
      this.restore(checkpoint);
      throw new Error(`Failed to calculate file placement for new page ${id}.`);
    }

    try {
      await this.writePageFile(id, content ?? '');
    } catch (error) {
      this.restore(checkpoint);
      throw error;
    }
    await this.saveRegistry();

    return { page, path: placement.file };
  }

  public async editPage(params: {
    page: string;
    content: string;
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const page = this.resolvePage(params.page);
    if (!page) {
      throw new Error(`Page "${params.page}" not found.`);
    }
    this.writable(page);

    const now = Date.now();
    const content = bodyOf(params.content);
    const doc = markdownToDoc(content);

    const command: Command = {
      type: 'page.setDoc',
      id: page.id,
      doc,
      now,
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to update page: ${applied.error}`);
    }

    const checkpoint = this.checkpoint();
    this.state = applied.value.state;
    const placement = this.layout.get(page.id);
    if (!placement?.file) {
      this.restore(checkpoint);
      throw new Error(`Page ${page.id} has no file placement.`);
    }

    // Invalidate cached source body to ensure fresh render
    const source = this.sources.get(page.id);
    if (source) {
      this.sources.set(page.id, { ...source, body: null });
    }

    try {
      await this.writePageFile(page.id, content);
    } catch (error) {
      this.restore(checkpoint);
      throw error;
    }
    return { page: this.state.pages[page.id]!, path: placement.file };
  }

  public async appendToPage(params: {
    page: string;
    content: string;
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const existing = this.readPage(params.page);
    const newContent = existing.markdown.trim()
      ? `${existing.markdown.trimEnd()}\n\n${params.content.trimStart()}`
      : params.content;

    return this.editPage({ page: params.page, content: newContent });
  }

  public async trashPage(identifier: string): Promise<PageMeta> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const page = this.resolvePage(identifier);
    if (!page) {
      throw new Error(`Page "${identifier}" not found.`);
    }
    this.guarded(page);

    const now = Date.now();
    const command: Command = {
      type: 'page.trash',
      id: page.id,
      now,
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to trash page: ${applied.error}`);
    }

    // wave21: the whole subtree travels into .trash, as the tool
    // promises; moving only the target file left subpage files behind
    // to resurrect as ghost folders on reload. A failed move rolls the
    // files and the in-memory state back instead of drifting apart.
    const checkpoint = this.checkpoint();
    const previousLayout = this.layout;
    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const subtree = [page, ...descendantsOf(this.state.pages, page.id)];
    const moves: Array<{ from: string; to: string }> = [];
    for (const member of subtree) {
      const from = previousLayout.get(member.id)?.file;
      const to = this.layout.get(member.id)?.file;
      if (from && to && from !== to) moves.push({ from, to });
    }
    const done: Array<{ from: string; to: string }> = [];
    try {
      for (const move of moves) {
        const toPath = path.join(this.vaultPath, move.to);
        await this.assertNoSymlinkAncestors(toPath);
        await mkdir(path.dirname(toPath), { recursive: true });
        // never overwrite a file already sitting in the trash
        const occupied = await lstat(toPath).then(
          () => true,
          () => false,
        );
        if (occupied) throw new Error(`"${move.to}" already exists in the trash.`);
        await rename(path.join(this.vaultPath, move.from), toPath);
        done.push(move);
      }
      // wave23: registry first, prune after — pruning first removed the
      // very folders a rollback needed to move files back into
      await this.saveRegistry();
      // the emptied source folders must go too, or reload resurrects
      // them as ghost folder pages; non-empty folders stay untouched
      for (const move of moves) {
        let dir = dirname(move.from);
        while (dir) {
          const pruned = await rmdir(path.join(this.vaultPath, dir)).then(
            () => true,
            () => false,
          );
          if (!pruned) break;
          dir = dirname(dir);
        }
      }
    } catch (error) {
      const failures: unknown[] = [error];
      for (const move of done.reverse()) {
        try {
          await mkdir(path.dirname(path.join(this.vaultPath, move.from)), { recursive: true });
          await rename(path.join(this.vaultPath, move.to), path.join(this.vaultPath, move.from));
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      this.restore(checkpoint);
      if (failures.length > 1)
        throw new AggregateError(failures, 'Trashing failed and rolling back did not fully succeed.', {
          cause: error,
        });
      throw error;
    }
    return this.state.pages[page.id]!;
  }

  public async todaysNote(): Promise<{ page: PageMeta; markdown: string; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const today = new Date();
    const key = dateKey(today);
    const existing = findDailyNote(this.state, key);
    if (existing) {
      return this.readPage(existing.id);
    }

    let journal = findJournal(this.state);
    const now = Date.now();

    if (!journal) {
      const journalId = randomUUID().slice(0, 8);
      const createJournal: Command = {
        type: 'page.create',
        id: journalId,
        parentId: null,
        now,
        title: JOURNAL_TITLE,
        kind: 'journal',
      };
      const applied = applyCommand(this.state, createJournal);
      if (!applied.ok) {
        throw new Error(`Failed to create Journal: ${applied.error}`);
      }
      this.state = applied.value.state;
      this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);
      journal = this.state.pages[journalId]!;
      await this.writePageFile(journalId, '');
    }

    const id = randomUUID().slice(0, 8);
    const siblings = childrenOf(this.state.pages, journal.id);
    const title = dailyTitle(today);

    const command: Command = {
      type: 'page.create',
      id,
      parentId: journal.id,
      now,
      title,
      dailyDate: key,
      index: dailyInsertIndex(siblings, key),
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to create today's note: ${applied.error}`);
    }

    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const placement = this.layout.get(id);
    if (!placement?.file) {
      throw new Error('Failed to locate placement for daily note.');
    }

    const initialContent = `# ${title}\n\n`;
    await this.writePageFile(id, initialContent);
    await this.saveRegistry();

    return {
      page: this.state.pages[id]!,
      markdown: initialContent,
      path: placement.file,
    };
  }

  // enough of the in-memory vault to undo a mutation whose write was
  // refused, so memory never claims content the disk does not hold
  private checkpoint() {
    return {
      state: this.state,
      layout: new Map(this.layout),
      sources: new Map(this.sources),
      texts: new Map(this.texts),
      folderOnly: new Set(this.folderOnly),
      reserved: new Set(this.reserved),
      unreadable: new Set(this.unreadable),
    };
  }

  private restore(checkpoint: ReturnType<McpVaultManager['checkpoint']>): void {
    this.state = checkpoint.state;
    this.layout = checkpoint.layout;
    this.sources = checkpoint.sources;
    this.texts = checkpoint.texts;
    this.folderOnly = checkpoint.folderOnly;
    this.reserved = checkpoint.reserved;
    this.unreadable = checkpoint.unreadable;
  }

  private async writePageFile(pageId: PageId, bodyText: string): Promise<void> {
    const page = this.state.pages[pageId];
    const placement = this.layout.get(pageId);
    if (!page || !placement?.file) return;

    const parent = page.parentId ? this.state.pages[page.parentId] : undefined;
    const parentDatabase = parent?.kind === 'database' ? parent.database : null;

    const managed = managedFrontmatter(page, basename(placement.folder), parentDatabase);
    const source = this.sources.get(pageId) ?? null;
    const frontmatter = composeFrontmatter(managed, page.extra, source);

    const fullText = renderPageText(frontmatter, source, bodyText);
    // wave20: the exact rendered text, frontmatter included, must stay
    // within the size Morrow reopens; past it the loader marks the page
    // unreadable and it can no longer be edited, trashed or deleted in
    // the app. Refuse before writing so the old file survives.
    if (fullText.length > MAX_PAGE_BYTES) {
      throw new Error(
        `Page "${displayTitle(page)}" is too large to save: ` +
          `${fullText.length.toLocaleString('en-US')} characters, past the ` +
          `${MAX_PAGE_BYTES.toLocaleString('en-US')} limit Morrow can reopen. ` +
          'Nothing was written; shorten the content and try again.',
      );
    }
    const absolutePath = path.join(this.vaultPath, placement.file);

    await this.writeAtomic(absolutePath, fullText);
    this.texts.set(pageId, fullText);
  }

  // wave23: MCP writes must not follow a symlinked folder out of the
  // vault (the desktop shell checks this; MCP did not). Every existing
  // ancestor between the vault root and the target must be a real folder.
  private async assertNoSymlinkAncestors(absolutePath: string): Promise<void> {
    const relative = path.relative(this.vaultPath, absolutePath);
    const parts = relative.split(path.sep).slice(0, -1);
    let current = this.vaultPath;
    for (const part of parts) {
      current = path.join(current, part);
      const info = await lstat(current).catch(() => null);
      if (!info) return;
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new Error(
          `"${relative.split(path.sep).join('/')}" passes through a link or file, so it was left untouched.`,
        );
    }
  }

  private async writeAtomic(absolutePath: string, text: string): Promise<void> {
    await this.assertNoSymlinkAncestors(absolutePath);
    const existing = await lstat(absolutePath).catch(() => null);
    if (existing?.isSymbolicLink())
      throw new Error('That path is a link to a file elsewhere, so it was left untouched.');
    const dir = path.dirname(absolutePath);
    await mkdir(dir, { recursive: true });
    const tempFile = path.join(dir, `${TEMP_PREFIX}${randomUUID().slice(0, 8)}.tmp`);
    await writeFile(tempFile, text, { encoding: 'utf8', flag: 'wx' });
    await rename(tempFile, absolutePath);
  }

  private async saveRegistry(): Promise<void> {
    const pages: Record<string, RegistryEntry> = {};
    for (const [id, placement] of [...this.layout].sort(([, a], [, b]) =>
      (a.file ?? a.folder).localeCompare(b.file ?? b.folder),
    )) {
      const page = this.state.pages[id];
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
    }

    if (this.scanTruncated) {
      const knownIds = new Set(Object.values(pages).map((entry) => entry.id));
      for (const [key, entry] of this.oldRegistry)
        if (!(key in pages) && !knownIds.has(entry.id)) pages[key] = entry;
    }
    const registryPath = path.join(this.vaultPath, MORROW_DIR, 'workspace.json');
    const content = `${JSON.stringify({ version: 1, pages }, null, 2)}\n`;
    await this.writeAtomic(registryPath, content);
  }
}

async function resolveVaultPath(customPath?: string): Promise<string> {
  if (customPath) {
    const resolved = path.resolve(customPath);
    const exists = await stat(resolved)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!exists) {
      throw new Error(`Specified vault path does not exist or is not a directory: ${resolved}`);
    }
    return resolved;
  }

  if (process.env.MORROW_VAULT) {
    const resolved = path.resolve(process.env.MORROW_VAULT);
    const exists = await stat(resolved)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (exists) return resolved;
  }

  // Look for .morrow in current working directory or ancestors
  let currentDir = process.cwd();
  while (true) {
    const morrowDir = path.join(currentDir, MORROW_DIR);
    const hasMorrow = await stat(morrowDir)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (hasMorrow) return currentDir;

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  // Try to read Morrow desktop vault list
  const appData =
    process.env.APPDATA ||
    (process.platform === 'darwin'
      ? path.join(process.env.HOME ?? '', 'Library', 'Application Support')
      : path.join(process.env.HOME ?? '', '.config'));

  if (appData) {
    const vaultsJson = path.join(appData, 'Morrow', 'vaults.json');
    try {
      const data = JSON.parse(await readFile(vaultsJson, 'utf8')) as {
        current?: string;
        recent?: Array<{ path: string }>;
      };
      if (data.current) {
        const exists = await stat(data.current)
          .then((s) => s.isDirectory())
          .catch(() => false);
        if (exists) return data.current;
      }
      if (Array.isArray(data.recent) && data.recent[0]?.path) {
        const exists = await stat(data.recent[0].path)
          .then((s) => s.isDirectory())
          .catch(() => false);
        if (exists) return data.recent[0].path;
      }
    } catch {
      // Ignored
    }
  }

  // Fallback to process.cwd()
  return process.cwd();
}
