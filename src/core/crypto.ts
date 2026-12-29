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
// v2 (patrol 1732 P2): the name/type header is sealed separately at
// the front of the blob, so listing a name reads a small prefix
// instead of decrypting a whole (up to 100MB) attachment. The data
// segment's AAD carries a hash of the header ciphertext, so a
// swapped/tampered header fails the full read too. v1 blobs stay
// readable whole.
// v3 (patrol 1752 P2): the header AAD also binds the blob's opaque
// file name. A v2 header transplanted between two blobs of the
// same page key forged the display name (the full read still
// failed on the data binding, but lists/chips showed the donor's
// name); a prefix-only name read cannot verify anything inside the
// blob an attacker could not copy along with the header, so the
// anchor has to be outside the bytes. The basename, not the full
// path: renaming a folder moves its attachments with it and must
// not strand them, while a transplanted header or a renamed blob
// file fails closed. New repository writes are v3; v1/v2 blobs a
// page references are re-sealed v3 when it unlocks.
const FILE_MAGIC_V2 = new TextEncoder().encode('MORROWF2');
const FILE_MAGIC_V3 = new TextEncoder().encode('MORROWF3');
const FILE_HEADER_AAD = new TextEncoder().encode('MORROWF2:header');
const fileHeaderAad = (boundName: string): Uint8Array =>
  new TextEncoder().encode(`MORROWF3:header:${boundName}`);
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

export interface FileHeader {
  name: string;
  type: string;
}

function parseFileHeader(header: unknown): FileHeader | null {
  if (!isRecord(header)) return null;
  return {
    name: typeof header.name === 'string' && header.name ? header.name.slice(0, 500) : 'file',
    type:
      typeof header.type === 'string' && header.type
        ? header.type.slice(0, 200)
        : 'application/octet-stream',
  };
}

// the plain container's header sits at the front: a prefix is enough
export function plainFileHeader(prefix: Uint8Array): FileHeader | null {
  if (!startsWith(prefix, PLAIN_FILE_MAGIC)) return null;
  const packed = prefix.subarray(PLAIN_FILE_MAGIC.length);
  if (packed.length < 4) return null;
  const headerLength = new DataView(packed.buffer, packed.byteOffset).getUint32(0);
  if (headerLength > MAX_FILE_HEADER_BYTES || 4 + headerLength > packed.length) return null;
  try {
    return parseFileHeader(
      JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + headerLength))),
    );
  } catch {
    return null;
  }
}

function startsWith(bytes: Uint8Array, magic: Uint8Array): boolean {
  return bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte);
}

export function isEncryptedFileBytes(bytes: Uint8Array): boolean {
  return (
    startsWith(bytes, FILE_MAGIC) ||
    startsWith(bytes, FILE_MAGIC_V2) ||
    startsWith(bytes, FILE_MAGIC_V3)
  );
}

export function isEncryptedFileV2(bytes: Uint8Array): boolean {
  return startsWith(bytes, FILE_MAGIC_V2);
}

export function isEncryptedFileV3(bytes: Uint8Array): boolean {
  return startsWith(bytes, FILE_MAGIC_V3);
}

/** header sealed at the front (v2/v3): a prefix read can list the name */
export function hasSealedFileHeader(bytes: Uint8Array): boolean {
  return isEncryptedFileV2(bytes) || isEncryptedFileV3(bytes);
}

