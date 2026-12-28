// File-tree operations for the Whoop Whoop shell: evidence-number
// recognition/sorting, drag-and-drop move validation, rename validation,
// vault-path computation and context-menu item construction.
//
// Pure logic only — no React, no engine dispatch. The shell wires these
// into renderNode (draggable rows, onContextMenu, inline rename) and
// dispatches the existing engine commands page.move / page.rename /
// page.trash / page.duplicate, which remain the final guard (movePage in
// core/commands.ts already rejects self/descendant moves; canDrop adds
// the sibling name-clash check and a reason the UI can show *before*
// the drop, during dragover).
//
// Model reminder (see data.ts fileTree): a folder is a kind:'page' page
// whose subpages live in a same-named directory beside it; an empty
// folder carries the FOLDER_MARK frontmatter mark. Database pages, their
// rows and canvas pages are screens, not files, and are rejected here.
import { displayTitle, MAX_TITLE_LENGTH } from '../core/model';
import type { PageMeta } from '../core/model';
import { FOLDER_MARK, naturalTitle } from './data';

/* ------------------------------------------------------------------ */
/* Evidence numbers (C-1, R-12, PO-2, X-1 …)                           */
/* ------------------------------------------------------------------ */

export interface EvidenceRef {
  /** upper-case family prefix, e.g. "C", "R", "PO" */
  prefix: string;
  /** numeric part as a number, e.g. 2 for C-02 */
  number: number;
  /** sub-reference: "A" in C-2A, "1" in C-2.1, else null */
  suffix: string | null;
  /** badge text as written in the title, prefix upper-cased: "C-02" */
  label: string;
  /** canonical form for equality/citation: "C-2" (no leading zeros) */
  canonical: string;
  /** title with the reference and its separator removed */
  rest: string;
}

// A reference must lead the title (optionally after "Exhibit" and a
// bracket), be 1–3 letters + optional -/_/space + 1–3 digits, and be
// followed by a separator or end-of-title. The 3-digit cap is deliberate:
// it keeps purchase-order / invoice numbers out — "PO-2201 …" and
// "INV-1041 …" are not exhibit references, "PO-2 …" (procedural order)
// is. A title that merely starts with e.g. "DN-881" will read as a
// reference; in a hearing bundle that is normally what it is.
const REF_PATTERN =
  /^\s*(?:exhibit\s+)?[[(]?\s*([A-Za-z]{1,3})[-_ ]?(\d{1,3})(?:([A-Za-z])|\.(\d{1,3}))?\s*[\])]?(?=$|[\s\-_:.—–/])/i;

/** extract the leading evidence reference from a file title, if any */
export function evidenceRef(title: string): EvidenceRef | null {
  const m = REF_PATTERN.exec(title);
  if (!m) return null;
  const prefix = m[1]!.toUpperCase();
  const digits = m[2]!;
  const number = Number(digits);
  const suffix = m[3] ? m[3].toUpperCase() : m[4] ? m[4] : null;
  const suffixText = m[3] ? suffix! : m[4] ? `.${suffix}` : '';
  const rest = title
    .slice(m[0].length)
    .replace(/^[\s\-_:.—–/]+/, '')
    .trim();
  return {
    prefix,
    number,
    suffix,
    label: `${prefix}-${digits}${suffixText}`,
    canonical: `${prefix}-${number}${suffixText}`,
    rest,
  };
}

/** badge text for a title, or null when it carries no reference */
export const evidenceBadge = (title: string): string | null => evidenceRef(title)?.label ?? null;

/** title without its leading reference ("C-2 Order" -> "Order") */
export function stripEvidenceRef(title: string): string {
  const ref = evidenceRef(title);
  return ref && ref.rest ? ref.rest : title;
}

// Bundle order: claimant, respondent, tribunal/exhibit, procedural
// orders, witness statements, expert reports, then any other family.
const PREFIX_RANK: Record<string, number> = { C: 0, R: 1, X: 2, PO: 3, WS: 4, ER: 5 };

/**
 * Lexically comparable sort key. Numbered files come first, grouped by
 * family and ordered numerically (C-2 before C-10, C-2 before C-2A
 * before C-3); unnumbered files follow alphabetically. Folders-first
 * remains fileTree's job — this only orders titles within one level.
 */
