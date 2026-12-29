import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { plainText as revisionPlainText } from './trackchanges';

export type Screen = 'insight' | 'chronology' | 'canvas' | 'timetable' | 'disclosure' | 'doc' | 'settings' | 'files';
export const SCREENS: { id: Screen; label: string }[] = [
  { id: 'chronology', label: 'Chronology' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'timetable', label: 'Timetable' },
  { id: 'disclosure', label: 'Disclosure' },
];

// wave5: a trashed/archived ancestor hides the whole subtree in the
// shell too (core tree.ts already did) — otherwise material the user
// deleted via its folder page stayed retrievable and exportable here
export const livePages = (s: WorkspaceState): PageMeta[] =>
  Object.values(s.pages).filter((p) => {
    let cur: PageMeta | undefined = p;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      if (cur.trashedAt !== null || cur.archivedAt !== null) return false;
      seen.add(cur.id);
      cur = cur.parentId ? s.pages[cur.parentId] : undefined;
    }
    return true;
  });

// 1352 S11: trash roots are read from ALL pages — filtering
// livePages for trashedAt was dead code, livePages already removed
// every trashed page, so the shell Trash section never rendered.
// A root is a trashed page with no trashed ancestor; its subtree
// restores with it, so descendants are not listed separately.
export const trashedRoots = (s: WorkspaceState): PageMeta[] =>
  Object.values(s.pages).filter((p) => {
    if (p.trashedAt === null) return false;
    let cur = p.parentId ? s.pages[p.parentId] : undefined;
    const seen = new Set<string>([p.id]);
    while (cur && !seen.has(cur.id)) {
      if (cur.trashedAt !== null) return false;
      seen.add(cur.id);
      cur = cur.parentId ? s.pages[cur.parentId] : undefined;
    }
    return true;
  });

// patrol 1611: the trash list named locked and archived roots in
// plain text (and the restore log quoted them at their stamp,
// explicit L1 included). A root that is encrypted/unreadable, or
// archived itself or under an archived ancestor, is concealed:
// the row and the log line carry a generic label only. Restore
// itself stays available — masking is about naming, not access.
export const trashConcealed = (
  s: WorkspaceState,
  page: PageMeta,
  unreadable: ReadonlySet<string>,
): boolean => {
  if (page.encrypted || unreadable.has(page.id)) return true;
  let cur: PageMeta | undefined = page;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    if (cur.archivedAt !== null) return true;
    seen.add(cur.id);
    cur = cur.parentId ? s.pages[cur.parentId] : undefined;
  }
  return false;
};

export const trashRowLabel = (
  s: WorkspaceState,
  page: PageMeta,
  unreadable: ReadonlySet<string>,
): string => {
  if (page.encrypted || unreadable.has(page.id)) return 'Locked page';
  if (trashConcealed(s, page, unreadable)) return 'Archived page';
  return displayTitle(page);
};

export const pageByTitle = (s: WorkspaceState, title: string): PageMeta | undefined =>
  livePages(s).find((p) => displayTitle(p).toLowerCase() === title.toLowerCase());

export const rowsOfTitle = (s: WorkspaceState, title: string): PageMeta[] => {
  const parent = pageByTitle(s, title);
  if (!parent) return [];
  return livePages(s)
    .filter((p) => p.parentId === parent.id)
    .sort((a, b) => String(a.properties.date ?? a.properties.due ?? '').localeCompare(String(b.properties.date ?? b.properties.due ?? '')) || a.order - b.order);
};

/** select property value -> option display name */
export function propLabel(page: PageMeta, parent: PageMeta | undefined, key: string): string {
  const v = page.properties[key];
  if (v === null || v === undefined || v === '') return '';
  const def = parent?.database?.properties.find((d) => d.id === key);
  const one = (x: string) => def?.options.find((o) => o.id === x)?.name ?? x;
  return Array.isArray(v) ? v.map(one).join(', ') : one(String(v));
}

/**
 * The single clean-text read path for a document: export, retrieval,
 * AI context, search and compare all consume this, so revision markup
 * that ever reaches the vault text (hand-written, pasted, imported)
 * cannot leak deleted wording into those consumers (GLM revision
 * audit P1-3). 'final' = Word No Markup: insertions kept, deletions
 * dropped. The review UI reads marked text from the revision sidecar,
 * never from here.
 */
const ATTR_TEXT_KEYS = ['alt', 'title', 'name', 'label', 'description', 'latex', 'text', 'href', 'src', 'date'];
/**
 * wave5: text that lives in node attrs (bookmark title, image alt,
 * attachment name, link href, math) — invisible to docText, so it was
 * a carrier/retrieval blind spot: quoting it classified L1. Carriers
 * and retrieval blocks include it; export stays docText (clean read).
 */
