// Patrol 1752 P2s (kimi26): (1) a v2 sealed header transplanted
// between two blobs of the same page key forged the display name —
// the header AAD bound nothing outside the blob. (2) a legacy v1
// blob still decrypted whole just to list its name. (3) first-touch
// legacy-scope claim semantics pinned explicitly: a colliding vault
// that opens first claims the entry, the owner then gets defaults —
// the legacy entry carries no path binding, so this is the calibre,
// documented rather than accidental. Plus current-behaviour pins
// for the two milestone-13 step-3 quirks awaiting Raymond
// (dup-empty-class, nested classification): pinned, not settled.
import { describe, expect, it, vi } from 'vitest';
import {
  decryptFileBytes,
  decryptFileHeader,
  deriveKey,
  encryptFileBytes,
  readEncrypted,
} from '../core/crypto';
import { stampsOf } from '../core/syncGate';
import { splitFrontmatter } from '../core/vault/frontmatter';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import {
  aiModeKey,
  legacyVaultScope,
  readAiModeFor,
  vaultScope,
} from './vaultSettings';

let counter = 0;
const newId = () => `id${++counter}`;
const PASSWORD = 'hunter2 but longer';

async function open(vault: MemoryVault): Promise<WorkspaceSession> {
  const session = await WorkspaceSession.open(new VaultRepository(vault, newId), { delayMs: 0 });
  if (!session.ok) throw new Error(session.error);
  return session.value;
}

function headerSegmentLength(blob: Uint8Array): number {
  const rest = blob.subarray(8);
  return 4 + new DataView(rest.buffer, rest.byteOffset).getUint32(0);
}

describe('1752 P2 v3 header is bound to the opaque file name', () => {
  it('a transplanted header forges neither the display name nor the full read', async () => {
    const key = await deriveKey('pw', new Uint8Array(16).fill(7), 1);
    const a = await encryptFileBytes(
      new TextEncoder().encode('AAAA').buffer as ArrayBuffer,
      'Merger Plan.pdf',
      'application/pdf',
      key,
      'aaaa.morrow-enc',
    );
    const b = await encryptFileBytes(
      new TextEncoder().encode('BBBBBBBB').buffer as ArrayBuffer,
      'Lunch Menu.pdf',
      'application/pdf',
      key,
      'bbbb.morrow-enc',
    );
    expect(new TextDecoder().decode(a.subarray(0, 8))).toBe('MORROWF3');
    // bound name is the only name it opens under (folder moves keep
    // the basename, so a renamed folder does not strand the blob)
    expect((await decryptFileHeader(a.subarray(0, 8192), key, 'aaaa.morrow-enc'))?.name).toBe(
      'Merger Plan.pdf',
    );
    expect(await decryptFileHeader(a.subarray(0, 8192), key, 'bbbb.morrow-enc')).toBeNull();
    expect(await decryptFileBytes(a, key, 'bbbb.morrow-enc')).toBeNull();
    const opened = await decryptFileBytes(a, key, 'aaaa.morrow-enc');
    expect(opened?.name).toBe('Merger Plan.pdf');

    // transplant A's header segment onto B's data segment
    const aHead = headerSegmentLength(a);
    const bHead = headerSegmentLength(b);
    const forged = new Uint8Array(8 + aHead + (b.length - 8 - bHead));
    forged.set(b.subarray(0, 8), 0);
    forged.set(a.subarray(8, 8 + aHead), 8);
    forged.set(b.subarray(8 + bHead), 8 + aHead);
    expect(await decryptFileHeader(forged.subarray(0, 8192), key, 'bbbb.morrow-enc')).toBeNull();
    expect(await decryptFileBytes(forged, key, 'bbbb.morrow-enc')).toBeNull();
    // B itself is untouched
    expect((await decryptFileBytes(b, key, 'bbbb.morrow-enc'))?.name).toBe('Lunch Menu.pdf');
  });

  it('unbound writes stay v2 and readable (direct callers, legacy blobs)', async () => {
    const key = await deriveKey('pw', new Uint8Array(16).fill(7), 1);
    const blob = await encryptFileBytes(
      new TextEncoder().encode('x').buffer as ArrayBuffer,
      'Old.pdf',
      'application/pdf',
      key,
    );
    expect(new TextDecoder().decode(blob.subarray(0, 8))).toBe('MORROWF2');
    expect((await decryptFileHeader(blob.subarray(0, 8192), key))?.name).toBe('Old.pdf');
    expect((await decryptFileBytes(blob, key))?.name).toBe('Old.pdf');
  });
});