export function evidenceSortKey(title: string): string {
  const ref = evidenceRef(title);
  if (!ref) return `1-${title.toLowerCase()}`;
  const rank = PREFIX_RANK[ref.prefix] ?? 9;
  const num = String(ref.number).padStart(6, '0');
  // no suffix sorts before a letter suffix, which sorts before a dotted
  // sub-number of the same exhibit (C-2 < C-2A < C-2.1 < C-3)
  const suffixKey = !ref.suffix
    ? '0'
    : /^\d+$/.test(ref.suffix)
      ? `2-${ref.suffix.padStart(6, '0')}`
      : `1-${ref.suffix}`;
  return `0-${rank}-${ref.prefix}-${num}-${suffixKey}-${ref.rest.toLowerCase()}`;
}

/** comparator for sibling titles; drop-in for naturalTitle in fileTree */
export function compareFileTitles(a: string, b: string): number {
  const ka = evidenceSortKey(a);
  const kb = evidenceSortKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  return naturalTitle(a, b);
}

/**
 * Does a search query name this title's reference? "C3", "c-03" and
 * "C 3" all match "C-3 …" (brief 57 §6.2: typing C3 in ⌘K lands on
 * C-03 first). Non-reference queries never match here.
 */
export function matchesEvidenceQuery(title: string, query: string): boolean {
  const ref = evidenceRef(title);
  const wanted = evidenceRef(query.trim());
  if (!ref || !wanted || wanted.rest) return false;
  return ref.canonical === wanted.canonical;
}

/**
 * References used by more than one live file page, keyed by canonical
 * label — the amber 编号冲突 case. C-02 and C-2 count as the same ref.
 */
export function duplicateRefs(pages: PageMeta[]): Map<string, PageMeta[]> {
  const byRef = new Map<string, PageMeta[]>();
  for (const page of pages) {
    if (page.kind !== 'page' || page.trashedAt !== null) continue;
    const ref = evidenceRef(displayTitle(page));
    if (!ref) continue;
    const list = byRef.get(ref.canonical);
    if (list) list.push(page);
    else byRef.set(ref.canonical, [page]);
  }
  for (const [label, list] of byRef) if (list.length < 2) byRef.delete(label);
  return byRef;
}

/* ------------------------------------------------------------------ */
/* Tree shape helpers                                                  */
/* ------------------------------------------------------------------ */

const byIdOf = (pages: PageMeta[]) => new Map(pages.map((p) => [p.id, p]));

/** folder = has subpages, or carries the empty-folder mark */
export function isFolderPage(pages: PageMeta[], page: PageMeta): boolean {
  return page.extra?.[FOLDER_MARK] === true || pages.some((p) => p.parentId === page.id);
}