export function docAttrText(
  node: DocNode | undefined,
  // 1352 G1: set when the canvas deep scan hit its depth/budget
  // bound with material unscanned — carrier callers fail closed
  // (L3) on it instead of silently truncating, the carriersOf
  // overflow口径 for frontmatter
  overflow?: { value: boolean },
): string {
  if (!node) return '';
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    for (const key of ATTR_TEXT_KEYS) {
      const v = n.attrs?.[key];
      // S7 (0432 D2b): attr wording is final-view like docText —
      // deleted revision wording in an alt/label must not revive
      if (typeof v === 'string' && v.trim()) parts.push(revisionPlainText(v));
    }
    // S9 (0132): canvas card wording lives in attrs arrays, not string
    // attrs — text/group/link/file cards and edge labels (kept raw
    // cards included) were carrier-invisible, so quoting a text card
    // verbatim classified L1
    if (n.type === 'canvas' && n.attrs) {
      // 1332 G1: kept unknown cards keep arbitrary fields (content,
      // title, nested meta…) — a five-key whitelist left their
      // wording carrier-invisible. Deep-scan every string value in
      // every card/edge, bounded so a hostile canvas cannot make
      // the scan unbounded.
      // patrol 1503 P1: the budget counts bytes collected, not
      // entries visited — 20k 1KB key names collected 20MB into
      // parts before the entry budget tripped, and one 1MB key
      // entered whole with no overflow at all. Charge key/string
      // length before pushing; over budget signals overflow
      // (carrier fails closed) and the text stays out of parts.
      let budget = 20000;
      const charge = (text: string): boolean => {
        budget -= text.length + 1;
        if (budget < 0) {
          if (overflow) overflow.value = true;
          return false;
        }
        return true;
      };
      const deep = (value: unknown, depth: number): void => {
        if (budget-- <= 0 || depth > 8) {
          // unscanned remainder could be quoted verbatim: signal,
          // never silently stop (1352 G1 depth/budget fail-open)
          if (overflow) overflow.value = true;
          return;
        }
        if (typeof value === 'string') {
          if (value.trim() && charge(value)) parts.push(revisionPlainText(value));
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (budget <= 0) {
              if (overflow) overflow.value = true;
              return;
            }
            deep(item, depth + 1);
          }
        } else if (value && typeof value === 'object') {
          // wording can sit in a key name as well as a value;
          // patrol 1422 P2: once the budget is spent overflow is
          // already signalled — stop collecting instead of pushing
          // every remaining key name into parts unbounded
          for (const [key, item] of Object.entries(value)) {
            if (budget <= 0) {
              if (overflow) overflow.value = true;
              return;
            }
            if (key.trim() && charge(key)) parts.push(revisionPlainText(key));
            deep(item, depth + 1);
          }
        }
      };
      for (const list of [n.attrs.nodes, n.attrs.keptNodes, n.attrs.edges, n.attrs.keptEdges])
        if (Array.isArray(list)) deep(list, 0);
    }
    for (const mark of n.marks ?? []) {
      const href = (mark as { attrs?: Record<string, unknown> }).attrs?.href;
      if (typeof href === 'string' && href.trim()) parts.push(revisionPlainText(href));
    }
    n.content?.forEach(walk);
  };
  walk(node);
  return parts.join(' ');
}

export function docText(node: DocNode | undefined): string {
  if (!node) return '';
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    if (n.text) parts.push(n.text);
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') parts.push('\n');
    n.content?.forEach(walk);
  };
  walk(node);
  return revisionPlainText(parts.join('')).replace(/\n{3,}/g, '\n\n').trim();
}

/** canvas pages in the vault, rendered by the engine CanvasView */
export function canvasPages(s: WorkspaceState): PageMeta[] {
  return livePages(s)
    .filter((p) => p.kind === 'canvas')
    .sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
}

/**
 * Demo clock: the timetable seed dates are fixed (2026 H1), so "today" for
 * the board defaults to a date inside the seed period — opening the demo
 * after the seed period would otherwise show every item overdue. The pin
 * is labelled on screen and one click returns to the real today; the seed
 * data itself is never rewritten to fake freshness.
 */
export const DEFAULT_DEMO_DATE = '2026-01-09';
/** stored value meaning "the user chose the real today" */
export const REAL_TODAY = 'real';
export function demoToday(value: string | null | undefined, now = new Date()): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const pinned = new Date(`${value}T00:00:00`);
    if (!Number.isNaN(pinned.getTime())) return pinned;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2025-02-14 -> 14 Feb 2025 (tribunal style, never locale-ambiguous) */
export function fmtDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** event titles carry their ISO date as a prefix; the date column shows it */
export const stripDatePrefix = (title: string) => title.replace(/^\d{4}-\d{2}-\d{2}\s+/, '');

