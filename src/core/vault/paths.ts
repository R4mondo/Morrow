// vault paths are always relative to the vault folder and use forward slashes

export const TRASH_DIR = '.trash';
export const MORROW_DIR = '.morrow';
export const ATTACHMENTS_DIR = 'attachments';

// where new pictures and files go: one folder for the vault, a folder beside each note, or a folder of
// its own for each note inside the vault's
export type AttachmentLayout = 'vault' | 'beside' | 'perNote';
export const ATTACHMENT_LAYOUTS: readonly AttachmentLayout[] = ['beside', 'perNote', 'vault'];

// a folder of pictures and files, the vault's own or one beside a note, or any folder inside one
export function isAttachmentFolder(path: string): boolean {
  return path.split('/').some((part) => part.toLowerCase() === ATTACHMENTS_DIR);
}

export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico']);

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function extension(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function stripExtension(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? path.slice(0, path.length - (name.length - dot)) : path;
}

export function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

export function isPageFile(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.canvas');
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extension(path));
}

// wave24: the temp name planMoves steps a page aside to mid-swap,
// `.morrow-move-<n>-<first 8 of the page id>` (plus .md/.canvas for the
// file). A crash between the step-aside and the page's own turn strands
// it there; that is Morrow's own namespace holding a real page, not
// another tool's hidden folder, so scans must descend and load must
// show it (the next save renames it back to its title) instead of the
// page and its subtree vanishing from every scan for good.
const STRANDED_MOVE = /^\.morrow-move-\d+-([A-Za-z0-9_-]{1,8})(\.(?:md|canvas))?$/i;

export function isStrandedMoveSegment(part: string): boolean {
  return STRANDED_MOVE.test(part);
}

export function hasStrandedMoveSegment(path: string): boolean {
  return path.split('/').some(isStrandedMoveSegment);
}

// the page-id prefix a stranded folder was stepped aside for, null when
// the folder is not a stranded temp name
export function strandedMoveIdPrefix(folder: string): string | null {
  return STRANDED_MOVE.exec(basename(folder))?.[1] ?? null;
}

// hidden folders belong to other tools, except the trash which holds
// trashed pages and a stranded mid-swap temp folder, which holds a page
export function isHiddenPath(path: string): boolean {
  return path
    .split('/')
    .some(
      (part, index) =>
        part.startsWith('.') && !(index === 0 && part === TRASH_DIR) && !isStrandedMoveSegment(part),
    );
}

// wave23: one spelling-insensitive key for every path comparison. APFS
// and NTFS treat case and NFC/NFD variants as the same file, so load,
// layout, plan and reserved must agree on identity or they fight: a
// name one layer keeps, another renames away.
export function pathKey(path: string): string {
  // wave25: re-normalise after lowering — 'İ' lowers to i + U+0307,
  // and a following below-mark must reorder before it or the same
  // name spelled in canonical order keys differently
  return path.normalize('NFC').toLowerCase().normalize('NFC');
}

// wave23: a file reference (canvas card, cover, doc fileId) may never
// address Morrow's own folders or another tool's hidden folders.
// References come from files other apps wrote, so `.morrow/history/…`
// or `.trash/…` in one must not be read, exported or deleted as if it
// were an attachment. Segment trailing dots/spaces are stripped first
// because Windows strips them too (`.morrow.` is `.morrow` there).
export function isReservedRef(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return true;
  // wave25: a lone surrogate can arrive in a crafted reference but no
  // scanned UTF-8 path ever contains one, and encodeURIComponent
  // throws on it — refuse like NUL instead of crashing export/fileUrl
  if ([...path].some((c) => c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff))
    return true;
  return path
    .normalize('NFC')
    .split('/')
    .some((part) => {
      const clean = part.replace(/[. ]+$/, '');
      // wave24: a stranded mid-swap folder is the page's own content,
      // its attachments stay addressable like any other page folder's
      if (isStrandedMoveSegment(clean)) return false;
      // the strip empties '.'/'..'/'...' segments, so '' is the one
      // dot-segment check (wave25: the old '.'/'..' branches were
      // unreachable)
      return clean === '' || clean.startsWith('.');
    });
}

