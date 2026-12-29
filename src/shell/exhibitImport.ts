// Exhibit import (Raymond 2026-12-21, kimi26): exhibits in every
// mainstream format, whole folders (relative structure kept), several
// folders queued with progress and per-file failures, then organised
// by moving pages between folders (fileops planBatchMove).
//
// Local only: this module reads bytes already on the machine, extracts
// searchable text with the zip reader already in the tree (fflate —
// Office Open XML / ODF are zip+XML), and plans pages + stored
// originals. Nothing is sent anywhere; the shell stores the original
// as an attachment and inserts the page through pages.insert, so the
// existing quarantine (synthetic/classification stamps stripped, L3
// default) and locked-attachment concealment apply unchanged. An
// imported file's own frontmatter is exhibit *text* here, never page
// metadata — a forged `synthetic: true` cannot ride in.
//
// Limits are the existing ones, not relaxed: 100 MB per stored file
// (attachments MAX_FILE_BYTES), 500 MB decompressed total and 20,000
// entries per import batch (core/importer caps, zip bombs included).
//
// Astra R2 charging rules — one shared budget object per job, every
// path charges it in real time, charges survive failure:
// - bytes produced by any unzip (leaf or nested-zip container) are
//   charged once, at production, inside unzipCapped; expand() never
//   re-charges them, and a failed archive keeps what it produced;
// - a plain picked file is charged once when accepted as a leaf
//   (a skipped oversize plain file did no decompression work, so a
//   smaller neighbour may still fit);
// - Office XML extraction decompresses again, so its produced bytes
//   charge the same job budget too (plus the 64 MiB per-file XML
//   sub-cap); its part count stays local to the document;
// - every archive entry counts once toward the entry cap, every
//   plain file once; a picked zip itself counts through its entries.
import { MAX_IMPORT_ENTRIES, MAX_IMPORT_TOTAL_BYTES, mimeType, parseCsv, unzipCapped } from '../core/importer';
import type { UnzipBudget } from '../core/importer';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DocNode, FileMeta, PageId, PageMeta, WorkspaceState } from '../core/model';
import { FOLDER_MARK } from './data';

export const MAX_EXHIBIT_FILE_BYTES = 100 * 1024 * 1024;
/** searchable text kept on the exhibit page; the original is stored whole */
export const MAX_EXHIBIT_TEXT_CHARS = 500_000;
const MAX_XML_BYTES = 64 * 1024 * 1024;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLS = 30;

export type ExhibitKind =
  | 'word' | 'excel' | 'ppt' | 'pdf' | 'image' | 'audio' | 'video'
  | 'archive' | 'text' | 'markdown' | 'csv' | 'html' | 'data' | 'mail' | 'other';
export type ExhibitPreview = 'pdf' | 'image' | 'audio' | 'video' | 'table' | 'text' | 'archive' | 'download';

export interface ExhibitFormatGroup {
  label: string;
  kind: ExhibitKind;
  preview: ExhibitPreview;
  extensions: string[];
  /** how it opens in the app, for the supported-format list */
  handling: string;
}