/** ancestor ids, nearest parent first; cycle-safe against corrupt data */
export function ancestorIds(pages: PageMeta[], id: string): string[] {
  const byId = byIdOf(pages);
  const out: string[] = [];
  const seen = new Set([id]);
  let cursor = byId.get(id)?.parentId ?? null;
  while (cursor && !seen.has(cursor)) {
    out.push(cursor);
    seen.add(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return out;
}

export const isDescendantOf = (pages: PageMeta[], id: string, ancestorId: string): boolean =>
  ancestorIds(pages, id).includes(ancestorId);

/** all descendant ids of a page (its whole subtree), cycle-safe */
export function descendantIds(pages: PageMeta[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const p of pages) {
    if (!p.parentId) continue;
    const list = children.get(p.parentId);
    if (list) list.push(p.id);
    else children.set(p.parentId, [p.id]);
  }
  const out = new Set<string>();
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const next = stack.pop()!;
    if (out.has(next) || next === id) continue;
    out.add(next);
    stack.push(...(children.get(next) ?? []));
  }
  return out;
}

/** title segments from vault root down to the page, e.g. ["Evidence", "C-1 …"] */
export function pathSegments(pages: PageMeta[], id: string): string[] {
  const byId = byIdOf(pages);
  const page = byId.get(id);
  if (!page) return [];
  const chain = [id, ...ancestorIds(pages, id)].reverse();
  return chain.map((segId) => displayTitle(byId.get(segId)));
}

/** vault-relative display path, e.g. "Evidence/C-1 Framework Supply Agreement" */
export const pagePath = (pages: PageMeta[], id: string): string => pathSegments(pages, id).join('/');

/* ------------------------------------------------------------------ */
/* Drag-and-drop move                                                  */
/* ------------------------------------------------------------------ */

export type DropRejectCode =
  | 'missing'
  | 'not-a-file'
  | 'trashed'
  | 'target-missing'
  | 'target-not-a-file'
  | 'target-encrypted'
  | 'target-trashed'
  | 'self'
  | 'descendant'
  | 'same-parent'
  | 'name-clash';

export type DropCheck =
  { ok: true; parentId: string | null } | { ok: false; code: DropRejectCode; reason: string };

const reject = (code: DropRejectCode, reason: string): DropCheck => ({ ok: false, code, reason });

/**
 * May `dragId` be dropped into `targetParentId` (null = vault root)?
 * 'same-parent' is a no-op rejection: the UI should show no highlight
 * and no error. Every other rejection carries a user-readable reason.
 */
export function canDrop(pages: PageMeta[], dragId: string, targetParentId: string | null): DropCheck {
  const byId = byIdOf(pages);
  const drag = byId.get(dragId);
  if (!drag) return reject('missing', 'That file no longer exists');
  if (drag.kind !== 'page') return reject('not-a-file', 'Only files and folders can be moved here');
  if (drag.trashedAt !== null) return reject('trashed', 'Restore it from the trash before moving it');
  if (targetParentId === dragId) return reject('self', 'A folder cannot be moved inside itself');
  if (targetParentId !== null) {
    const target = byId.get(targetParentId);
    if (!target) return reject('target-missing', 'That folder no longer exists');
    if (target.kind !== 'page') return reject('target-not-a-file', 'Files cannot be moved into a screen');
    // re-review C: plaintext exhibits never move under an encrypted
    // or trashed folder (concealment would not cover them)
    if (target.encrypted) return reject('target-encrypted', 'Files cannot be moved into an encrypted folder');
    if (target.trashedAt !== null) return reject('target-trashed', 'Files cannot be moved into the trash');
    if (isDescendantOf(pages, targetParentId, dragId)) {
      return reject('descendant', `“${displayTitle(target)}” is inside “${displayTitle(drag)}”`);
    }
  }
  if ((drag.parentId ?? null) === targetParentId) {
    return reject('same-parent', `“${displayTitle(drag)}” is already here`);
  }
  const clash = pages.find(
    (p) =>
      p.id !== dragId &&
      p.kind === 'page' &&
      p.trashedAt === null &&
      (p.parentId ?? null) === targetParentId &&
      displayTitle(p).normalize('NFC').toLowerCase() === displayTitle(drag).normalize('NFC').toLowerCase(),
  );
  if (clash) {
    const where = targetParentId ? `“${displayTitle(byId.get(targetParentId))}”` : 'the vault root';
    return reject('name-clash', `“${displayTitle(drag)}” already exists in ${where}`);
  }
  return { ok: true, parentId: targetParentId };
}

/**
 * Resolve the row under the pointer to the parent a drop would land in:
 * a folder row means "inside it", a file row means "beside it" (its
 * parent), null (the Files background / vault root) means root.
 * Returns undefined when the row is not a drop target at all.
 */
export function dropParentFor(pages: PageMeta[], overId: string | null): string | null | undefined {
  if (overId === null) return null;
  const over = byIdOf(pages).get(overId);
  if (!over || over.kind !== 'page') return undefined;
  if (isFolderPage(pages, over)) return over.id;
  const parent = over.parentId ? byIdOf(pages).get(over.parentId) : undefined;
  return parent?.kind === 'page' ? parent.id : null;
}

/** canDrop against the row under the pointer — the dragover handler's check */
export function canDropOn(pages: PageMeta[], dragId: string, overId: string | null): DropCheck {
  const parentId = dropParentFor(pages, overId);
  if (parentId === undefined) return reject('target-not-a-file', 'Not a drop target');
  return canDrop(pages, dragId, parentId);
}

export interface MovePlan {
  id: string;
  title: string;
  fromParentId: string | null;
  toParentId: string | null;
  fromPath: string;
  toPath: string;
  /** pages whose path changes with this move, the dragged page included */
  movedCount: number;
}

export type MoveCheck = ({ ok: true } & MovePlan) | { ok: false; code: DropRejectCode; reason: string };

/** validate a move and compute both paths, ready for page.move + disclosure log */
export function planMove(pages: PageMeta[], dragId: string, targetParentId: string | null): MoveCheck {
  const check = canDrop(pages, dragId, targetParentId);
  if (!check.ok) return check;
  const drag = byIdOf(pages).get(dragId)!;
  const title = displayTitle(drag);
  const toSegments = targetParentId ? [...pathSegments(pages, targetParentId), title] : [title];
  return {
    ok: true,
    id: dragId,
    title,
    fromParentId: drag.parentId ?? null,
    toParentId: targetParentId,
    fromPath: pagePath(pages, dragId),
    toPath: toSegments.join('/'),
    movedCount: 1 + descendantIds(pages, dragId).size,
  };
}

/** destination path of a move, or null when the move is not allowed */
export function movePath(pages: PageMeta[], dragId: string, targetParentId: string | null): string | null {
  const plan = planMove(pages, dragId, targetParentId);
  return plan.ok ? plan.toPath : null;
}

/* ------------------------------------------------------------------ */
/* Rename                                                              */
/* ------------------------------------------------------------------ */

/**
 * Rename validation, mirroring data.ts checkNewName (same messages) but
 * excluding the page itself, so keeping the name or changing only its
 * case passes. Returns the problem, or null when the name is usable.
 */
export function checkRename(pages: PageMeta[], id: string, raw: string): string | null {
  const page = byIdOf(pages).get(id);
  if (!page) return 'That file no longer exists';
  const name = raw.trim();
  if (!name) return 'Name is empty';
  if (/[/\\:]/.test(name) || name === '.' || name === '..') return 'Name cannot contain / \\ or :';
  if (name.length > MAX_TITLE_LENGTH) return 'Name is too long';
  const clash = pages.some(
    (p) =>
      p.id !== id &&
      p.kind === 'page' &&
      (p.parentId ?? null) === (page.parentId ?? null) &&
      displayTitle(p).normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase(),
  );
  if (clash) return `“${name}” already exists here`;
  return null;
}

/** another live file already carrying the reference this title would take */
export function refConflict(pages: PageMeta[], id: string, newTitle: string): PageMeta | undefined {
  const ref = evidenceRef(newTitle.trim());
  if (!ref) return undefined;
  return pages.find(
    (p) =>
      p.id !== id &&
      p.kind === 'page' &&
      p.trashedAt === null &&
      evidenceRef(displayTitle(p))?.canonical === ref.canonical,
  );
}

export type RenameCheck =
  | {
      ok: true;
      id: string;
      from: string;
      to: string;
      /** false when the trimmed name equals the current title — skip dispatch */
      changed: boolean;
      /** non-blocking warning, e.g. the new reference duplicates C-2 elsewhere */
      refWarning: string | null;
    }
  | { ok: false; error: string };

/** validate a rename and describe it, ready for page.rename + disclosure log */
export function planRename(pages: PageMeta[], id: string, raw: string): RenameCheck {
  const error = checkRename(pages, id, raw);
  if (error) return { ok: false, error };
  const page = byIdOf(pages).get(id)!;
  const from = displayTitle(page);
  const to = raw.trim();
  const conflict = refConflict(pages, id, to);
  const ref = evidenceRef(to);
  return {
    ok: true,
    id,
    from,
    to,
    changed: to !== from,
    refWarning: conflict && ref ? `${ref.canonical} is already used by “${displayTitle(conflict)}”` : null,
  };
}

/* ------------------------------------------------------------------ */
/* Context menu items                                                  */
/* ------------------------------------------------------------------ */

export type FileAction =
  | 'open'
  | 'new-file'
  | 'new-folder'
  | 'rename'
  | 'duplicate'
  | 'copy-citation'
  | 'toggle-favorite'
  | 'move-to-root'
  | 'trash';

export interface FileMenuItem {
  // FileAction for the built-ins; the (string & {}) arm lets the shell
  // add its own actions without widening the union for everyone.
  action: FileAction | (string & {});
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

/**
 * Menu for a tree row (page) or for the Files background (page = null,
 * vault root). The shell maps actions to existing handlers/commands:
 * open -> openDoc, new-* -> startCreate, rename -> inline edit +
 * page.rename, duplicate -> page.duplicate, copy-citation -> clipboard
 * canonical ref, toggle-favorite -> page.setFavorite,
 * move-to-root -> planMove(pages, id, null) + page.move,
 * trash -> page.trash.
 */
export interface BatchMoveResult {
  moves: MovePlan[];
  failures: Array<{ id: string; title: string; reason: string }>;
}

/**
 * Organise several exhibits at once: validate each move against the
 * tree as the earlier moves in the batch leave it (so two same-named
 * files cannot both land), move what can move, list what cannot —
 * one clash never sinks the batch. The shell dispatches page.move
 * per plan and records one disclosure line for the batch.
 */
export function planBatchMove(pages: PageMeta[], ids: string[], targetParentId: string | null): BatchMoveResult {
  let simulated = pages;
  const moves: MovePlan[] = [];
  const failures: BatchMoveResult['failures'] = [];
  for (const id of [...new Set(ids)]) {
    const plan = planMove(simulated, id, targetParentId);
    if (!plan.ok) {
      const page = simulated.find((p) => p.id === id);
      failures.push({ id, title: page ? displayTitle(page) : id, reason: plan.reason });
      continue;
    }
    moves.push(plan);
    simulated = simulated.map((p) => (p.id === id ? { ...p, parentId: targetParentId } : p));
  }
  return { moves, failures };
}

export function fileMenuItems(
  page: PageMeta | null,
  opts: { folder?: boolean; moveTargets?: Array<{ id: string; label: string }>; readOnly?: boolean } = {},
): FileMenuItem[] {
  if (!page) {
    if (opts.readOnly) return [];
    return [
      { action: 'new-file', label: 'New file' },
      { action: 'new-folder', label: 'New folder' },
    ];
  }
  const title = displayTitle(page);
  const ref = evidenceRef(title);
  const items: FileMenuItem[] = [{ action: 'open', label: opts.folder ? 'Open note' : 'Open' }];
  if (opts.readOnly) {
    if (ref) items.push({ action: 'copy-citation', label: `Copy citation ${ref.canonical}` });
    return items;
  }
  if (opts.folder) {
    items.push(
      { action: 'new-file', label: 'New file', separatorBefore: true },
      { action: 'new-folder', label: 'New subfolder' },
    );
  }
  items.push(
    { action: 'rename', label: 'Rename', shortcut: 'F2', separatorBefore: true },
    { action: 'duplicate', label: 'Duplicate' },
  );
  if (ref) items.push({ action: 'copy-citation', label: `Copy citation ${ref.canonical}` });
  items.push({
    action: 'toggle-favorite',
    label: page.favorite ? 'Remove from favorites' : 'Add to favorites',
  });
  for (const target of opts.moveTargets ?? []) {
    if (target.id !== page.id && target.id !== page.parentId)
      items.push({ action: `move-to:${target.id}`, label: `Move to ${target.label}` });
  }
  if (page.parentId) items.push({ action: 'move-to-root', label: 'Move to vault root' });
  items.push({ action: 'trash', label: 'Move to trash', danger: true, separatorBefore: true });
  return items;
}

/* ------------------------------------------------------------------ */
/* Drag payload (HTML5 DataTransfer, structurally typed for tests)     */
/* ------------------------------------------------------------------ */

export const FILE_DRAG_MIME = 'application/x-whoop-file';

export interface DragDataLike {
  types?: readonly string[];
  setData?: (format: string, data: string) => void;
  getData?: (format: string) => string;
}

/** dragstart: carry the page id; text/plain keeps external drops sane */
export function setDragPayload(dt: DragDataLike, id: string, title: string): void {
  dt.setData?.(FILE_DRAG_MIME, id);
  dt.setData?.('text/plain', title);
}

/** dragover: payload contents are unreadable until drop, types are not */
export const isFileDrag = (dt: DragDataLike): boolean => !!dt.types?.includes(FILE_DRAG_MIME);

/** drop: the dragged page id, or null for a foreign drag */
export function readDragPayload(dt: DragDataLike): string | null {
  const id = dt.getData?.(FILE_DRAG_MIME);
  return id ? id : null;
}