export function isInTrash(path: string): boolean {
  return path === TRASH_DIR || path.startsWith(`${TRASH_DIR}/`);
}

// resolves ./ and ../ against a folder, null when the path escapes the vault
export function resolveRelative(fromDir: string, href: string): string | null {
  const parts = fromDir ? fromDir.split('/') : [];
  for (const part of href.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

// the shortest relative path from a folder to a file, as markdown links expect
export function relativePath(fromDir: string, to: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const target = to.split('/');
  let common = 0;
  while (common < from.length && common < target.length - 1 && from[common] === target[common]) common++;
  return [...Array<string>(from.length - common).fill('..'), ...target.slice(common)].join('/');
}

// Windows reserves the stem even with an extension: CON.md is still
// CON, and CONIN$/CONOUT$ plus superscript COM¹/LPT¹ are reserved too.
// Exported because a later scrub can reassemble a reserved stem from
// a title this guard passed (site page names, wave26), and every
// naming layer must apply the one rule.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])$/i;
export function isWindowsReservedStem(stem: string): boolean {
  return WINDOWS_RESERVED.test(stem);
}

// a title turned into a name every common file system accepts
export function safeFileName(title: string, maxLength = 60): string {
  // NFC so the same name spelled NFC/NFD is one file on every filesystem
  const printable = [...title.normalize('NFC')]
    .map((char) =>
      // wave25: a lone surrogate (crafted frontmatter/canvas title)
      // is not a character any filesystem or URL encoder accepts
      char.charCodeAt(0) < 32 ||
      (char.length === 1 && char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdfff)
        ? ' '
        : char,
    )
    .join('');
  // wave23: truncate by code point, not UTF-16 unit — slicing could
  // leave a lone surrogate, and truncating after the strip could leave
  // a trailing dot Windows silently removes, desyncing the registry
  let cleaned = [...printable.replace(/[<>:"/\\|?*#^[\]]/g, ' ').replace(/\s+/g, ' ')]
    .slice(0, maxLength)
    .join('')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  // 255-byte component cap (ext4/APFS/NTFS), leaving room for ".md"/".canvas"
  // and a " 2" uniquifier: cap the stem at 240 UTF-8 bytes, whole code points
  const encoder = new TextEncoder();
  while (cleaned && encoder.encode(cleaned).length > 240)
    cleaned = [...cleaned].slice(0, -1).join('').replace(/[.\s]+$/g, '');
  const stem = (cleaned.split('.')[0] ?? '').trim();
  return !cleaned || isWindowsReservedStem(stem) ? 'Untitled' : cleaned;
}

export function uniqueName(name: string, used: Set<string>, separator = ' '): string {
  let candidate = name;
  // wave25: pathKey, not toLowerCase — the İ spellings above must
  // collide here too or an export ships two names for one file
  for (let n = 2; used.has(pathKey(candidate)); n++) candidate = `${name}${separator}${n}`;
  used.add(pathKey(candidate));
  return candidate;
}

export function encodePathForUrl(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

// the copies sync apps keep when a file changed on two computers at once, and who made them
const CONFLICT_COPIES: Array<{ pattern: RegExp; app: string }> = [
  // dropbox and nextcloud: Name (Aarav's conflicted copy 2026-10-19)
  { pattern: /^(.+?) \([^()]*conflicted copy[^()]*\)$/i, app: 'your sync app' },
  // syncthing: Name.sync-conflict-20261019-101500-ABCDEFG
  { pattern: /^(.+?)\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]{7}$/, app: 'Syncthing' },
  // morrow's own sync between computers
  { pattern: /^(.+?) \(conflict from [^()]+\)$/, app: 'Morrow sync' },
];

// the file a conflict copy was made from, or null when the path is not one
export function conflictOriginal(path: string): { original: string; app: string } | null {
  const ext = extension(path);
  const stem = basename(stripExtension(path));
  for (const { pattern, app } of CONFLICT_COPIES) {
    const match = pattern.exec(stem);
    if (match) return { original: joinPath(dirname(path), `${match[1]}${ext ? `.${ext}` : ''}`), app };
  }
  return null;
}
