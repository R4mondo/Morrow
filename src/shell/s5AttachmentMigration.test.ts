// S5 remainder (kimi26): attachments that already existed in
// plaintext before a page was protected — and plaintext references
// an already-encrypted page still carries (legacy vaults, cover
// picker) — are migrated to encrypted blobs under opaque names.
// The plaintext original is removed unless another page or a kept
// history snapshot still references it.
import { describe, expect, it } from 'vitest';
import type { DocNode, PageId } from '../core/model';
import { backupFileIds } from '../core/portability';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';

let counter = 0;
const newId = () => `id${++counter}`;
const SECRET = 'EXHIBIT-SECRET-BYTES-42';
const PASSWORD = 'hunter2 but longer';

async function open(vault: MemoryVault): Promise<WorkspaceSession> {
  const session = await WorkspaceSession.open(new VaultRepository(vault, newId), { delayMs: 0 });
  if (!session.ok) throw new Error(session.error);
  return session.value;
}

function idOf(session: WorkspaceSession, title: string): PageId {
  const page = Object.values(session.getState().pages).find((candidate) => candidate.title === title);
  if (!page) throw new Error(`no page ${title}`);
  return page.id;
}

function diskContains(vault: MemoryVault, needle: string): boolean {
  for (const [path, value] of vault.files) {
    if (path.includes(needle)) return true;
    const text = typeof value === 'string' ? value : new TextDecoder().decode(value);
    if (text.includes(needle)) return true;
  }
  return false;
}

const diaryVault = () =>
  new MemoryVault({
    'Diary.md':
      '---\ncover: attachments/scan.png\n---\nDear diary.\n\n![scan](attachments/scan.png)\n\n[secret-exhibit.pdf](attachments/secret-exhibit.pdf)\n',
    'attachments/scan.png': SECRET,
    'attachments/secret-exhibit.pdf': SECRET,
    'Open.md': 'open\n',
  });

describe('S5 existing plaintext attachments migrate on protect', () => {
  it('encrypts pre-existing image, attachment and cover; no plaintext name or bytes remain', async () => {
    const vault = diaryVault();
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);

    expect(diskContains(vault, SECRET)).toBe(false);
    expect(diskContains(vault, 'secret-exhibit')).toBe(false);
    expect(diskContains(vault, 'scan.png')).toBe(false);
    expect(vault.files.has('attachments/scan.png')).toBe(false);
    expect(vault.files.has('attachments/secret-exhibit.pdf')).toBe(false);

    const page = session.getState().pages[diary]!;
    expect(page.cover?.endsWith('.morrow-enc')).toBe(true);
    const doc = session.getState().docs[diary]!;
    const fileIds = (doc.content ?? [])
      .map((node) => node.attrs?.fileId)
      .filter((value): value is string => typeof value === 'string');
    expect(fileIds.length).toBeGreaterThan(0);
    expect(fileIds.every((id) => id.endsWith('.morrow-enc'))).toBe(true);

    // unlocked read still returns the original name and bytes
    const attachment = fileIds.find((id) => id !== page.cover) ?? fileIds[0]!;
    const read = await session.getFile(attachment);
    expect(read).not.toBeNull();
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    expect(session.fileUrl(attachment)).toBeNull();

    await session.lockPage(diary);
    expect(await session.getFile(attachment)).toBeNull();
    await session.close();

    // reopen + unlock: references survive inside the ciphertext
    const reopened = await open(vault);
    const diary2 = idOf(reopened, 'Diary');
    expect((await reopened.unlockPage(diary2, PASSWORD)).ok).toBe(true);
    const read2 = await reopened.getFile(attachment);
    expect(new TextDecoder().decode(read2!.data)).toBe(SECRET);
    expect(reopened.getState().pages[diary2]!.cover).toBe(page.cover);
    await reopened.close();
  });

  it('a file shared with a plain page stays for that page; the encrypted page gets its own blob', async () => {
    const vault = new MemoryVault({
      'Diary.md': 'Dear diary.\n\n![scan](attachments/scan.png)\n',
      'Open.md': 'open\n\n![scan](attachments/scan.png)\n',
      'attachments/scan.png': SECRET,
    });
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);

    // shared original remains readable for the plain page
    expect(vault.files.has('attachments/scan.png')).toBe(true);
    const openRead = await session.getFile('attachments/scan.png');
    expect(new TextDecoder().decode(openRead!.data)).toBe(SECRET);

    // the encrypted page no longer references the plaintext path
    const doc = session.getState().docs[diary]!;
    const fileIds = (doc.content ?? [])
      .map((node) => node.attrs?.fileId)
      .filter((value): value is string => typeof value === 'string');
    expect(fileIds).toHaveLength(1);
    expect(fileIds[0]!.endsWith('.morrow-enc')).toBe(true);
    await session.lockPage(diary);
    expect(await session.getFile(fileIds[0]!)).toBeNull();
    // plain page unaffected by the lock
    expect(await session.getFile('attachments/scan.png')).not.toBeNull();
    await session.close();
  });

  it('a dangling reference does not block protecting', async () => {
    const vault = new MemoryVault({
      'Diary.md': 'Dear diary.\n\n![gone](attachments/gone.png)\n',
    });
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);
    await session.close();
  });

  it('unprotect after migration restores readable attachments with original names', async () => {
    const vault = diaryVault();
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);
    expect((await session.unprotectPage(diary)).ok).toBe(true);
    const doc = session.getState().docs[diary]!;
    const fileIds = (doc.content ?? [])
      .map((node) => node.attrs?.fileId)
      .filter((value): value is string => typeof value === 'string');
    expect(fileIds.length).toBeGreaterThan(0);
    for (const id of fileIds) {
      const read = await session.getFile(id);
      expect(read).not.toBeNull();
      expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
      expect(['scan.png', 'secret-exhibit.pdf']).toContain(read!.meta.name);
    }
    await session.close();
  });
});