export const EXHIBIT_FORMAT_GROUPS: ExhibitFormatGroup[] = [
  { label: 'Word', kind: 'word', preview: 'text', extensions: ['doc', 'docx', 'odt', 'rtf', 'pages'], handling: 'Original stored; text extracted and searchable (legacy .doc/.pages best-effort)' },
  { label: 'Excel / spreadsheets', kind: 'excel', preview: 'text', extensions: ['xls', 'xlsx', 'xlsm', 'ods', 'numbers'], handling: 'Original stored; cell text extracted and searchable' },
  { label: 'PowerPoint', kind: 'ppt', preview: 'text', extensions: ['ppt', 'pptx', 'odp', 'key'], handling: 'Original stored; slide text extracted and searchable' },
  { label: 'PDF', kind: 'pdf', preview: 'pdf', extensions: ['pdf'], handling: 'Previewed in page; text extracted and searchable' },
  { label: 'CSV / TSV', kind: 'csv', preview: 'table', extensions: ['csv', 'tsv'], handling: 'Previewed as a table; searchable' },
  { label: 'Images', kind: 'image', preview: 'image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif'], handling: 'Previewed in page' },
  { label: 'Text / Markdown', kind: 'text', preview: 'text', extensions: ['txt', 'md', 'markdown', 'log', 'text'], handling: 'Previewed as text; searchable' },
  { label: 'HTML / data', kind: 'data', preview: 'text', extensions: ['html', 'htm', 'json', 'xml', 'yaml', 'yml', 'ics', 'vcf'], handling: 'Shown as plain text only — never rendered or run' },
  { label: 'Email', kind: 'mail', preview: 'text', extensions: ['eml', 'msg'], handling: 'Original stored; headers/body text searchable (.msg best-effort)' },
  { label: 'Audio', kind: 'audio', preview: 'audio', extensions: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'], handling: 'Plays in page' },
  { label: 'Video', kind: 'video', preview: 'video', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi'], handling: 'Plays in page where the browser supports the codec' },
  { label: 'Archives', kind: 'archive', preview: 'archive', extensions: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar'], handling: '.zip unpacks into a folder (limits + traversal checks); others stored for download' },
];

const EXT_GROUP = new Map<string, ExhibitFormatGroup>();
for (const group of EXHIBIT_FORMAT_GROUPS) for (const ext of group.extensions) EXT_GROUP.set(ext, group);

const MIME_EXTRA: Record<string, string> = {
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation', rtf: 'application/rtf', tsv: 'text/tab-separated-values',
  md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', htm: 'text/html', eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg',
  webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', tar: 'application/x-tar',
  gz: 'application/gzip', tgz: 'application/gzip', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp',
};

export interface ExhibitClass {
  ext: string;
  kind: ExhibitKind;
  preview: ExhibitPreview;
  mime: string;
}

export function classifyExhibit(name: string): ExhibitClass {
  const ext = name.trim().toLowerCase().match(/\.([a-z0-9]{1,10})$/)?.[1] ?? '';
  const group = EXT_GROUP.get(ext);
  const kind: ExhibitKind = ext === 'md' || ext === 'markdown' ? 'markdown' : ext === 'html' || ext === 'htm' ? 'html' : (group?.kind ?? 'other');
  return {
    ext,
    kind,
    preview: group?.preview ?? 'download',
    mime: MIME_EXTRA[ext] ?? mimeType(name),
  };
}

/** accept attribute for the file picker: every listed format plus any
 *  other file (stored as a download-only exhibit, never run) */
export const EXHIBIT_ACCEPT = EXHIBIT_FORMAT_GROUPS.flatMap((g) => g.extensions.map((e) => `.${e}`)).join(',');

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

/**
 * A relative exhibit path safe to turn into folders + a page title, or
 * null. Traversal (`..` anywhere), absolute/drive paths, NUL/control
 * characters and the vault's reserved folders are refused outright —
 * the caller lists the file as failed and imports its neighbours.
 * A folder literally named "attachments" is renamed, because the
 * vault treats attachments/ directories as attachment storage and the
 * exhibit page inside would vanish from the tree.
 */
export function sanitizeExhibitPath(raw: string): string | null {
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (!raw || /[\0-\x1f\x7f]/.test(raw)) return null;
  const path = raw.replace(/\\/g, '/').trim();
  if (path.startsWith('/') || /^[a-z]:/i.test(path)) return null;
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    if (segment === '.morrow' || segment === '.trash') return null;
    // case/dot variants alias the vault attachments dir on
    // case-insensitive filesystems (definite F)
    const bare = segment.replace(/[. ]+$/, '');
    segments.push(bare.toLowerCase() === 'attachments' ? `${bare} (exhibit)` : segment);
  }
  if (segments.length === 0) return null;
  return segments.join('/');
}

const isHiddenPath = (path: string) =>
  path.split('/').some((s) => s.startsWith('.') || s === '__MACOSX' || s === 'Thumbs.db' || s === 'desktop.ini');

const cleanTitle = (name: string) => name.replace(/[/\\:]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 500) || 'Untitled exhibit';

/* ------------------------------------------------------------------ */
/* Text extraction (local, capped, never executes anything)            */
/* ------------------------------------------------------------------ */

const decodeEntities = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16))))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Math.min(0x10ffff, Number(dec))))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function xmlText(xml: string): string {
  return decodeEntities(
    xml
      .replace(/<\/(?:w:p|a:p|text:p|text:h|row|si|tr)>/gi, '\n')
      .replace(/<text:s(?:\s[^>]*)?\/>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** the XML parts of an Office/ODF zip that carry readable text */
function officeXmlParts(ext: string, name: string): boolean {
  const n = name.toLowerCase();
  if (ext === 'docx') return /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/.test(n);
  if (ext === 'xlsx' || ext === 'xlsm') return n === 'xl/sharedstrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n);
  if (ext === 'pptx') return /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(n);
  if (ext === 'odt' || ext === 'ods' || ext === 'odp') return n === 'content.xml';
  return false;
}

function unzipOfficeText(
  ext: string,
  data: Uint8Array,
  job?: { budget: UnzipBudget; maxTotalBytes: number },
): string {
  // streaming actual-byte cap (patrol NO-GO 1): lying headers in a
  // forged .docx cannot expand past the XML budget in memory.
  // Astra R2: produced XML bytes charge the shared job budget in
  // real time (retained on failure), capped by both the per-file
  // 64 MiB XML sub-cap and the job total; part count stays local.
  const budget = job?.budget ?? { total: 0, entries: 0 };
  const cap = Math.min(job?.maxTotalBytes ?? MAX_IMPORT_TOTAL_BYTES, budget.total + MAX_XML_BYTES);
  const parts = unzipCapped(
    data,
    { maxTotalBytes: cap, maxEntryBytes: MAX_XML_BYTES, maxEntries: 2000 },
    budget,
    (name) => officeXmlParts(ext, name),
    { countEntries: false },
  );
  const decoder = new TextDecoder();
  return parts
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((part) => xmlText(decoder.decode(part.data)))
    .filter(Boolean)
    .join('\n\n');
}

/** legacy binary Office (.doc/.xls/.ppt/.msg): printable runs, capped */
function binaryStrings(data: Uint8Array): string {
  const runs: string[] = [];
  let runsLength = 0;
  let current = '';
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed.length >= 4) {
      runs.push(trimmed);
      runsLength += trimmed.length + 1;
    }
    current = '';
  };
  // re-review A: a length counter, not runs.join() per step (quadratic)
  for (let i = 0; i + 1 < data.length && runsLength < MAX_EXHIBIT_TEXT_CHARS; i += 2) {
    const code = data[i]! | (data[i + 1]! << 8);
    if ((code >= 0x20 && code < 0xd800) || code === 0x0a || code === 0x09) current += String.fromCharCode(code);
    else flush();
  }
  flush();
  if (runs.length >= 3) return runs.join('\n');
  // fall back to single-byte runs
  const text = new TextDecoder('latin1').decode(data);
  return (text.match(/[\x20-\x7e]{6,}/g) ?? []).join('\n');
}

export interface ExhibitText {
  text: string;
  truncated: boolean;
  note: string | null;
}

export function extractExhibitText(
  name: string,
  data: Uint8Array,
  pdfText?: string,
  job?: { budget: UnzipBudget; maxTotalBytes: number },
): ExhibitText {
  const { ext, kind } = classifyExhibit(name);
  let text = '';
  let note: string | null = null;
  try {
    if (ext === 'pdf') {
      text = pdfText ?? '';
      if (!text) note = 'PDF stored; no extractable text was found (it still previews in the page).';
    } else if (['docx', 'xlsx', 'xlsm', 'pptx', 'odt', 'ods', 'odp'].includes(ext)) {
      text = unzipOfficeText(ext, data, job);
      if (!text) note = 'Original stored; no readable text could be extracted.';
    } else if (['doc', 'xls', 'ppt', 'msg', 'pages', 'numbers', 'key'].includes(ext)) {
      text = binaryStrings(data);
      note = 'Original stored; text extraction for this legacy format is best-effort.';
    } else if (ext === 'html' || ext === 'htm') {
      const raw = new TextDecoder().decode(data);
      text = decodeEntities(
        raw.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ' '),
      ).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    } else if (ext === 'rtf') {
      text = new TextDecoder('latin1').decode(data)
        .replace(/\\par[d]?\b/g, '\n').replace(/\{\\\*[^}]*\}/g, ' ')
        .replace(/\\'[0-9a-f]{2}/gi, ' ').replace(/\\[a-z]+-?\d* ?/gi, ' ').replace(/[{}]/g, ' ')
        .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    } else if (kind === 'text' || kind === 'markdown' || kind === 'csv' || kind === 'data' || kind === 'mail') {
      text = new TextDecoder().decode(data).replace(/^\uFEFF/, '');
    } else if (kind === 'image') {
      note = 'Image exhibit — previewed in the page.';
    } else if (kind === 'audio' || kind === 'video') {
      note = 'Media exhibit — plays in the page.';
    } else if (kind === 'archive') {
      note = 'Archive stored as-is; download it to open.';
    } else {
      note = 'Original stored; download it to open.';
    }
  } catch {
    text = '';
    note = 'Original stored; its text could not be extracted.';
  }
  const truncated = text.length > MAX_EXHIBIT_TEXT_CHARS;
  return { text: truncated ? text.slice(0, MAX_EXHIBIT_TEXT_CHARS) : text, truncated, note };
}

