import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { canvasDoc, readCanvas } from './canvas';
import { databaseFromTable, mapPropertyFileIds, parseCellValue } from './database';
import { inlineText } from './doc';
import { markdownToDoc, MAX_MARKDOWN_INPUT } from './markdown/parse';
import type { ParseOptions } from './markdown/parse';
import { emptyDoc, isGradientCover, newPageMeta } from './model';
import { readPageText, takeProperties } from './vault/pageFile';
import type { DocNode, FileMeta, PageId, PageMeta, PropValue, WorkspaceState } from './model';
import { pageIdByTitle } from './search';
import { childrenOf } from './tree';

export interface ArchiveEntry {
  path: string;
  data: Uint8Array;
}

export interface ImportLimits {
  maxTotalBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
}

// wave7 + patrol 2026-12-21 NO-GO 1: decompressed-size budget for
// archive import. The picked file is capped compressed (500 MB in
// operations), but a zip bomb expands far past that. Header sizes
// (originalSize) are attacker-controlled: a lying central directory
// used to pass the filter and unzipSync expanded everything into
// memory before any actual-byte check. Extraction is now streaming:
// compressed input is fed in small slices and every *actual* output
// chunk is charged against the shared budget as it is produced, so
// expansion aborts at the cap instead of after it. Nested zips share
// one budget (container bytes count too — conservative).
//
// Astra R1 wording: what is controlled is the *actual decompressed
// byte budget* — every produced byte is charged as it appears and
// the charge survives failure. That is NOT a strict bound on
// transient memory: the inflater keeps its own buffers and copies,
// output chunks are retained until the entry completes, the final
// concatenation allocates the whole entry again, and the compressed
// original plus already-expanded siblings may be resident at the
// same time. Peak extra memory is a small multiple of the largest
// entry/budget in flight, not ≤4 MB.
export const MAX_IMPORT_TOTAL_BYTES = 500 * 1024 * 1024;
export const MAX_IMPORT_ENTRIES = 20_000;

export interface UnzipBudget {
  total: number;
  entries: number;
}

/**
 * Streaming unzip with an actual-byte budget. `include` filters which
 * entries are extracted at all (excluded entries are never inflated);
 * included entries count toward entries/total by bytes actually
 * produced, whatever their headers claim.
 */