describe('1752 P2 legacy blobs upgrade on unlock, name reads stay prefix-only', () => {
  async function protectedVault() {
    const vault = new MemoryVault({
      'Diary.md': 'Dear diary.\n\n[exhibit.pdf](attachments/exhibit.pdf)\n',
      'attachments/exhibit.pdf': 'EXHIBIT-BYTES',
    });
    const session = await open(vault);
    const diary = Object.values(session.getState().pages).find((p) => p.title === 'Diary')!;
    expect((await session.protectPage(diary.id, PASSWORD)).ok).toBe(true);
    const blobPath = [...vault.files.keys()].find((p) => p.endsWith('.morrow-enc'))!;
    const pageText = vault.text('Diary.md')!;
    const header = readEncrypted(pageText)!;
    const key = await deriveKey(PASSWORD, header.salt, header.iterations);
    return { vault, session, diaryId: diary.id, blobPath, key };
  }

  it('a v1 blob referenced by the page is re-sealed v3 on unlock', async () => {
    const { vault, session, diaryId, blobPath, key } = await protectedVault();
    // roll the blob back to the v1 whole-ciphertext shape, same key
    const packedHeader = new TextEncoder().encode(
      JSON.stringify({ name: 'exhibit.pdf', type: 'application/pdf' }),
    );
    const data = new TextEncoder().encode('EXHIBIT-BYTES');
    const packed = new Uint8Array(4 + packedHeader.length + data.length);
    new DataView(packed.buffer).setUint32(0, packedHeader.length);
    packed.set(packedHeader, 4);
    packed.set(data, 4 + packedHeader.length);
    const iv = new Uint8Array(12).fill(5);
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: iv as BufferSource,
          additionalData: new TextEncoder().encode('MORROWF1') as BufferSource,
        },
        key.key,
        packed as BufferSource,
      ),
    );
    const v1 = new Uint8Array(8 + 12 + cipher.length);
    v1.set(new TextEncoder().encode('MORROWF1'), 0);
    v1.set(iv, 8);
    v1.set(cipher, 20);
    vault.files.set(blobPath, v1.buffer as ArrayBuffer);

    await session.lockPage(diaryId);
    expect((await session.unlockPage(diaryId, PASSWORD)).ok).toBe(true);

    const upgraded = new Uint8Array(vault.files.get(blobPath) as ArrayBuffer);
    expect(new TextDecoder().decode(upgraded.subarray(0, 8))).toBe('MORROWF3');
    const readBytes = vi.spyOn(vault, 'readBytes');
    await expect(session.storedFileName(blobPath)).resolves.toBe('exhibit.pdf');
    expect(readBytes).not.toHaveBeenCalled();
    const read = await session.getFile(blobPath);
    expect(new TextDecoder().decode(read!.data)).toBe('EXHIBIT-BYTES');
    expect(read!.meta.name).toBe('exhibit.pdf');
    await session.close();
  });

  it('an unbound v2 blob referenced by the page is re-sealed bound on unlock', async () => {
    const { vault, session, diaryId, blobPath, key } = await protectedVault();
    const v2 = await encryptFileBytes(
      new TextEncoder().encode('EXHIBIT-BYTES').buffer as ArrayBuffer,
      'exhibit.pdf',
      'application/pdf',
      key,
    );
    vault.files.set(blobPath, v2.buffer as ArrayBuffer);
    await session.lockPage(diaryId);
    expect((await session.unlockPage(diaryId, PASSWORD)).ok).toBe(true);
    const upgraded = new Uint8Array(vault.files.get(blobPath) as ArrayBuffer);
    expect(new TextDecoder().decode(upgraded.subarray(0, 8))).toBe('MORROWF3');
    await expect(session.storedFileName(blobPath)).resolves.toBe('exhibit.pdf');
    // the upgraded header no longer opens under another file name
    expect(
      await decryptFileHeader(upgraded.subarray(0, 8192), key, 'other.morrow-enc'),
    ).toBeNull();
    await session.close();
  });

  it('new attachments are written bound: renaming the blob file strands it, folder move does not', async () => {
    const { vault, session, blobPath } = await protectedVault();
    const blob = new Uint8Array(vault.files.get(blobPath) as ArrayBuffer);
    expect(new TextDecoder().decode(blob.subarray(0, 8))).toBe('MORROWF3');
    await expect(session.storedFileName(blobPath)).resolves.toBe('exhibit.pdf');
    // same basename in another folder (folder rename) still resolves
    const moved = `elsewhere/${blobPath.split('/').pop()}`;
    vault.files.set(moved, blob.buffer as ArrayBuffer);
    await expect(session.storedFileName(moved)).resolves.toBe('exhibit.pdf');
    // a different basename (transplant/rename) does not
    vault.files.set('attachments/forged.morrow-enc', blob.buffer as ArrayBuffer);
    await expect(session.storedFileName('attachments/forged.morrow-enc')).resolves.toBeNull();
    await expect(session.getFile('attachments/forged.morrow-enc')).resolves.toBeNull();
    await session.close();
  });
});