/* ------------------------------------------------------------------ */
/* Import plan                                                         */
/* ------------------------------------------------------------------ */

/** a file as picked/dropped in the UI, with its relative path */
export interface PickedExhibit {
  file: File;
  path: string;
}

export interface ExhibitEntryInput {
  /** relative path as picked/dropped (folder uploads keep theirs) */
  path: string;
  data: Uint8Array;
  /** PDF text extracted by the caller (pdf.js lives in the app layer) */
  pdfText?: string;
  pdfNote?: string;
}

export interface ExhibitFailure {
  path: string;
  reason: string;
}

export interface ExhibitImportPlan {
  pages: PageMeta[];
  docs: Record<PageId, DocNode>;
  files: Array<{ meta: FileMeta; data: Uint8Array }>;
  failures: ExhibitFailure[];
  notes: string[];
  imported: Array<{ path: string; title: string; kind: ExhibitKind; pageId: PageId }>;
}

export interface ExhibitImportOptions {
  preserveStructure?: boolean;
  limits?: { maxFileBytes?: number; maxTotalBytes?: number; maxEntries?: number };
}

const paragraph = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });

function textBlocks(text: string): DocNode[] {
  const blocks: DocNode[] = [];
  for (const chunk of text.split(/\n{2,}/)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    for (let i = 0; i < trimmed.length; i += 4000) blocks.push(paragraph(trimmed.slice(i, i + 4000)));
    if (blocks.length > 2000) break;
  }
  return blocks;
}