export function unzipCapped(
  data: Uint8Array,
  limits: ImportLimits = {},
  budget: UnzipBudget = { total: 0, entries: 0 },
  include: (name: string) => boolean = () => true,
  // Astra R2: byte charges always land in the shared budget in real
  // time (and survive failure). Entry counting can stay local to
  // this archive (Office XML parts) while bytes still draw on the
  // one job budget.
  options: { countEntries?: boolean } = {},
): ArchiveEntry[] {
  const maxTotal = limits.maxTotalBytes ?? MAX_IMPORT_TOTAL_BYTES;
  const maxEntry = limits.maxEntryBytes ?? MAX_IMPORT_TOTAL_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_IMPORT_ENTRIES;
  const countEntries = options.countEntries !== false;
  const tooLarge = () => new Error('Archive is too large to import (decompressed size limit).');
  const entries: ArchiveEntry[] = [];
  let failure: Error | null = null;
  let localEntries = 0;
  const unzip = new Unzip((file) => {
    if (failure) return;
    // re-review D: every entry counts — directories and include-excluded
    // entries cost parse time too, so they cannot bypass the cap
    localEntries += 1;
    if (countEntries) budget.entries += 1;
    if ((countEntries ? budget.entries : localEntries) > maxEntries) {
      failure = new Error('Archive has too many entries to import (limit).');
      return;
    }
    if (file.name.endsWith('/') || !include(file.name)) return;
    // honest headers are refused before inflating a byte; lying-low
    // headers are caught by the actual-byte charge in ondata below
    if (
      typeof file.originalSize === 'number' &&
      (file.originalSize > maxEntry || budget.total + file.originalSize > maxTotal)
    ) {
      failure = tooLarge();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      // charge produced bytes before honouring an error: a lying
      // header surfaces as a size-mismatch error in the same call
      // that delivers the over-budget chunk, and the budget verdict
      // is the one that must win
      if (chunk?.length) {
        size += chunk.length;
        budget.total += chunk.length;
        if (size > maxEntry || budget.total > maxTotal) {
          failure = tooLarge();
          chunks.length = 0;
          file.terminate();
          return;
        }
        chunks.push(chunk);
      }
      if (error) {
        failure = error instanceof Error ? error : new Error(String(error));
        return;
      }
      if (final) {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) {
          bytes.set(part, offset);
          offset += part.length;
        }
        entries.push({ path: file.name, data: bytes });
      }
    };
    try {
      file.start();
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  // small compressed slices bound the input fed per step; by the
  // deflate expansion ratio (~1032:1) one step's *new* output is
  // ~4 MiB, but that is not a peak-memory bound — see the R1 note
  // above (inflater buffers/copies, retained chunks, final concat,
  // original + siblings resident)
  const SLICE = 4 * 1024;
  for (let offset = 0; offset < data.length && !failure; offset += SLICE) {
    const end = Math.min(data.length, offset + SLICE);
    unzip.push(data.subarray(offset, end), end === data.length);
  }
  if (data.length === 0) unzip.push(data, true);
  if (failure) throw failure;
  return entries;
}

export function unzipAll(
  data: Uint8Array,
  limits: ImportLimits = {},
  depth = 0,
  budget: UnzipBudget = { total: 0, entries: 0 },
): ArchiveEntry[] {
  const raw = unzipCapped(data, limits, budget);
  const entries: ArchiveEntry[] = [];
  for (const entry of raw) {
    if (/\.zip$/i.test(entry.path) && depth < 2) entries.push(...unzipAll(entry.data, limits, depth + 1, budget));
    else entries.push(entry);
  }
  return entries;
}

/**
 * Aggregate budget for a multi-file pick (patrol NO-GO 2): keep files
 * in pick order while their sizes fit the cap, list the rest — the
 * caller checks this *before* reading any file into memory.
 */
export function takeWithinBudget<T>(
  items: T[],
  sizeOf: (item: T) => number,
  maxTotalBytes: number,
): { kept: T[]; skipped: T[] } {
  const kept: T[] = [];
  const skipped: T[] = [];
  let total = 0;
  for (const item of items) {
    const size = sizeOf(item);
    if (total + size > maxTotalBytes) skipped.push(item);
    else {
      total += size;
      kept.push(item);
    }
  }
  return { kept, skipped };
}

/**
 * Astra R2 residency bound: split a batch into chunks that are read
 * and written one at a time, so in-flight bytes stay ≤ maxChunkBytes
 * (a single item larger than that travels alone, bounded by the
 * per-file cap) and each chunk holds ≤ maxChunkCount items. Order
 * is preserved; nothing is dropped — aggregate caps are the
 * caller's separate check.
 */
export function chunkWithinBudget<T extends { size: number }>(
  items: T[],
  maxChunkBytes: number,
  maxChunkCount: number,
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    if (
      current.length > 0 &&
      (bytes + item.size > maxChunkBytes || current.length >= maxChunkCount)
    ) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += item.size;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export interface ArchivePlan {
  pages: PageMeta[];
  docs: Record<PageId, DocNode>;
  files: Array<{ meta: FileMeta; data: Uint8Array }>;
  problems: string[];
}

const MAX_TABLE_ROWS = 1000;
// notion appends a 32 character hex id to every exported name
const NOTION_ID = /\s+[0-9a-f]{32}$/i;
const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export interface ImportedFile {
  title: string;
  doc: DocNode;
  fields: Partial<PageMeta>;
}

// notion's markdown keeps its own blocks as tags, <details>, <callout>, <columns>, <table_of_contents/> and
// <empty-block/>, with what is inside them indented by a tab, and block colours as {color="…"} after a line.
// they become the markdown morrow reads: the tabs come off, callouts become asides with their emoji, a
// heading marked {toggle="true"} becomes a toggle heading over the lines indented under it
const NOTION_MARKS = /<(details|callout|columns|table_of_contents|empty-block)\b|\{(color|toggle)="/;
const ATTRIBUTES = /\s*\{(?:\s*[a-z-]+="[^"]*")+\s*\}\s*$/i;

export function fromNotionMarkdown(text: string): string {
  if (!NOTION_MARKS.test(text)) return text;
  const out: string[] = [];
  // open containers: tags whose insides are indented one more tab, and toggle headings, which close
  // when a line is no deeper than the heading was
  const open: Array<{ kind: 'tag' } | { kind: 'heading'; tabs: number }> = [];
  let icon: string | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const tabs = /^\t*/.exec(raw)![0].length;
    // a toggle heading ends at the first line that is not indented under it
    while (raw.trim()) {
      const last = open[open.length - 1];
      if (last?.kind !== 'heading' || tabs > last.tabs) break;
      open.pop();
      out.push('', '</details>', '');
    }
    let line = raw;
    for (let i = 0; i < open.length && line.startsWith('\t'); i++) line = line.slice(1);
    const body = line.trim();
    const heading = /^(#{1,6})\s+(.*?)\s*\{[^}]*toggle="true"[^}]*\}\s*$/.exec(body);
    if (heading) {
      const level = Math.min(6, heading[1]!.length);
      out.push('', '<details>', `<summary><h${level}>${heading[2]}</h${level}></summary>`, '');
      open.push({ kind: 'heading', tabs });
      continue;
    }
    const tag = /^<(\/?)(details|callout|columns|column)\b([^>]*)>/i.exec(body);
    if (tag && !new RegExp(`</${tag[2]}>\\s*$`, 'i').test(body.slice(tag[0].length))) {
      const closing = tag[1] === '/';
      const name = tag[2]!.toLowerCase();
      if (closing) open.pop();
      else open.push({ kind: 'tag' });
      if (name === 'details') out.push('', closing ? '</details>' : '<details>');
      else if (name === 'callout') {
        if (closing) out.push('', '</aside>', '');
        else {
          out.push('', '<aside>');
          // the emoji goes in front of the first line, where the aside reads it from
          const emoji = /icon="([^"]+)"/.exec(tag[3] ?? '')?.[1] ?? null;
          icon = emoji && /\p{Extended_Pictographic}/u.test(emoji) ? emoji : null;
        }
      } else
        out.push(
          '',
          closing ? '</div>' : name === 'columns' ? '<div data-columns>' : '<div data-column>',
          '',
        );
      // a summary written on the same line as its tag
      const after = body.slice(tag[0].length).trim();
      if (after) out.push(after);
      continue;
    }
    if (/^<table_of_contents\b[^>]*\/?>(<\/table_of_contents>)?$/i.test(body)) {
      out.push('', '<!-- toc -->', '');
      continue;
    }
    if (/^<empty-block\s*\/?>$/i.test(body)) {
      out.push('', '<br>', '');
      continue;
    }
    line = line.replace(ATTRIBUTES, '').replace(/<\/?span\b[^>]*>/gi, '');
    if (icon && line.trim()) {
      line = `${icon} ${line.trimStart()}`;
      icon = null;
    }
    out.push(line);
  }
  for (const left of open.reverse()) if (left.kind === 'heading') out.push('', '</details>');
  return out.join('\n');
}

// an imported note's frontmatter becomes its title, icon, tags and properties rather than text on the page
export function readImportedFile(text: string, fallbackTitle: string, options: ParseOptions): ImportedFile {
  const read = readPageText(text);
  // frontmatter that is not valid yaml stays on the page as text, so nothing is lost
  const doc = markdownToDoc(fromNotionMarkdown(read.error ? text : read.body), options);
  const first = doc.content?.[0];
  const heading =
    first?.type === 'heading' && first.attrs?.level === 1 ? inlineText(first).trim() || null : null;
  const title = (read.error ? null : read.title) ?? heading ?? fallbackTitle;
  // the first heading is the title when it says the same, otherwise it stays in the text
  if (heading !== null && heading === title)
    doc.content = doc.content!.length > 1 ? doc.content!.slice(1) : emptyDoc().content!;
  const blocks = doc.content!;
  doc.content = blocks.map((node, index) =>
    isContentsList(node) || listsHeadingsBelow(node, blocks.slice(index + 1))
      ? { type: 'tableOfContents' }
      : node,
  );
  if (read.error) return { title, doc, fields: {} };
  const fields: Partial<PageMeta> = { tags: read.tags, extra: read.extra };
  if (read.icon) fields.icon = read.icon;
  // wave16: the cover was read from frontmatter and then thrown away;
  // callers resolve a path cover against the files they actually import
  if (read.cover) fields.cover = read.cover;
  if (read.kind === 'database' && read.database)
    Object.assign(fields, { kind: 'database', database: read.database });
  return { title, doc, fields };
}

// notion writes its table of contents as a list of links to the page's own headings, it becomes one again
function isContentsList(node: DocNode): boolean {
  if (node.type !== 'bulletList' || !node.content?.length) return false;
  return node.content.every((item) => {
    const [first, ...rest] = item.content ?? [];
    const parts = first?.type === 'paragraph' ? (first.content ?? []) : [];
    const href =
      parts.length === 1 ? parts[0]!.marks?.find((mark) => mark.type === 'link')?.attrs?.href : null;
    return (
      typeof href === 'string' &&
      /^((about:blank)?#.|https?:\/\/(www\.)?notion\.so\/[^#]*#.)/.test(href) &&
      rest.every((child) => isContentsList(child))
    );
  });
}

// notion can also write its table of contents as plain bullets, each one the text of a heading further down
function listsHeadingsBelow(node: DocNode, below: DocNode[]): boolean {
  if (node.type !== 'bulletList') return false;
  const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  const headings = new Set(
    below.filter((block) => block.type === 'heading').map((block) => fold(inlineText(block))),
  );
  if (headings.size < 2) return false;
  let count = 0;
  const matches = (list: DocNode): boolean =>
    (list.content ?? []).every((item) => {
      const [first, ...rest] = item.content ?? [];
      if (first?.type !== 'paragraph' || !headings.has(fold(inlineText(first)))) return false;
      count++;
      return rest.every((child) => child.type === 'bulletList' && matches(child));
    });
  return matches(node) && count >= 2;
}

// rows of an imported database take their values out of their frontmatter, once every page is known
export function claimRowValues(pages: PageMeta[], newId: () => string): void {
  const byId = new Map(pages.map((page) => [page.id, page]));
  for (const page of pages) {
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    if (parent?.kind === 'database' && parent.database)
      takeProperties(parent.database, page.extra, page.properties, newId);
  }
}

export function mimeType(name: string): string {
  return MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

// turns a notion export or any folder of markdown files into pages, keeping the folder tree
export function planArchiveImport(
  state: WorkspaceState,
  entries: ArchiveEntry[],
  parentId: PageId | null,
  newId: () => string,
  now: number,
): ArchivePlan {
  const decoder = new TextDecoder();
  const strictDecoder = new TextDecoder('utf-8', { fatal: true });
  const problems: string[] = [];
  // patrol definite 13: invalid UTF-8 is declared, not silently
  // replaced with U+FFFD in evidence text
  const decodeText = (entry: ArchiveEntry): string => {
    try {
      return strictDecoder.decode(entry.data);
    } catch {
      problems.push(`${entry.path} is not valid UTF-8; invalid bytes were replaced on import.`);
      return decoder.decode(entry.data);
    }
  };
  const usable = entries
    .map((entry) => ({ ...entry, path: normalizePath(entry.path) }))
    .filter(
      (entry) =>
        entry.path && !entry.path.split('/').some((part) => part.startsWith('.') || part === '__MACOSX'),
    );
  const root = commonWrapper(usable.map((entry) => entry.path));
  const deduped: ArchiveEntry[] = [];
  {
    // patrol definite 6: exact duplicate paths used to overwrite
    // each other silently in the asset map; later copies are renamed
    // and declared, both import
    const seen = new Set<string>();
    for (const entry of usable) {
      let path = entry.path.slice(root.length);
      if (!path) continue;
      if (seen.has(path.toLowerCase())) {
        const dot = path.lastIndexOf('.');
        const stem = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path;
        const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : '';
        let n = 2;
        while (seen.has(`${stem} (${n})${ext}`.toLowerCase())) n++;
        const renamed = `${stem} (${n})${ext}`;
        problems.push(`${path} appears more than once in the archive; a copy was imported as ${renamed}.`);
        path = renamed;
      }
      seen.add(path.toLowerCase());
      deduped.push({ ...entry, path });
    }
  }
  const files = deduped;

  const markdown = files.filter((entry) => /\.(md|markdown)$/i.test(entry.path));
  // wave16: .canvas files used to fall into assets and vanish unless a
  // note happened to link them; they import as canvas pages
  const canvases = files.filter((entry) => /\.canvas$/i.test(entry.path));
  const tables = pickTables(files.filter((entry) => /\.csv$/i.test(entry.path)));
  const assets = new Map(
    files.filter((entry) => !/\.(md|markdown|csv|canvas)$/i.test(entry.path)).map((e) => [e.path, e]),
  );

  // every page is keyed by its path without the extension, which is also the folder holding its subpages
  const keys = new Map<string, { id: PageId; title: string }>();
  // wave14: A.md and A.markdown share a stem — keying both by it let
  // the second silently overwrite the first, one page imported and
  // the other lost with no problem reported. Later same-stem files
  // get their own key (and a problem note), so both import.
  const entryKeys = new Map<(typeof markdown)[number], string>();
  for (const entry of [...markdown, ...canvases]) {
    const stem = stripExtension(entry.path);
    let key = stem;
    if (keys.has(key)) {
      for (let n = 2; keys.has(key); n++) key = `${stem} (${n})`;
      problems.push(
        `${entry.path} has the same name as another imported file; it was imported as a separate page.`,
      );
    }
    entryKeys.set(entry, key);
    keys.set(key, { id: newId(), title: cleanName(entry.path) });
  }
  for (const entry of tables) {
    const key = stripExtension(entry.path).replace(/_all$/, '');
    if (!keys.has(key)) keys.set(key, { id: newId(), title: cleanName(key) });
  }
  const folders = new Map<string, { id: PageId; title: string }>();
  for (const key of [...keys.keys()]) {
    for (let dir = dirname(key); dir; dir = dirname(dir)) {
      if (keys.has(dir) || folders.has(dir)) continue;
      folders.set(dir, { id: newId(), title: cleanName(dir) });
    }
  }
  const pageAt = (key: string) => keys.get(key) ?? folders.get(key);

  const referenced = new Map<string, FileMeta>();
  const extras = new Map<PageId, Partial<PageMeta>>();
  const merge = (id: PageId, fields: Partial<PageMeta>) => extras.set(id, { ...extras.get(id), ...fields });
  const docs: Record<PageId, DocNode> = {};
  const titles = new Map<PageId, string>();

  const referAsset = (asset: ArchiveEntry): FileMeta => {
    let meta = referenced.get(asset.path);
    if (!meta) {
      const name = asset.path.split('/').pop()!;
      meta = { id: newId(), name, type: mimeType(name), size: asset.data.byteLength, createdAt: now };
      referenced.set(asset.path, meta);
    }
    return meta;
  };

  for (const entry of markdown) {
    const key = entryKeys.get(entry)!;
    const page = keys.get(key)!;
    const base = dirname(entry.path);
    const text = decodeText(entry);
    if (text.length > MAX_MARKDOWN_INPUT)
      problems.push(
        `Only the first ${MAX_MARKDOWN_INPUT} characters of ${entry.path} were imported; the rest was truncated.`,
      );
    const parsed = readImportedFile(text, page.title, {
      resolvePage: (title) => findByTitle(keys, title) ?? pageIdByTitle(state, title),
      // a link to another page of the export, notion's html export links its pages as .html files
      resolveLink: (href) => {
        const target = resolveHref(base, href);
        return target ? (keys.get(stripExtension(target.replace(/\.html?$/i, '.md')))?.id ?? null) : null;
      },
      resolveFile: (href) => {
        const target = resolveHref(base, href);
        const asset = target ? assets.get(target) : undefined;
        if (!asset) return null;
        const meta = referAsset(asset);
        return { fileId: meta.id, name: meta.name, image: meta.type.startsWith('image/') };
      },
    });
    docs[page.id] = parsed.doc;
    titles.set(page.id, parsed.title.replace(NOTION_ID, '') || page.title);
    // a path cover imports its image with the page; a cover pointing
    // outside the archive is dropped and said, never left dangling
    // at whatever file might later hold that path (wave16)
    const cover = parsed.fields.cover;
    if (cover && !isGradientCover(cover)) {
      const target = resolveHref(base, cover);
      const asset = (target ? assets.get(target) : undefined) ?? assets.get(cover);
      if (asset) parsed.fields.cover = referAsset(asset).id;
      else {
        delete parsed.fields.cover;
        problems.push(
          `The cover of ${entry.path} (${cover}) was not in the archive, so the page was imported without a cover.`,
        );
      }
    }
    extras.set(page.id, parsed.fields);
  }

  for (const entry of canvases) {
    const key = entryKeys.get(entry)!;
    const page = keys.get(key)!;
    const base = dirname(entry.path);
    let data: ReturnType<typeof readCanvas> = null;
    try {
      data = readCanvas(JSON.parse(decodeText(entry)), (target) => {
        const resolved = resolveHref(base, target) ?? target;
        return keys.get(stripExtension(resolved))?.id ?? null;
      });
    } catch {
      // reported below as an unreadable canvas
    }
    if (!data) {
      problems.push(`${entry.path} could not be read as a canvas; it was imported as an empty canvas.`);
      docs[page.id] = canvasDoc({ nodes: [], edges: [] });
    } else {
      // file cards naming archived files import those files; cards
      // naming anything else keep their path and are counted aloud
      let missing = 0;
      const fixFile = (file: string): string => {
        const target = resolveHref(base, file);
        const asset = (target ? assets.get(target) : undefined) ?? assets.get(file);
        if (asset) return referAsset(asset).id;
        missing++;
        return file;
      };
      const nodes = data.nodes.map((node) =>
        node.type === 'file' ? { ...node, file: fixFile(node.file) } : node,
      );
      const keptNodes = data.keptNodes?.map((item) =>
        item !== null &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'file' &&
        typeof (item as { file?: unknown }).file === 'string'
          ? { ...(item as Record<string, unknown>), file: fixFile((item as { file: string }).file) }
          : item,
      );
      if (missing > 0)
        problems.push(
          `${missing} file card(s) on ${entry.path} name files that were not in the archive; the cards were kept as they were.`,
        );
      const kept = (data.keptNodes?.length ?? 0) + (data.keptEdges?.length ?? 0);
      if (kept > 0)
        problems.push(
          `${entry.path} has ${kept} cards or links past the load limit or not understood; they were kept untouched but are not shown.`,
        );
      docs[page.id] = canvasDoc({ ...data, nodes, ...(keptNodes ? { keptNodes } : {}) });
    }
    // S9: a stamped canvas imports stamped; the import quarantine
    // strips the claim like any imported synthetic flag
    extras.set(page.id, { kind: 'canvas', ...(data?.synthetic ? { synthetic: true } : {}) });
  }

  // notion databases arrive as a csv of rows plus a folder with a page per row, they become real databases
  const newRows: PageMeta[] = [];
  for (const entry of tables) {
    const key = stripExtension(entry.path).replace(/_all$/, '');
    const page = keys.get(key)!;
    const rows = parseCsv(decodeText(entry));
    if (rows.length === 0) continue;
    if (rows.length > MAX_TABLE_ROWS + 1)
      problems.push(`Only the first ${MAX_TABLE_ROWS} rows of ${page.title} were imported.`);
    const [header, ...body] = rows.slice(0, MAX_TABLE_ROWS + 1);
    const database = databaseFromTable(header!, body, newId);
    merge(page.id, { kind: 'database', database });
    docs[page.id] ??= emptyDoc();
    const rowPages = [...keys.entries()].filter(([rowKey]) => dirname(rowKey) === key);
    const claimed = new Set<PageId>();
    body.forEach((cells, index) => {
      const title = (cells[0] ?? '').trim() || 'Untitled';
      const values: Record<string, PropValue> = {};
      database.properties.forEach((prop, column) => {
        const value = parseCellValue(prop, cells[column + 1] ?? '');
        if (value !== null) values[prop.id] = value;
      });
      const match = rowPages.find(
        ([, row]) => !claimed.has(row.id) && (titles.get(row.id) ?? row.title).trim() === title,
      );
      if (match) {
        claimed.add(match[1].id);
        merge(match[1].id, { properties: values });
        const doc = docs[match[1].id];
        if (doc) docs[match[1].id] = withoutPropertyLines(doc, header!.slice(1));
      } else {
        const id = newId();
        newRows.push(
          newPageMeta({ id, parentId: page.id, title, order: index, createdAt: now, properties: values }),
        );
        docs[id] = emptyDoc();
      }
    });
  }
  for (const folder of folders.values()) docs[folder.id] = emptyDoc();

  const all = [...keys.entries(), ...folders.entries()].sort(([a], [b]) => a.localeCompare(b));
  const counters = new Map<PageId | null, number>();
  const base = childrenOf(state.pages, parentId).length;
  const pages: PageMeta[] = all.map(([key, page]) => {
    const parent = pageAt(dirname(key))?.id ?? parentId;
    const order = counters.get(parent) ?? (parent === parentId ? base : 0);
    counters.set(parent, order + 1);
    return newPageMeta({
      id: page.id,
      parentId: parent,
      title: titles.get(page.id) ?? page.title,
      order,
      createdAt: now,
      ...extras.get(page.id),
    });
  });
  for (const row of newRows) row.order += counters.get(row.parentId) ?? 0;
  claimRowValues(pages, newId);

  // wave29: a row's files values name archive assets the way its
  // cover does — claimRowValues runs after assets were referenced, so
  // the named file was reported unreferenced and left behind while
  // the row kept pointing at its path. Resolve each value against
  // the archive (relative to the row's folder, then as written, the
  // cover rule); one naming nothing here is dropped and said.
  {
    const byId = new Map([...pages, ...newRows].map((page) => [page.id, page] as const));
    const baseOf = new Map<PageId, string>();
    for (const entry of markdown) baseOf.set(keys.get(entryKeys.get(entry)!)!.id, dirname(entry.path));
    for (const page of [...pages, ...newRows]) {
      const parent = page.parentId ? byId.get(page.parentId) : undefined;
      if (parent?.kind !== 'database' || !parent.database) continue;
      const base = baseOf.get(page.id) ?? '';
      const resolved = mapPropertyFileIds(parent.database, page.properties, (value) => {
        const target = resolveHref(base, value);
        const asset = (target ? assets.get(target) : undefined) ?? assets.get(value);
        return asset ? referAsset(asset).id : null;
      });
      page.properties = resolved.properties;
      for (const dropped of resolved.dropped)
        problems.push(
          `A file named by ${page.title || 'Untitled'} (${dropped}) was not in the archive, so the row was imported without it.`,
        );
    }
  }

  // wave16: files no imported page references used to vanish silently
  const unreferenced = [...assets.keys()].filter((assetPath) => !referenced.has(assetPath));
  if (unreferenced.length > 0) {
    const shown = unreferenced.slice(0, 5).join(', ');
    problems.push(
      `${unreferenced.length} file(s) in the archive were not referenced by any imported page and were not imported: ${shown}${unreferenced.length > 5 ? ', …' : ''}.`,
    );
  }

  return {
    pages: [...pages, ...newRows],
    docs,
    files: [...referenced.entries()].map(([path, meta]) => ({ meta, data: assets.get(path)!.data })),
    problems,
  };
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
}

// a single folder wrapping everything, like notion's export folder, is not a page
function commonWrapper(paths: string[]): string {
  let prefix = '';
  for (;;) {
    const first = paths[0]?.slice(prefix.length).split('/')[0];
    if (!first || paths.some((path) => !path.startsWith(`${prefix}${first}/`))) return prefix;
    if (
      paths.some(
        (path) =>
          path === `${prefix}${first}.md` ||
          path === `${prefix}${first}.csv` ||
          path === `${prefix}${first}.canvas`,
      )
    )
      return prefix;
    prefix = `${prefix}${first}/`;
  }
}

function pickTables(entries: ArchiveEntry[]): ArchiveEntry[] {
  const byKey = new Map<string, ArchiveEntry>();
  for (const entry of entries) {
    const key = stripExtension(entry.path).replace(/_all$/, '');
    const current = byKey.get(key);
    // notion writes both name.csv and name_all.csv, the second has every row
    if (!current || /_all\.csv$/i.test(entry.path)) byKey.set(key, entry);
  }
  return [...byKey.values()];
}

function stripExtension(path: string): string {
  return path.replace(/\.(md|markdown|csv|canvas)$/i, '');
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

function cleanName(path: string): string {
  const name = stripExtension(path.split('/').pop() ?? '').replace(/_all$/, '');
  return name.replace(NOTION_ID, '').trim() || 'Untitled';
}

function findByTitle(keys: Map<string, { id: PageId; title: string }>, title: string): PageId | null {
  const folded = title.trim().toLowerCase();
  for (const page of keys.values()) if (page.title.toLowerCase() === folded) return page.id;
  return null;
}

// resolves a relative href against the folder of the file that contains it
function resolveHref(base: string, href: string): string | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return null;
  let decoded = href.split(/[?#]/)[0]!;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep the raw text when it is not valid percent encoding
  }
  const parts = (base ? `${base}/${decoded}` : decoded).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}

// notion repeats a row's properties as "Name: value" lines at the top of its page, they now live in the database
function withoutPropertyLines(doc: DocNode, names: string[]): DocNode {
  const prefixes = names.map((name) => `${name.trim()}:`).filter((prefix) => prefix.length > 1);
  const content = [...(doc.content ?? [])];
  while (content.length > 0) {
    const first = content[0]!;
    const text = first.type === 'paragraph' ? inlineText(first).trim() : '';
    if (!text || !prefixes.some((prefix) => text.startsWith(prefix))) break;
    content.shift();
  }
  return content.length ? { ...doc, content } : emptyDoc();
}
