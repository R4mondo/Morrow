import type { VaultScan } from '../core/vault/load';
import type { VaultOp, VaultOpResult } from '../core/vault/plan';

export interface VaultChange {
  // a page file, or a folder when dir is set
  path: string;
  // null when the path no longer exists
  text: string | null;
  mtime: number;
  birthtime: number;
  dir?: boolean;
  // set for files other than pages, such as images
  other?: boolean;
  // wave24: the bytes were not valid UTF-8; text is a lossy rendering
  // and the page must go read only, never be parsed or overwritten
  invalidUtf8?: boolean;
}

export interface VaultFileInfo {
  path: string;
  size: number;
  mtime: number;
}

// everything the vault storage needs from the file system, the desktop shell provides it
export interface VaultBridge {
  readonly root: string;
  scan(): Promise<VaultScan>;
  // runs operations in order and stops at the first one that fails, the result has one entry per attempt
  apply(ops: VaultOp[]): Promise<VaultOpResult[]>;
  readText(path: string): Promise<string | null>;
  readBytes(path: string): Promise<ArrayBuffer | null>;
  // patrol 1732 P2: at most maxBytes from the front of the file, for
  // reading a stored attachment's name without loading/decrypting it whole
  readBytesPrefix?(path: string, maxBytes: number): Promise<ArrayBuffer | null>;
  // creates a new file, never replaces one
  createFile(path: string, data: ArrayBuffer): Promise<void>;
  // writes over a file that is already there, failing when it is gone
  replaceFile?(path: string, data: ArrayBuffer): Promise<void>;
  exists(path: string): Promise<boolean>;
  listFiles(dir: string): Promise<VaultFileInfo[]>;
  onChange(listener: (changes: VaultChange[]) => void): () => void;
  fileUrl(path: string): string | null;
}