// boundName is the blob's opaque basename: given, the write is v3
// and only opens under that name; omitted, an unbound v2 blob
// (direct callers with no file name yet, and the legacy shape)
export async function encryptFileBytes(
  data: ArrayBuffer,
  name: string,
  type: string,
  pageKey: PageKey,
  boundName?: string,
): Promise<Uint8Array> {
  const magic = boundName ? FILE_MAGIC_V3 : FILE_MAGIC_V2;
  const header = new TextEncoder().encode(
    JSON.stringify({ name: name.slice(0, 500), type: type.slice(0, 200) }),
  );
  const headerIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const headerCipher = new Uint8Array(
    await subtle().encrypt(
      {
        name: 'AES-GCM',
        iv: headerIv as BufferSource,
        additionalData: (boundName ? fileHeaderAad(boundName) : FILE_HEADER_AAD) as BufferSource,
      },
      pageKey.key,
      header as BufferSource,
    ),
  );
  const headerSegment = new Uint8Array(4 + headerIv.length + headerCipher.length);
  new DataView(headerSegment.buffer).setUint32(0, headerIv.length + headerCipher.length);
  headerSegment.set(headerIv, 4);
  headerSegment.set(headerCipher, 4 + headerIv.length);
  const dataIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const dataCipher = new Uint8Array(
    await subtle().encrypt(
      {
        name: 'AES-GCM',
        iv: dataIv as BufferSource,
        additionalData: (await headerBinding(headerSegment)) as BufferSource,
      },
      pageKey.key,
      data,
    ),
  );
  const blob = new Uint8Array(
    magic.length + headerSegment.length + dataIv.length + dataCipher.length,
  );
  blob.set(magic, 0);
  blob.set(headerSegment, magic.length);
  blob.set(dataIv, magic.length + headerSegment.length);
  blob.set(dataCipher, magic.length + headerSegment.length + dataIv.length);
  return blob;
}

async function headerBinding(headerSegment: Uint8Array): Promise<Uint8Array> {
  const digest = new Uint8Array(await subtle().digest('SHA-256', headerSegment as BufferSource));
  const aad = new Uint8Array(FILE_MAGIC_V2.length + digest.length);
  aad.set(FILE_MAGIC_V2, 0);
  aad.set(digest, FILE_MAGIC_V2.length);
  return aad;
}

// the sealed header segment of a v2/v3 blob, when the prefix holds it whole
function sealedHeaderSegment(prefix: Uint8Array): Uint8Array | null {
  if (!hasSealedFileHeader(prefix)) return null;
  const rest = prefix.subarray(FILE_MAGIC_V2.length);
  if (rest.length < 4) return null;
  const segmentLength = new DataView(rest.buffer, rest.byteOffset).getUint32(0);
  if (segmentLength <= 12 || segmentLength > MAX_FILE_HEADER_BYTES + 64) return null;
  if (rest.length < 4 + segmentLength) return null;
  return rest.subarray(0, 4 + segmentLength);
}

// name/type from a v2/v3 prefix alone — no data segment read or
// decrypted. null for v1 (header inside the whole-blob ciphertext),
// a wrong key, a tampered/transplanted header, or a v3 blob read
// under any basename but its own (boundName omitted never opens v3).
export async function decryptFileHeader(
  prefix: Uint8Array,
  pageKey: PageKey,
  boundName?: string,
): Promise<FileHeader | null> {
  const segment = sealedHeaderSegment(prefix);
  if (!segment) return null;
  const aad = isEncryptedFileV3(prefix)
    ? boundName
      ? fileHeaderAad(boundName)
      : null
    : FILE_HEADER_AAD;
  if (!aad) return null;
  try {
    const plain = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: segment.subarray(4, 16) as BufferSource,
        additionalData: aad as BufferSource,
      },
      pageKey.key,
      segment.subarray(16) as BufferSource,
    );
    return parseFileHeader(JSON.parse(new TextDecoder().decode(plain)));
  } catch {
    return null;
  }
}

// null when the key is wrong or the blob was changed — never garbage
export async function decryptFileBytes(
  blob: Uint8Array,
  pageKey: PageKey,
  boundName?: string,
): Promise<FileBytes | null> {
  if (hasSealedFileHeader(blob)) {
    const segment = sealedHeaderSegment(blob);
    if (!segment) return null;
    const header = await decryptFileHeader(blob, pageKey, boundName);
    if (!header) return null;
    const dataStart = FILE_MAGIC_V2.length + segment.length;
    if (blob.length <= dataStart + 12) return null;
    try {
      const data = await subtle().decrypt(
        {
          name: 'AES-GCM',
          iv: blob.subarray(dataStart, dataStart + 12) as BufferSource,
          additionalData: (await headerBinding(segment)) as BufferSource,
        },
        pageKey.key,
        blob.subarray(dataStart + 12) as BufferSource,
      );
      return { name: header.name, type: header.type, data };
    } catch {
      return null;
    }
  }
  if (!startsWith(blob, FILE_MAGIC) || blob.length <= FILE_MAGIC.length + 12) return null;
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