function tableBlock(rows: string[][]): DocNode {
  const kept = rows.slice(0, MAX_TABLE_ROWS).map((row) => row.slice(0, MAX_TABLE_COLS));
  const width = Math.max(1, ...kept.map((r) => r.length));
  return {
    type: 'table',
    content: kept.map((row, i) => ({
      type: 'tableRow',
      content: Array.from({ length: width }, (_, c) => ({
        type: i === 0 ? 'tableHeader' : 'tableCell',
        content: [paragraph((row[c] ?? '').slice(0, 2000))],
      })),
    })),
  };
}

export function planExhibitImport(
  state: WorkspaceState,
  entries: ExhibitEntryInput[],
  parentId: PageId | null,
  newId: () => string,
  now: number,
  options: ExhibitImportOptions = {},
): ExhibitImportPlan {
  const preserve = options.preserveStructure !== false;
  const maxFile = options.limits?.maxFileBytes ?? MAX_EXHIBIT_FILE_BYTES;
  const maxTotal = options.limits?.maxTotalBytes ?? MAX_IMPORT_TOTAL_BYTES;
  const maxEntries = options.limits?.maxEntries ?? MAX_IMPORT_ENTRIES;
  const failures: ExhibitFailure[] = [];
  const notes: string[] = [];
  const budget = { total: 0, entries: 0 };
  // re-review C: never import under an encrypted/trashed parent —
  // plaintext exhibits there escape locked-attachment concealment
  if (parentId !== null) {
    const parent = state.pages[parentId];
    if (!parent || parent.encrypted || parent.trashedAt !== null) {
      return {
        pages: [], docs: {}, files: [], imported: [], notes,
        failures: entries.map((entry) => ({
          path: entry.path,
          reason: 'target folder is encrypted, in the trash or gone — nothing imported there',
        })),
      };
    }
  }

  // expand zips (nested to depth 2, one shared budget) into flat
  // relative entries; a bad entry fails alone, a bomb fails its zip.
  // `charged` = these bytes were already charged to the budget at
  // production inside unzipCapped; never charge them again.
  const flat: ExhibitEntryInput[] = [];
  const expand = (entry: ExhibitEntryInput, depth: number, charged: boolean): void => {
    const safe = sanitizeExhibitPath(entry.path);
    if (!safe) {
      failures.push({ path: entry.path, reason: 'unsafe path (traversal or reserved folder) — skipped' });
      return;
    }
    if (isHiddenPath(safe)) {
      failures.push({ path: entry.path, reason: 'hidden/system file — skipped' });
      return;
    }
    if (entry.data.byteLength > maxFile) {
      failures.push({ path: entry.path, reason: `larger than the ${Math.round(maxFile / 1024 / 1024)} MB per-file limit — skipped` });
      return;
    }
    if (/\.zip$/i.test(safe) && depth < 2) {
      const stem = safe.replace(/\.zip$/i, '');
      let inner: Array<{ path: string; data: Uint8Array }>;
      try {
        // Astra R2: the shared budget object itself goes in with the
        // absolute job caps — produced bytes charge it in real time
        // and stay charged if this archive then fails, instead of a
        // fresh remaining-allowance budget reconciled after success
        inner = unzipCapped(
          entry.data,
          { maxTotalBytes: maxTotal, maxEntryBytes: maxFile, maxEntries },
          budget,
        );
      } catch (error) {
        failures.push({ path: entry.path, reason: `archive not imported (${error instanceof Error ? error.message : 'unreadable zip'})` });
        return;
      }
      if (inner.length === 0) {
        failures.push({ path: entry.path, reason: 'archive is empty — nothing imported' });
        return;
      }
      for (const { path: name, data: bytes } of inner) {
        // the entry name must be safe on its own — prefixing the zip
        // stem must not launder an absolute or traversing entry
        if (!sanitizeExhibitPath(name)) {
          // already charged at production; skipping does not refund
          failures.push({ path: `${entry.path} → ${name}`, reason: 'unsafe path inside archive (traversal) — skipped' });
          continue;
        }
        if (bytes.byteLength > maxFile) {
          failures.push({ path: `${stem}/${name}`, reason: 'entry larger than the per-file limit — skipped' });
          continue;
        }
        expand({ path: preserve ? `${stem}/${name}` : name.split('/').pop()!, data: bytes }, depth + 1, true);
      }
      return;
    }
    if (!charged) {
      // plain picked file: count it, and charge its bytes once on
      // acceptance. An over-total plain file did no decompression
      // work, so it is not charged and a smaller neighbour may fit.
      budget.entries += 1;
      if (budget.entries > maxEntries) {
        failures.push({ path: entry.path, reason: 'import entry limit reached — skipped' });
        return;
      }
      if (budget.total + entry.data.byteLength > maxTotal) {
        failures.push({ path: entry.path, reason: 'import total size limit reached — skipped' });
        return;
      }
      budget.total += entry.data.byteLength;
    }
    flat.push({ ...entry, path: preserve ? safe : safe.split('/').pop()! });
  };
  for (const entry of entries) expand(entry, 0, false);

  // folders: reuse an existing folder page of the same name under the
  // same parent (re-import / second folder merges), else create marked
  const pages: PageMeta[] = [];
  const docs: Record<PageId, DocNode> = {};
  const files: ExhibitImportPlan['files'] = [];
  const imported: ExhibitImportPlan['imported'] = [];
  const existing = Object.values(state.pages).filter((p) => p.kind === 'page' && p.trashedAt === null && !p.encrypted);
  const siblingTitles = new Map<string, Set<string>>();
  const titlesUnder = (parent: PageId | null): Set<string> => {
    const key = parent ?? '';
    let set = siblingTitles.get(key);
    if (!set) {
      set = new Set(existing.filter((p) => (p.parentId ?? null) === parent).map((p) => p.title.normalize('NFC').toLowerCase()));
      siblingTitles.set(key, set);
    }
    return set;
  };
  const folderCache = new Map<string, PageId>();
  const ensureFolder = (segments: string[]): PageId | null => {
    let parent = parentId;
    let key = parent ?? '';
    for (const segment of segments) {
      key = `${key}/${segment.normalize('NFC').toLowerCase()}`;
      const cached = folderCache.get(key);
      if (cached) {
        parent = cached;
        continue;
      }
      const title = cleanTitle(segment);
      const reuse = existing.find(
        // definite G: only a marked folder is reused — a content page
        // that happens to have children is not an import folder
        (p) => (p.parentId ?? null) === parent && p.title.normalize('NFC').toLowerCase() === title.normalize('NFC').toLowerCase()
          && p.extra?.[FOLDER_MARK] === true,
      );
      if (reuse) {
        folderCache.set(key, reuse.id);
        parent = reuse.id;
        continue;
      }
      let folderTitle = title;
      const taken = titlesUnder(parent);
      for (let n = 2; taken.has(folderTitle.normalize('NFC').toLowerCase()); n++) folderTitle = `${title} (${n})`;
      taken.add(folderTitle.normalize('NFC').toLowerCase());
      const id = newId();
      pages.push(newPageMeta({
        id, parentId: parent, title: folderTitle, createdAt: now, order: pages.length,
        extra: { [FOLDER_MARK]: true },
      }));
      docs[id] = emptyDoc();
      folderCache.set(key, id);
      parent = id;
    }
    return parent;
  };

  for (const entry of flat) {
    const segments = entry.path.split('/');
    const filename = segments.pop()!;
    const parent = preserve && segments.length ? ensureFolder(segments) : parentId;
    const cls = classifyExhibit(filename);
    let title = cleanTitle(filename);
    const taken = titlesUnder(parent);
    if (taken.has(title.normalize('NFC').toLowerCase())) {
      const dot = title.lastIndexOf('.');
      const stem = dot > 0 ? title.slice(0, dot) : title;
      const ext = dot > 0 ? title.slice(dot) : '';
      let n = 2;
      while (taken.has(`${stem} (${n})${ext}`.normalize('NFC').toLowerCase())) n++;
      const renamed = `${stem} (${n})${ext}`;
      notes.push(`${entry.path} imported as “${renamed}” (name already used here).`);
      title = renamed;
    }
    taken.add(title.normalize('NFC').toLowerCase());

    const fileMeta: FileMeta = {
      id: newId(), name: filename, type: cls.mime, size: entry.data.byteLength, createdAt: now,
    };
    files.push({ meta: fileMeta, data: entry.data });

    const extracted = extractExhibitText(filename, entry.data, entry.pdfText, {
      budget,
      maxTotalBytes: maxTotal,
    });
    const content: DocNode[] = [
      cls.preview === 'image'
        ? { type: 'image', attrs: { fileId: fileMeta.id, alt: filename.replace(/\.[^.]+$/, '') } }
        : { type: 'fileAttachment', attrs: { fileId: fileMeta.id, name: filename, size: entry.data.byteLength } },
    ];
    if (cls.kind === 'csv' && extracted.text) {
      const rows = cls.ext === 'tsv'
        ? extracted.text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split('\t'))
        : parseCsv(extracted.text);
      if (rows.length) content.push(tableBlock(rows));
      if (rows.length > MAX_TABLE_ROWS) content.push(paragraph(`Table preview shows the first ${MAX_TABLE_ROWS} of ${rows.length} rows; the original file above is complete.`));
      // searchable text beyond the preview rows
      content.push(...textBlocks(extracted.text.split('\n').slice(MAX_TABLE_ROWS).join('\n')));
    } else if (extracted.text) {
      content.push(...textBlocks(extracted.text));
    }
    const note = entry.pdfNote ?? extracted.note;
    if (note) content.push(paragraph(note));
    if (extracted.truncated) content.push(paragraph('Searchable text was truncated; the original file above is complete.'));

    const pageId = newId();
    pages.push(newPageMeta({
      id: pageId, parentId: parent, title, createdAt: now, order: pages.length,
      // source-file drives the file-centre artwork; no classification
      // or synthetic stamp is ever copied from the imported file
      extra: {
        'source-file': filename,
        exhibit: true,
        'exhibit-kind': cls.kind,
        'exhibit-size': entry.data.byteLength,
      },
    }));
    docs[pageId] = { type: 'doc', content };
    imported.push({ path: entry.path, title, kind: cls.kind, pageId });
  }

  return { pages, docs, files, failures, notes, imported };
}