describe('1752 P2 first-touch legacy claim: collider-first semantics pinned', () => {
  const A = '/Users/x/Cases/Matter-94308';
  const B = '/Users/x/Cases/Matter-487656';

  it('the colliding vault that opens first claims; the owner then gets the default', () => {
    expect(legacyVaultScope(A)).toBe(legacyVaultScope(B));
    const map = new Map([[aiModeKey(legacyVaultScope(A)), 'demo']]);
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
    // B (collider) touches first: it inherits the legacy choice once,
    // the legacy entry is deleted, and A afterwards finds nothing —
    // the entry carries no path binding, so first touch is the only
    // distinguisher the migration has (documented calibre)
    expect(readAiModeFor(storage, vaultScope(B), false, legacyVaultScope(B))).toBe('demo');
    expect(map.has(aiModeKey(legacyVaultScope(A)))).toBe(false);
    expect(readAiModeFor(storage, vaultScope(A), false, legacyVaultScope(A))).toBe('local');
  });
});

describe('milestone 13 step-3 quirks: current behaviour pinned, not settled', () => {
  const explicit = (text: string) => stampsOf(splitFrontmatter(text).data).explicit;

  it('dup-empty-class family: two empty classifications grade L0, one grades unmarked', () => {
    expect(explicit('---\nclassification:\n---\nbody\n')).toBeNull();
    expect(explicit('---\nclassification:\nclassification:\n---\nbody\n')).toBe(0);
    expect(explicit("---\nclassification: ''\nclassification: ''\n---\nbody\n")).toBe(0);
    expect(explicit('---\nclassification: []\nclassification:\n---\nbody\n')).toBe(0);
    expect(explicit('---\nclassification: [null, null]\n---\nbody\n')).toBeNull();
    expect(explicit('---\nclassification:\nclassification: L1\n---\nbody\n')).toBe(1);
  });

  it('nested classification family: only the top level grades today', () => {
    expect(
      explicit('---\nclassification: L1\nproperties:\n  classification: L3\n---\nbody\n'),
    ).toBe(1);
    expect(explicit('---\nproperties:\n  classification: L3\n---\nbody\n')).toBeNull();
    expect(explicit('---\nproperties:\n  classification: L0\n---\nbody\n')).toBeNull();
    expect(
      explicit('---\nclassification: L1\nmatter:\n  detail:\n    classification: L3\n---\nbody\n'),
    ).toBe(1);
    expect(
      explicit('---\nclassification: L1\nproperties:\n  tags: [l3]\n---\nbody\n'),
    ).toBe(1);
  });
});
