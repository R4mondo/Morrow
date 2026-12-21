// S5 block 2 (kimi26): attachments added to an encrypted page are
// encrypted with the page key — bytes and original name never sit in
// plaintext in the vault, a locked page's attachments cannot be read
// back, and removing encryption restores readable files instead of
// stranding ciphertext. Existing plaintext attachments from before
// protect are the registered remainder (see nogo ledger).
import { describe, expect, it } from 'vitest';
import type { DocNode, PageId } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import type { StoredFile } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';

let counter = 0;
const newId = () => `id${++counter}`;
const SECRET = 'EXHIBIT-SECRET-BYTES-42';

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

const stored = (name: string, type: string, text: string): StoredFile => ({
  meta: { id: newId(), name, type, size: text.length, createdAt: 1 },
  data: new TextEncoder().encode(text).buffer as ArrayBuffer,
});

const diskText = (vault: MemoryVault, path: string): string => {
  const value = vault.files.get(path);
  if (value === undefined) throw new Error(`no file ${path}`);
  return typeof value === 'string' ? value : new TextDecoder().decode(value);
};

async function protectedDiary(vault: MemoryVault) {
  const session = await open(vault);
  const diary = idOf(session, 'Diary');
  expect((await session.protectPage(diary, 'hunter2 but longer')).ok).toBe(true);
  return { session, diary };
}

