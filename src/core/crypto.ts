// password protected pages: the whole page file is encrypted, only the settings needed to decrypt it stay readable
import { isRecord } from './doc';
import { splitFrontmatter } from './vault/frontmatter';

export const CIPHER = 'aes-256-gcm';
const KDF = 'pbkdf2-sha256';
export const ITERATIONS = 600_000;
const MARKER = 'morrow-encrypted';

export interface PageKey {
  key: CryptoKey;
  salt: Uint8Array;
  iterations: number;
}

const subtle = () => {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new Error('Encryption is not available here.');
  return api;
};

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations = ITERATIONS,
): Promise<PageKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const key = await subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { key, salt, iterations };
}

export async function newPageKey(password: string): Promise<PageKey> {
  return deriveKey(password, globalThis.crypto.getRandomValues(new Uint8Array(16)));
}

export interface EncryptedHeader {
  salt: Uint8Array;
  iv: Uint8Array;
  iterations: number;
  body: string;
}

// reads the plain settings at the top of an encrypted page, null for an ordinary page
export function readEncrypted(text: string): EncryptedHeader | null {
  // most pages are not encrypted, a quick look spares parsing their frontmatter twice on every load
  if (!text.includes(MARKER)) return null;
  const split = splitFrontmatter(text);
  const data = split.data;
  if (!data || !isRecord(data) || data[MARKER] !== CIPHER) return null;
  // wave88: the marker alone decides the page is encrypted. A changed
  // salt/iv/iterations must fail closed — still locked, decrypt null —
  // never read as an ordinary page (its ciphertext editable and
  // overwritable) and never throw or derive for hours on unlock.
  const bounded = (value: unknown, most: number): Uint8Array => {
    try {
      const bytes = fromBase64(String(value ?? ''));
      return bytes.length <= most ? bytes : new Uint8Array(0);
    } catch {
      return new Uint8Array(0);
    }
  };
  const iterations =
    typeof data.iterations === 'number' && Number.isFinite(data.iterations) && data.iterations >= 100_000
      ? Math.min(Math.floor(data.iterations), ITERATIONS * 4)
      : ITERATIONS;
  return {
    salt: bounded(data.salt, 64),
    iv: bounded(data.iv, 64),
    iterations,
    body: split.body.trim(),
  };
}

export function isEncryptedText(text: string): boolean {
  return readEncrypted(text) !== null;
}

// the file that goes to disk: settings to decrypt it, then the encrypted page as base64
export async function encryptPage(plain: string, pageKey: PageKey): Promise<string> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      pageKey.key,
      new TextEncoder().encode(plain),
    ),
  );
  const lines = toBase64(cipher).match(/.{1,76}/g) ?? [''];
  return [
    '---',
    `${MARKER}: ${CIPHER}`,
    `kdf: ${KDF}`,
    `iterations: ${pageKey.iterations}`,
    `salt: ${toBase64(pageKey.salt)}`,
    `iv: ${toBase64(iv)}`,
    '---',
    'This page is encrypted with a password in Morrow.',
    '',
    ...lines,
    '',
  ].join('\n');
}

// ---- attachment bytes for an encrypted page (S5): the file on disk
// is an opaque-named blob, AES-256-GCM under the owning page's key,
// with the original name and type inside the ciphertext. A plain
// container with the same inner shape is what removing encryption
// leaves behind, so the reference in the (now plain) page keeps
// resolving to the original name/type without a rename rewrite.
export const ENCRYPTED_FILE_SUFFIX = '.morrow-enc';
const FILE_MAGIC = new TextEncoder().encode('MORROWF1');
const PLAIN_FILE_MAGIC = new TextEncoder().encode('MORROWP1');
const MAX_FILE_HEADER_BYTES = 64 * 1024;

export function isEncryptedFilePath(path: string): boolean {
  return path.toLowerCase().endsWith(ENCRYPTED_FILE_SUFFIX);
}

export interface FileBytes {
  name: string;
  type: string;
  data: ArrayBuffer;
}