describe('S5 legacy plaintext references migrate on unlock', () => {
  it('an encrypted page still referencing a plaintext file is migrated when unlocked', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);
    // simulate a legacy / cover-picker plaintext reference landing
    // in the encrypted page
    vault.files.set('attachments/legacy-secret.pdf', SECRET);
    const doc: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'fileAttachment',
          attrs: { fileId: 'attachments/legacy-secret.pdf', name: 'legacy-secret.pdf' },
        },
      ],
    };
    expect(session.execute({ type: 'page.setDoc', id: diary, doc, now: 5 }).ok).toBe(true);
    await session.flush();
    await session.lockPage(diary);
    await session.close();

    const reopened = await open(vault);
    const diary2 = idOf(reopened, 'Diary');
    expect((await reopened.unlockPage(diary2, PASSWORD)).ok).toBe(true);
    // plaintext original gone, reference rewritten, bytes readable
    expect(vault.files.has('attachments/legacy-secret.pdf')).toBe(false);
    expect(diskContains(vault, SECRET)).toBe(false);
    const doc2 = reopened.getState().docs[diary2]!;
    const fileId = doc2.content![0]!.attrs?.fileId as string;
    expect(fileId.endsWith('.morrow-enc')).toBe(true);
    const read = await reopened.getFile(fileId);
    expect(read!.meta.name).toBe('legacy-secret.pdf');
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    await reopened.close();

    // and the rewritten reference persisted: reopen, unlock, read
    const again = await open(vault);
    const diary3 = idOf(again, 'Diary');
    expect((await again.unlockPage(diary3, PASSWORD)).ok).toBe(true);
    const doc3 = again.getState().docs[diary3]!;
    expect(doc3.content![0]!.attrs?.fileId).toBe(fileId);
    expect(await again.getFile(fileId)).not.toBeNull();
    await again.close();
  });
});

describe('S5 session-introduced plaintext references and backup carrier', () => {
  it('locking migrates a plaintext file referenced during the unlocked session', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);
    vault.files.set('attachments/picked-secret.pdf', SECRET);
    const doc: DocNode = {
      type: 'doc',
      content: [
        {
          type: 'fileAttachment',
          attrs: { fileId: 'attachments/picked-secret.pdf', name: 'picked-secret.pdf' },
        },
      ],
    };
    expect(session.execute({ type: 'page.setDoc', id: diary, doc, now: 5 }).ok).toBe(true);
    await session.flush();
    await session.lockPage(diary);
    expect(vault.files.has('attachments/picked-secret.pdf')).toBe(false);
    expect(diskContains(vault, SECRET)).toBe(false);
    expect((await session.unlockPage(diary, PASSWORD)).ok).toBe(true);
    const fileId = session.getState().docs[diary]!.content![0]!.attrs?.fileId as string;
    expect(fileId.endsWith('.morrow-enc')).toBe(true);
    const read = await session.getFile(fileId);
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    await session.close();
  });

  it('a backup never carries a file an encrypted page references, even via a plain page copy', async () => {
    const vault = diaryVault();
    const session = await open(vault);
    const diary = idOf(session, 'Diary');
    const openPage = idOf(session, 'Open');
    expect((await session.protectPage(diary, PASSWORD)).ok).toBe(true);
    const doc = session.getState().docs[diary]!;
    const blobIds = (doc.content ?? [])
      .map((node) => node.attrs?.fileId)
      .filter((value): value is string => typeof value === 'string');
    expect(blobIds.length).toBeGreaterThan(0);
    // copy the attachment node into the plain page
    expect(session.execute({ type: 'page.setDoc', id: openPage, doc, now: 7 }).ok).toBe(true);
    const ids = backupFileIds(session.getState(), [], session.unreadable);
    for (const blobId of blobIds) expect(ids.has(blobId)).toBe(false);
    await session.close();
  });
});