/** C-2 before C-10: numeric-aware title order for the Files rail */
export const naturalTitle = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export function todayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function daysUntil(dateStr: string, today = new Date()): number {
  const d = new Date(`${dateStr}T00:00:00`);
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((d.getTime() - t.getTime()) / 86_400_000);
}

/** select options defined on the parent database, for edit controls */
export function optionsOf(parent: PageMeta | undefined, key: string): { id: string; name: string }[] {
  return parent?.database?.properties.find((d) => d.id === key)?.options ?? [];
}

/** [[wikilink]] titles inside a text property, e.g. a chronology source */
export function sourceLinks(page: PageMeta, key = 'source'): string[] {
  const v = page.properties[key];
  if (typeof v !== 'string') return [];
  return [...v.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]!.trim());
}

/**
 * Files tree: in the vault a folder is a page whose subpages live in a
 * same-named directory beside it (Evidence.md + Evidence/*.md), so the
 * tree is just the page parent chain. Database pages and their rows are
 * screens, not files, and stay out. A folder created empty has no
 * subpages yet, so it carries a whoop_folder frontmatter mark (extra)
 * to keep rendering as a folder after a reload.
 */
export const FOLDER_MARK = 'whoop_folder';

export interface FileNode {
  page: PageMeta;
  children: FileNode[];
  folder: boolean;
}

export function fileTree(pages: PageMeta[]): FileNode[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const files = pages.filter(
    (p) => p.kind === 'page' && (!p.parentId || byId.get(p.parentId)?.kind !== 'database'),
  );
  const ids = new Set(files.map((p) => p.id));
  const byParent = new Map<string | null, PageMeta[]>();
  for (const p of files) {
    const parent = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    const list = byParent.get(parent);
    if (list) list.push(p);
    else byParent.set(parent, [p]);
  }
  const build = (parent: string | null): FileNode[] =>
    (byParent.get(parent) ?? [])
      .map((page) => {
        const children = build(page.id);
        return { page, children, folder: children.length > 0 || page.extra?.[FOLDER_MARK] === true };
      })
      .sort(
        (a, b) =>
          Number(b.folder) - Number(a.folder) ||
          naturalTitle(displayTitle(a.page), displayTitle(b.page)),
      );
  return build(null);
}

/** sibling title already used under this parent (case-insensitive) */
export function nameTaken(pages: PageMeta[], parentId: string | null, name: string): boolean {
  const wanted = name.trim().normalize('NFC').toLowerCase();
  return pages.some(
    (p) => p.kind === 'page' && (p.parentId ?? null) === parentId && displayTitle(p).normalize('NFC').toLowerCase() === wanted,
  );
}

/** a new file/folder name, or the reason it cannot be used */
export function checkNewName(pages: PageMeta[], parentId: string | null, raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Name is empty';
  if (/[/\\:]/.test(name) || name === '.' || name === '..') return 'Name cannot contain / \\ or :';
  if (nameTaken(pages, parentId, name)) return `“${name}” already exists here`;
  return null;
}

const isDone = (r: PageMeta) => r.properties.status === 'done';

/** next open milestone (milestone flag set, not done, due today or later) */
export function nextMilestone(rows: PageMeta[], today = new Date()): PageMeta | undefined {
  return rows.find(
    (r) => r.properties.milestone === true && !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) >= 0,
  );
}

export function dueToday(rows: PageMeta[], today = new Date()): PageMeta[] {
  return rows.filter((r) => !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) === 0);
}

export const overdue = (rows: PageMeta[], today = new Date()): PageMeta[] =>
  rows.filter((r) => !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) < 0);

/**
 * Narrow, trusted read-only classification for original evidentiary records
 * and append-only audit pages. Uses ONLY existing trusted vault metadata —
 * never fabricates classifications or guesses from title words like "draft":
 *
 * 1. `extra.exhibit === true` (stamped by `planExhibitImport`, which strips
 *    untrusted frontmatter from imported files).
 * 2. Non-empty `extra['source-file']` (stamped on all seeded evidence originals
 *    and all imported exhibits).
 * 3. `tags` includes `'evidence'` or `'disclosure'` (case-insensitive; stamped
 *    on seeded evidentiary bundle files and the append-only disclosure log).
 *
 * Legitimate working drafts (`Home`, `Tribunal Notes`, folder notes, newly
 * created files, chronology/timetable event notes) carry none of these markers
 * and remain editable on native desktop.
 */
export function isOriginalEvidenceDoc(page: PageMeta | null | undefined): boolean {
  if (!page) return false;
  if (page.extra?.exhibit === true) return true;
  const sourceFile = page.extra?.['source-file'];
  if (typeof sourceFile === 'string' && sourceFile.trim().length > 0) return true;
  if (
    Array.isArray(page.tags) &&
    page.tags.some((t) => {
      const norm = String(t).trim().toLowerCase();
      return norm === 'evidence' || norm === 'disclosure';
    })
  ) {
    return true;
  }
  return false;
}