describe('S5 attachment bytes are really encrypted for encrypted pages', () => {
  it('stores ciphertext under an opaque name; unlocked read returns the original', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n', 'Open.md': 'open\n' });
    const { session, diary } = await protectedDiary(vault);
    const added = await session.addFiles([stored('secret-exhibit.pdf', 'application/pdf', SECRET)], {
      pageId: diary,
      layout: 'vault',
    });
    expect(added.ok).toBe(true);
    const meta = added.ok ? added.value[0]! : null;
    expect(meta!.name).toBe('secret-exhibit.pdf');
    expect(meta!.id.endsWith('.morrow-enc')).toBe(true);
    expect(meta!.id).not.toContain('secret-exhibit');
    const onDisk = diskText(vault, meta!.id);
    expect(onDisk).not.toContain(SECRET);
    expect(onDisk).not.toContain('secret-exhibit');
    // no direct disk url: the renderer must go through decrypted bytes
    expect(session.fileUrl(meta!.id)).toBeNull();
    const read = await session.getFile(meta!.id);
    expect(read!.meta.name).toBe('secret-exhibit.pdf');
    expect(read!.meta.type).toBe('application/pdf');
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    await session.close();
  });

  it('locked (and reopened locked) attachments cannot be read; unlock restores them and the doc nodes', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const { session, diary } = await protectedDiary(vault);
    const added = await session.addFiles(
      [stored('scan.png', 'image/png', SECRET), stored('secret-exhibit.pdf', 'application/pdf', SECRET)],
      { pageId: diary, layout: 'vault' },
    );
    if (!added.ok) throw new Error(added.error);
    const [image, file] = added.value;
    const doc: DocNode = {
      type: 'doc',
      content: [
        { type: 'image', attrs: { fileId: image!.id, alt: '' } },
        { type: 'fileAttachment', attrs: { fileId: file!.id, name: 'secret-exhibit.pdf' } },
      ],
    };
    expect(session.execute({ type: 'page.setDoc', id: diary, doc, now: 5 }).ok).toBe(true);
    expect(
      session.execute({ type: 'page.setCover', id: diary, cover: image!.id, now: 6 }).ok,
    ).toBe(true);
    await session.flush();
    await session.lockPage(diary);
    expect(await session.getFile(file!.id)).toBeNull();
    expect(await session.getFile(image!.id)).toBeNull();
    await session.close();

    const reopened = await open(vault);
    expect(await reopened.getFile(file!.id)).toBeNull();
    expect((await reopened.unlockPage(diary, 'wrong password')).ok).toBe(false);
    expect(await reopened.getFile(file!.id)).toBeNull();
    expect((await reopened.unlockPage(diary, 'hunter2 but longer')).ok).toBe(true);
    const read = await reopened.getFile(file!.id);
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    const reopenedDoc = reopened.getState().docs[diary]!;
    expect(reopenedDoc.content!.map((node) => node.type)).toEqual(['image', 'fileAttachment']);
    expect(reopenedDoc.content![1]!.attrs?.name).toBe('secret-exhibit.pdf');
    expect(reopened.getState().pages[diary]!.cover).toBe(image!.id);
    await reopened.close();
  });

  it('adding to a locked encrypted page refuses instead of writing plaintext', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const { session, diary } = await protectedDiary(vault);
    await session.lockPage(diary);
    const before = vault.paths();
    const added = await session.addFiles([stored('secret-exhibit.pdf', 'application/pdf', SECRET)], {
      pageId: diary,
      layout: 'vault',
    });
    expect(added.ok).toBe(false);
    expect(vault.paths()).toEqual(before);
    await session.close();
  });

  it('plain pages keep plain attachments with a direct url', async () => {
    const vault = new MemoryVault({ 'Open.md': 'open\n' });
    const session = await open(vault);
    const openPage = idOf(session, 'Open');
    const added = await session.addFiles([stored('pic.png', 'image/png', 'PNGDATA')], {
      pageId: openPage,
      layout: 'vault',
    });
    if (!added.ok) throw new Error(added.error);
    expect(added.value[0]!.id).toBe('attachments/pic.png');
    expect(diskText(vault, 'attachments/pic.png')).toBe('PNGDATA');
    expect(session.fileUrl('attachments/pic.png')).not.toBeNull();
    await session.close();
  });

  it('removing encryption restores readable attachments, even after reopen', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const { session, diary } = await protectedDiary(vault);
    const added = await session.addFiles([stored('secret-exhibit.pdf', 'application/pdf', SECRET)], {
      pageId: diary,
      layout: 'vault',
    });
    if (!added.ok) throw new Error(added.error);
    const fileId = added.value[0]!.id;
    const doc: DocNode = {
      type: 'doc',
      content: [{ type: 'fileAttachment', attrs: { fileId, name: 'secret-exhibit.pdf' } }],
    };
    expect(session.execute({ type: 'page.setDoc', id: diary, doc, now: 5 }).ok).toBe(true);
    await session.flush();
    expect((await session.unprotectPage(diary)).ok).toBe(true);
    await session.close();

    const reopened = await open(vault);
    const read = await reopened.getFile(fileId);
    expect(read).not.toBeNull();
    expect(read!.meta.name).toBe('secret-exhibit.pdf');
    expect(read!.meta.type).toBe('application/pdf');
    expect(new TextDecoder().decode(read!.data)).toBe(SECRET);
    await reopened.close();
  });

  it('replacing an encrypted attachment (pdf highlight) stays encrypted; locked replace refuses', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const { session, diary } = await protectedDiary(vault);
    const added = await session.addFiles([stored('secret-exhibit.pdf', 'application/pdf', SECRET)], {
      pageId: diary,
      layout: 'vault',
    });
    if (!added.ok) throw new Error(added.error);
    const fileId = added.value[0]!.id;
    const replaced = await session.replaceFile(
      fileId,
      new TextEncoder().encode('HIGHLIGHTED-SECRET').buffer as ArrayBuffer,
    );
    expect(replaced.ok).toBe(true);
    expect(diskText(vault, fileId)).not.toContain('HIGHLIGHTED-SECRET');
    const read = await session.getFile(fileId);
    expect(new TextDecoder().decode(read!.data)).toBe('HIGHLIGHTED-SECRET');
    expect(read!.meta.name).toBe('secret-exhibit.pdf');
    await session.lockPage(diary);
    const lockedReplace = await session.replaceFile(
      fileId,
      new TextEncoder().encode('PLAIN-OVERWRITE').buffer as ArrayBuffer,
    );
    expect(lockedReplace.ok).toBe(false);
    expect(diskText(vault, fileId)).not.toContain('PLAIN-OVERWRITE');
    await session.close();
  });

  it('tampered ciphertext reads as missing, never as garbage plaintext', async () => {
    const vault = new MemoryVault({ 'Diary.md': 'Dear diary.\n' });
    const { session, diary } = await protectedDiary(vault);
    const added = await session.addFiles([stored('secret-exhibit.pdf', 'application/pdf', SECRET)], {
      pageId: diary,
      layout: 'vault',
    });
    if (!added.ok) throw new Error(added.error);
    const fileId = added.value[0]!.id;
    const bytes = new Uint8Array(vault.files.get(fileId) as ArrayBuffer);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    expect(await session.getFile(fileId)).toBeNull();
    await session.close();
  });
});