function packFile(name: string, type: string, data: ArrayBuffer): Uint8Array {
  const header = new TextEncoder().encode(
    JSON.stringify({ name: name.slice(0, 500), type: type.slice(0, 200) }),
  );
  const packed = new Uint8Array(4 + header.length + data.byteLength);
  new DataView(packed.buffer).setUint32(0, header.length);
  packed.set(header, 4);
  packed.set(new Uint8Array(data), 4 + header.length);
  return packed;
}

function unpackFile(packed: Uint8Array): FileBytes | null {
  if (packed.length < 4) return null;
  const headerLength = new DataView(packed.buffer, packed.byteOffset).getUint32(0);
  if (headerLength > MAX_FILE_HEADER_BYTES || 4 + headerLength > packed.length) return null;
  try {
    const header: unknown = JSON.parse(
      new TextDecoder().decode(packed.subarray(4, 4 + headerLength)),
    );
    if (!isRecord(header)) return null;
    const name = typeof header.name === 'string' && header.name ? header.name.slice(0, 500) : 'file';
    const type =
      typeof header.type === 'string' && header.type
        ? header.type.slice(0, 200)
        : 'application/octet-stream';
    return { name, type, data: packed.slice(4 + headerLength).buffer as ArrayBuffer };
  } catch {
    return null;
  }
}

function startsWith(bytes: Uint8Array, magic: Uint8Array): boolean {
  return bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte);
}

export function isEncryptedFileBytes(bytes: Uint8Array): boolean {
  return startsWith(bytes, FILE_MAGIC);
}

export async function encryptFileBytes(
  data: ArrayBuffer,
  name: string,
  type: string,
  pageKey: PageKey,
): Promise<Uint8Array> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: FILE_MAGIC as BufferSource },
      pageKey.key,
      packFile(name, type, data) as BufferSource,
    ),
  );
  const blob = new Uint8Array(FILE_MAGIC.length + iv.length + cipher.length);
  blob.set(FILE_MAGIC, 0);
  blob.set(iv, FILE_MAGIC.length);
  blob.set(cipher, FILE_MAGIC.length + iv.length);
  return blob;
}

// null when the key is wrong or the blob was changed — never garbage
export async function decryptFileBytes(
  blob: Uint8Array,
  pageKey: PageKey,
): Promise<FileBytes | null> {
  if (!isEncryptedFileBytes(blob) || blob.length <= FILE_MAGIC.length + 12) return null;
  try {
    const plain = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: blob.subarray(FILE_MAGIC.length, FILE_MAGIC.length + 12) as BufferSource,
        additionalData: FILE_MAGIC as BufferSource,
      },
      pageKey.key,
      blob.subarray(FILE_MAGIC.length + 12) as BufferSource,
    );
    return unpackFile(new Uint8Array(plain));
  } catch {
    return null;
  }
}

export function wrapPlainFileBytes(data: ArrayBuffer, name: string, type: string): Uint8Array {
  const packed = packFile(name, type, data);
  const blob = new Uint8Array(PLAIN_FILE_MAGIC.length + packed.length);
  blob.set(PLAIN_FILE_MAGIC, 0);
  blob.set(packed, PLAIN_FILE_MAGIC.length);
  return blob;
}

// null for an ordinary file; a real file that merely starts with the
// magic but carries no valid header stays an ordinary file
export function unwrapPlainFileBytes(blob: Uint8Array): FileBytes | null {
  if (!startsWith(blob, PLAIN_FILE_MAGIC)) return null;
  return unpackFile(blob.subarray(PLAIN_FILE_MAGIC.length));
}

// null when the password is wrong or the file was changed
export async function decryptPage(
  text: string,
  password: string,
): Promise<{ plain: string; pageKey: PageKey } | null> {
  const header = readEncrypted(text);
  if (!header) return null;
  const body = header.body
    .split('\n')
    .filter((line) => /^[A-Za-z0-9+/=]+$/.test(line.trim()))
    .join('');
  try {
    const pageKey = await deriveKey(password, header.salt, header.iterations);
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: header.iv as BufferSource },
      pageKey.key,
      fromBase64(body) as BufferSource,
    );
    return { plain: new TextDecoder().decode(plain), pageKey };
  } catch {
    return null;
  }
}
