// pages kept by earlier builds of morrow inside the app's own storage, copied once into a vault folder
import { mapPropertyFileIds } from '../core/database';
import { dropMissingFileRefs, remapFileIds } from '../core/doc';
import { isGradientCover } from '../core/model';
import { referencedFileIds, snapshotFileIds } from '../core/portability';
import type { FileId, PageMeta } from '../core/model';
import { fail, ok } from '../core/result';
import type { Result } from '../core/result';
import { openRepository } from '../storage/repository';
import type { WorkspaceSession } from '../storage/session';
import { t } from './i18n';

const LEGACY_DB = 'morrow';
// set by the vault chooser when pages from an earlier build should be copied into the folder being opened
export const COPY_LEGACY_KEY = 'morrow.copyLegacy';
const MIGRATED_KEY = 'morrow.legacyMigrated';

async function legacyExists(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  try {
    const databases = await indexedDB.databases();
    return databases.some((db) => db.name === LEGACY_DB);
  } catch {
    return false;
  }
}

// how many pages are waiting to be copied, zero when there is nothing or it was done before
export async function legacyPageCount(): Promise<number> {
  if (localStorage.getItem(MIGRATED_KEY) || !(await legacyExists())) return 0;
  const repository = await openRepository(LEGACY_DB);
  try {
    const loaded = await repository.load();
    return loaded.ok ? loaded.value.pages.length : 0;
  } finally {
    repository.close();
  }
}

// copies every page, image and earlier version into the open vault, the old copy is left as it was
export async function copyLegacyInto(session: WorkspaceSession): Promise<Result<number>> {
  const repository = await openRepository(LEGACY_DB);
  try {
    const loaded = await repository.load();
    if (!loaded.ok) return loaded;
    const { pages, docs } = loaded.value;
    if (pages.length === 0) {
      localStorage.setItem(MIGRATED_KEY, new Date().toISOString());
      return ok(0);
    }
    // wave15: canvas cards and covers point at files too, not only
    // image/attachment nodes in the doc body. wave28: so do earlier
    // versions — a file only a version holds was never copied, and
    // the copied version then pointed at an id nothing here holds
    const versions = await repository.allSnapshots();
    const used = referencedFileIds({
      pages: Object.fromEntries(pages.map((page) => [page.id, page])),
      docs,
    });
    for (const id of snapshotFileIds(versions, {
      pages: Object.fromEntries(pages.map((page) => [page.id, page])),
      docs,
    }))
      used.add(id);
    const ids = new Map<FileId, FileId>();
    for (const id of used) {
      const file = await repository.getFile(id);
      if (!file) continue;
      const stored = await session.addFiles([file]);
      if (!stored.ok) return stored;
      ids.set(id, stored.value[0]!.id);
    }
    const taken = new Set(Object.keys(session.getState().pages));
    // wave28: a reference whose file could not be copied is unlinked,
    // the restore rule — left as-is it dangled at an id from the old
    // storage that no file here holds
    const stored = new Set(ids.values());
    // wave29: a row's files values follow the same rule, read by the
    // parent database's definition — copied files remap to their new
    // id, uncopied ones unlink instead of dangling at the old storage
    const legacyById = new Map(pages.map((page) => [page.id, page] as const));
    const databaseOf = (page: PageMeta) => {
      const parent = page.parentId
        ? (legacyById.get(page.parentId) ?? session.getState().pages[page.parentId])
        : undefined;
      return parent?.kind === 'database' ? parent.database : null;
    };
    const remapProperties = (page: PageMeta, properties: PageMeta['properties'], fileProperties?: string[]) =>
      mapPropertyFileIds(
        fileProperties !== undefined
          ? {
              properties: fileProperties.map((id) => ({
                id,
                name: id,
                type: 'files' as const,
                options: [],
              })),
              views: [],
            }
          : databaseOf(page),
        properties,
        (id) => ids.get(id) ?? null,
      ).properties;
    const incoming: PageMeta[] = pages
      .filter((page) => !taken.has(page.id))
      .map((page) => ({
        ...page,
        properties: remapProperties(page, page.properties),
        cover:
          page.cover && ids.has(page.cover)
            ? ids.get(page.cover)!
            : page.cover && !isGradientCover(page.cover)
              ? null
              : page.cover,
      }));
    const incomingDocs = Object.fromEntries(
      incoming.map((page) => [
        page.id,
        dropMissingFileRefs(
          remapFileIds(docs[page.id] ?? { type: 'doc', content: [{ type: 'paragraph' }] }, ids),
          stored,
        ).doc,
      ]),
    );
    const result = session.execute({ type: 'pages.insert', pages: incoming, docs: incomingDocs });
    if (!result.ok) return fail(result.error);
    if (!(await session.flush())) return fail(t('toasts.legacyWriteFailed'));
    const copied = new Set(incoming.map((page) => page.id));
    const copiedVersions = versions
      .filter((snapshot) => copied.has(snapshot.pageId))
      .map((snapshot) => ({
        ...snapshot,
        doc: dropMissingFileRefs(remapFileIds(snapshot.doc, ids), stored).doc,
        ...(snapshot.properties
          ? {
              properties: remapProperties(
                legacyById.get(snapshot.pageId)!,
                snapshot.properties,
                snapshot.fileProperties,
              ),
            }
          : {}),
        ...(snapshot.cover !== undefined
          ? {
              cover:
                snapshot.cover && ids.has(snapshot.cover)
                  ? ids.get(snapshot.cover)!
                  : snapshot.cover && !isGradientCover(snapshot.cover)
                    ? null
                    : snapshot.cover,
            }
          : {}),
      }));
    await session.importSnapshots(copiedVersions).catch(() => undefined);
    localStorage.setItem(MIGRATED_KEY, new Date().toISOString());
    return ok(incoming.length);
  } finally {
    repository.close();
  }
}
