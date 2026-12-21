import { isEncryptedFilePath } from '../../core/crypto';
import type { FileId, FileMeta, PageId } from '../../core/model';
import type { StoredFile } from '../../storage/repository';
import { t } from '../i18n';
import { toast } from '../ui';
import { activeRoute } from '../router';
import { getSession } from '../workspace';
import { desktop } from './desktop';
import { newId } from './files';
import { recordedEgress, recordedImport, recordedSaveFile } from './recordedSave';
import { getPreferences } from './preferences';

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
// patrol NO-GO 2: one batch (drop/paste/pick) also has an aggregate
// cap, checked from sizes before any file is read into memory
export const MAX_STORE_TOTAL_BYTES = 500 * 1024 * 1024;

const urls = new Map<FileId, Promise<string | null>>();

// files in a vault load straight from disk, browser storage hands out object urls created once per file
export function fileUrl(id: FileId): Promise<string | null> {
  const direct = getSession().fileUrl(id);
  if (direct) return Promise.resolve(direct);
  const load = () =>
    getSession()
      .getFile(id)
      .then((file) => (file ? URL.createObjectURL(new Blob([file.data], { type: file.meta.type })) : null))
      .catch(() => null);
  // S5: an encrypted attachment is never cached — a cached blob url
  // would keep rendering after the page locks, and a cached null
  // from while it was locked would block it after unlock
  if (isEncryptedFilePath(id)) return load();
  let url = urls.get(id);
  if (!url) {
    url = load();
    urls.set(id, url);
    void url.then((value) => {
      if (!value && urls.get(id) === url) urls.delete(id);
    });
  }
  return url;
}

// the page files are being added to, the one open where the person is working
function activePageId(): PageId | null {
  const route = activeRoute();
  return route.name === 'page' ? route.id : null;
}

// reads and stores files, returns their metadata only once every file is safely saved. they go where the
// setting says for the page they belong to, the open page unless another is named
export async function storeFiles(files: File[], pageId: PageId | null = activePageId()): Promise<FileMeta[]> {
  const withinFile = files.filter((file) => file.size <= MAX_FILE_BYTES);
  const accepted: File[] = [];
  let total = 0;
  for (const file of withinFile) {
    if (total + file.size > MAX_STORE_TOTAL_BYTES) continue;
    total += file.size;
    accepted.push(file);
  }
  if (accepted.length < files.length) toast(t('toasts.filesTooLarge'), { tone: 'error' });
  if (accepted.length === 0) return [];
  // patrol 0952-11: every attachment batch that enters the vault
  // (drop/paste/pick/cover/property/share-capture) is recorded,
  // intent first; counts and bytes only, never filenames
  let metas: FileMeta[] = [];
  try {
    await recordedImport('attachment store', async () => {
      // sequential reads: a batch never holds every file's bytes in flight
      // beyond the aggregate cap above
      const stored: StoredFile[] = [];
      for (const file of accepted) {
        stored.push({
          meta: {
            id: newId(),
            name: file.name || 'file',
            type: file.type || 'application/octet-stream',
            size: file.size,
            createdAt: Date.now(),
          },
          data: await file.arrayBuffer(),
        });
      }
      const result = await getSession().addFiles(stored, {
        pageId,
        layout: getPreferences().attachmentFolder,
      });
      if (!result.ok) throw new Error(result.error);
      metas = result.value;
      return `${metas.length} attachments, ${total} bytes`;
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { tone: 'error' });
    return [];
  }
  return metas;
}

export async function downloadFile(id: FileId): Promise<void> {
  const file = await getSession().getFile(id);
  if (!file) {
    toast(t('toasts.fileMissing'), { tone: 'error' });
    return;
  }
  await recordedSaveFile(file.meta.name, file.data, file.meta.type, { label: 'attachment download' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// puts a picture from the vault on the clipboard
export async function copyImageFile(id: FileId): Promise<void> {
  // wave9: clipboard is egress — same two-phase record
  const copied = await recordedEgress('attachment image to clipboard', async () => {
    // S5: the desktop copy reads the file on disk, which for an
    // encrypted attachment is ciphertext — copy the decrypted bytes
    if (isEncryptedFilePath(id)) {
      const file = await getSession().getFile(id);
      if (!file || typeof ClipboardItem === 'undefined') return false;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ [file.meta.type]: new Blob([file.data], { type: file.meta.type }) }),
        ]);
        return true;
      } catch {
        return false;
      }
    }
    return (desktop?.vault?.copyImage(id) ?? Promise.resolve(false)).catch(() => false);
  });
  if (copied) toast(t('toasts.imageCopied'));
  else toast(t('toasts.couldNotCopyTheImage'), { tone: 'error' });
}