/* ------------------------------------------------------------------ */
/* Queue: several folders/files batches, progress, failures listed     */
/* ------------------------------------------------------------------ */

export interface ImportJob {
  label: string;
  /** picked bytes, for the cross-job aggregate cap */
  bytes?: number;
  run: () => Promise<{ imported: number; failures: ExhibitFailure[] }>;
}

/** cross-job aggregate cap for one queued batch (re-review 2b) */
export const MAX_QUEUE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

export async function runImportQueue(
  jobs: ImportJob[],
  onProgress?: (done: number, total: number, label: string) => void,
  maxTotalBytes: number = MAX_QUEUE_TOTAL_BYTES,
): Promise<{ imported: number; failures: ExhibitFailure[] }> {
  let imported = 0;
  let queuedBytes = 0;
  const failures: ExhibitFailure[] = [];
  for (const [index, job] of jobs.entries()) {
    queuedBytes += job.bytes ?? 0;
    if (queuedBytes > maxTotalBytes) {
      failures.push({
        path: job.label,
        reason: 'queued import total size limit reached — skipped (import it in a separate batch)',
      });
      onProgress?.(index + 1, jobs.length, job.label);
      continue;
    }
    try {
      const result = await job.run();
      imported += result.imported;
      failures.push(...result.failures);
    } catch (error) {
      failures.push({ path: job.label, reason: error instanceof Error ? error.message : String(error) });
    }
    onProgress?.(index + 1, jobs.length, job.label);
  }
  return { imported, failures };
}
