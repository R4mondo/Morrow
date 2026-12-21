// File center (brief 72 §12/13): clicking Evidence / a bundle group /
// any folder in the rail opens the folder in the centre column —
// list or large-icon view, breadcrumb back-path, click a file to open
// it. Also owns the rail's open/close height animation (brief 72 §9)
// so Shell.tsx only wires selection -> centre view.
//
// Pure logic (evidence groups, centre resolution) is exported for
// filecenter.test.ts; no vault writes happen here — opening a document
// is navigation, creating/editing stays in Shell behind guardedEdit.
import { ChevronRight, FolderUp, LayoutGrid, List, Upload } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { displayTitle } from '../core/model';
import type { PageMeta } from '../core/model';
import { fmtDate } from './data';
import type { FileNode } from './data';
import {
  compareFileTitles,
  evidenceRef,
  isFileDrag,
  readDragPayload,
  setDragPayload,
  stripEvidenceRef,
} from './fileops';
import { EXHIBIT_FORMAT_GROUPS, runImportQueue } from './exhibitImport';
import type { ExhibitFailure, PickedExhibit } from './exhibitImport';
import { FileArt, fileKindOf } from './fileicons';
import type { FileKind } from './fileicons';
import './filecenter.css';

/* ------------------------------------------------------------------ */
/* Evidence bundle groups (moved from Shell; presentation only — the   */
/* vault tree itself stays one flat Evidence folder)                   */
/* ------------------------------------------------------------------ */

export interface EvidenceGroup {
  id: string;
  label: string;
  prefix: string | null;
  children: FileNode[];
}

export const EVIDENCE_GROUPS: { id: string; label: string; prefix: string | null }[] = [
  { id: 'c', label: 'C — Claimant', prefix: 'C' },
  { id: 'r', label: 'R — Respondent', prefix: 'R' },
  { id: 'x', label: 'X — Other evidence', prefix: 'X' },
  { id: 'other', label: 'Other documents', prefix: null },
];

export function evidenceGroups(children: FileNode[]): EvidenceGroup[] {
  return EVIDENCE_GROUPS.map((g) => ({
    ...g,
    children: children.filter((child) => {
      const ref = child.folder ? null : evidenceRef(displayTitle(child.page));
      return g.prefix ? ref?.prefix === g.prefix : !ref || !['C', 'R', 'X'].includes(ref.prefix);
    }),
  })).filter((g) => g.children.length > 0);
}

/* ------------------------------------------------------------------ */
/* Centre resolution (pure)                                            */
/* ------------------------------------------------------------------ */

/** where the file centre is looking; folderId null = vault root */
export interface CenterTarget {
  folderId: string | null;
  groupId: string | null;
}

export const ROOT_TARGET: CenterTarget = { folderId: null, groupId: null };

export interface CenterEntry {
  kind: 'folder' | 'file' | 'group';
  id: string;
  /** display title with any evidence reference stripped (ref is separate) */
  title: string;
  /** evidence reference label (C-1), low-key column; null when unnumbered */
  ref: string | null;
  /** documents inside (folder/group); null for a file */
  count: number | null;
  page: PageMeta | null;
  /** drill-in destination for folder/group entries */
  target: CenterTarget | null;
}

export interface CenterView {
  title: string;
  /** documents under the current folder/group (recursive for folders) */
  total: number;
  crumbs: { label: string; target: CenterTarget }[];
  entries: CenterEntry[];
  /** the folder's own note page, when looking inside a folder */
  folderPage: PageMeta | null;
}

export function findNode(tree: FileNode[], id: string): FileNode | null {
  for (const node of tree) {
    if (node.page.id === id) return node;
    const hit = findNode(node.children, id);
    if (hit) return hit;
  }
  return null;
}

/** ancestor chain root-first, including the node itself; [] when absent */
export function nodePath(tree: FileNode[], id: string): FileNode[] {
  for (const node of tree) {
    if (node.page.id === id) return [node];
    const rest = nodePath(node.children, id);
    if (rest.length) return [node, ...rest];
  }
  return [];
}

/** documents under a node, recursively (the folder itself is not one) */
export function countDocuments(node: FileNode): number {
  return node.children.reduce((n, c) => n + (c.folder ? countDocuments(c) : 1), 0);
}

const entryOf = (node: FileNode): CenterEntry => {
  const title = displayTitle(node.page);
  return node.folder
    ? {
        kind: 'folder',
        id: node.page.id,
        title,
        ref: null,
        count: countDocuments(node),
        page: node.page,
        target: { folderId: node.page.id, groupId: null },
      }
    : {
        kind: 'file',
        id: node.page.id,
        title: stripEvidenceRef(title),
        ref: evidenceRef(title)?.label ?? null,
        count: null,
        page: node.page,
        target: null,
      };
};

/** folders first, then bundle order (C-2 before C-10) */
export function sortEntries(entries: CenterEntry[]): CenterEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.kind !== 'file') - Number(a.kind !== 'file') ||
      compareFileTitles(a.ref ? `${a.ref} ${a.title}` : a.title, b.ref ? `${b.ref} ${b.title}` : b.title),
  );
}

export function resolveCenter(tree: FileNode[], target: CenterTarget): CenterView {
  const rootCrumb = { label: 'Files', target: ROOT_TARGET };
  if (!target.folderId) {
    const entries = sortEntries(tree.map(entryOf));
    return {
      title: 'Files',
      total: tree.reduce((n, node) => n + (node.folder ? countDocuments(node) : 1), 0),
      crumbs: [rootCrumb],
      entries,
      folderPage: null,
    };
  }
  const path = nodePath(tree, target.folderId);
  const node = path[path.length - 1];
  if (!node || !node.folder) return resolveCenter(tree, ROOT_TARGET);
  const crumbs = [
    rootCrumb,
    ...path.map((n) => ({
      label: displayTitle(n.page),
      target: { folderId: n.page.id, groupId: null } as CenterTarget,
    })),
  ];
  const isEvidence = displayTitle(node.page) === 'Evidence';
  if (isEvidence && target.groupId) {
    const group = evidenceGroups(node.children).find((g) => g.id === target.groupId);
    if (group) {
      return {
        title: group.label,
        total: group.children.filter((c) => !c.folder).length,
        crumbs: [...crumbs, { label: group.label, target }],
        entries: sortEntries(group.children.map(entryOf)),
        folderPage: node.page,
      };
    }
  }
  if (isEvidence) {
    // Evidence opens onto its bundle families as large folders, in
    // hearing order; drilling into one lists that family's documents.
    return {
      title: 'Evidence',
      total: countDocuments(node),
      crumbs,
      entries: evidenceGroups(node.children).map((g) => ({
        kind: 'group' as const,
        id: `group-${g.id}`,
        title: g.label,
        ref: null,
        count: g.children.filter((c) => !c.folder).length,
        page: null,
        target: { folderId: node.page.id, groupId: g.id },
      })),
      folderPage: node.page,
    };
  }
  return {
    title: displayTitle(node.page),
    total: countDocuments(node),
    crumbs,
    entries: sortEntries(node.children.map(entryOf)),
    folderPage: node.page,
  };
}

/* ------------------------------------------------------------------ */
/* Open/close height animation for rail sections, folders and groups   */
/* (brief 72 §9). Children unmount after a close finishes, so a        */
/* collapsed subtree leaves the DOM (and the tab order) entirely.      */
/* ------------------------------------------------------------------ */

const COLLAPSE_MS = 230;

export function Collapse({
  open,
  className,
  fill = false,
  children,
}: {
  open: boolean;
  className?: string;
  /** the wrapper is a flex:1 column item (Files section): height is
      measured against the space flex would give it, then animated */
  fill?: boolean;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  const animatedRef = useRef(open);
  const canAnimate =
    typeof window !== 'undefined' &&
    typeof Element !== 'undefined' &&
    'animate' in Element.prototype &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // prop-change state adjustment during render (React docs pattern):
  // opening mounts immediately so the layout effect can measure it;
  // without WAAPI / with reduced motion a close unmounts at once
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setMounted(true);
    else if (!canAnimate) setMounted(false);
  }

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || animatedRef.current === open || !canAnimate) return;
    animatedRef.current = open;
    // a flex:1 item ignores height, so pin it to none for the animation
    // and hand flex back when an open finishes
    let height = el.scrollHeight;
    if (fill) {
      if (open) {
        el.style.flex = '1 1 auto';
        el.style.minHeight = '0';
        height = el.clientHeight;
      } else {
        height = el.clientHeight;
      }
      el.style.flex = 'none';
      el.style.height = open ? '0px' : `${height}px`;
    }
    const anim = el.animate(
      open
        ? [
            { height: '0px', opacity: 0 },
            { height: `${height}px`, opacity: 1 },
          ]
        : [
            { height: `${height}px`, opacity: 1 },
            { height: '0px', opacity: 0 },
          ],
      { duration: COLLAPSE_MS, easing: 'cubic-bezier(.2,0,0,1)' },
    );
    anim.onfinish = () => {
      if (!open) setMounted(false);
      else if (fill) {
        el.style.flex = '';
        el.style.height = '';
        el.style.minHeight = '';
      }
    };
    // cancel() rejects anim.finished; nobody awaits it, so swallow
    anim.finished.catch(() => {});
    return () => anim.cancel();
  }, [open, mounted, fill, canAnimate]);

  if (!mounted) return null;
  return (
    <div ref={ref} className={`fc-collapse${open ? '' : ' is-closing'}${className ? ` ${className}` : ''}`}>
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Folder / document artwork: Gemini A fine-line set, sliced PNGs     */
/* (see fileicons.tsx)                                                  */
/* ------------------------------------------------------------------ */

export function FolderArt({ size = 92 }: { size?: number }) {
  return <FileArt kind="folder" size={size} />;
}

/** file kind for an entry: source-file / filename hints win, vault
 *  pages default to Markdown */
export function entryKind(entry: CenterEntry): FileKind {
  if (entry.kind !== 'file') return 'folder';
  const hint =
    (typeof entry.page?.extra['source-file'] === 'string' && entry.page.extra['source-file']) ||
    (typeof entry.page?.extra.filename === 'string' && entry.page.extra.filename) ||
    entry.title;
  return fileKindOf(hint as string);
}

export function DocArt({ size = 64, kind = 'markdown' }: { size?: number; kind?: FileKind; refLabel?: string | null }) {
  return <FileArt kind={kind} size={size} />;
}

/* ------------------------------------------------------------------ */
/* The centre screen                                                   */
/* ------------------------------------------------------------------ */

const VIEW_KEY = 'whoop-filecenter-view';
type CenterLayout = 'list' | 'icons';

function readLayout(): CenterLayout {
  try {
    return localStorage.getItem(VIEW_KEY) === 'icons' ? 'icons' : 'list';
  } catch {
    return 'list';
  }
}

const metaOf = (entry: CenterEntry): string => {
  if (entry.kind !== 'file') {
    return entry.count === 0 ? 'Empty folder' : `${entry.count} document${entry.count === 1 ? '' : 's'}`;
  }
  // the document's own date (frontmatter) beats the vault mtime,
  // which in the web demo is just the seed date
  const docDate = entry.page?.properties.date ?? entry.page?.extra.date;
  if (typeof docDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(docDate)) return fmtDate(docDate);
  const at = entry.page?.updatedAt;
  if (!at) return 'Document';
  const d = new Date(at);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return fmtDate(iso);
};

export interface ExhibitImportJobResult {
  imported: number;
  failures: ExhibitFailure[];
}

export function FileCenter({
  tree,
  target,
  openId,
  onNavigate,
  onOpenDoc,
  onImportJob,
  onMoveExhibits,
}: {
  tree: FileNode[];
  target: CenterTarget;
  openId: string | null;
  onNavigate: (target: CenterTarget) => void;
  onOpenDoc: (page: PageMeta) => void;
  /** import one picked folder / file batch into targetFolderId (null = shell default, Evidence) */
  onImportJob?: (
    label: string,
    files: PickedExhibit[],
    preserveStructure: boolean,
    targetFolderId: string | null,
  ) => Promise<ExhibitImportJobResult>;
  /** move exhibits (batch) into a folder; failures are listed, not fatal */
  onMoveExhibits?: (
    ids: string[],
    targetFolderId: string | null,
  ) => Promise<{ moved: number; failures: Array<{ title: string; reason: string }> }>;
}) {
  const [layout, setLayout] = useState<CenterLayout>(readLayout);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveTarget, setMoveTarget] = useState<string>('');
  const [preserve, setPreserve] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [importStatus, setImportStatus] = useState<{
    running: boolean;
    done: number;
    total: number;
    label: string;
    imported: number;
    failures: ExhibitFailure[];
    message: string;
  } | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const folderOptions: Array<{ id: string; label: string }> = [];
  const collectFolders = (nodes: FileNode[], prefix: string) => {
    for (const node of nodes) {
      if (!node.folder) continue;
      const label = prefix ? `${prefix} / ${displayTitle(node.page)}` : displayTitle(node.page);
      folderOptions.push({ id: node.page.id, label });
      collectFolders(node.children, label);
    }
  };
  collectFolders(tree, '');

  const enqueue = (jobs: Array<{ label: string; files: PickedExhibit[]; targetFolderId: string | null }>) => {
    if (!onImportJob || jobs.length === 0) return;
    const preserveNow = preserve;
    queueRef.current = queueRef.current.then(async () => {
      setImportStatus({ running: true, done: 0, total: jobs.length, label: jobs[0]!.label, imported: 0, failures: [], message: '' });
      const result = await runImportQueue(
        jobs.map((job) => ({
          label: job.label,
          bytes: job.files.reduce((sum, item) => sum + item.file.size, 0),
          run: () => onImportJob(job.label, job.files, preserveNow, job.targetFolderId),
        })),
        (done, total, label) =>
          setImportStatus((prev) => (prev ? { ...prev, done, total, label } : prev)),
      );
      setImportStatus({
        running: false,
        done: jobs.length,
        total: jobs.length,
        label: '',
        imported: result.imported,
        failures: result.failures,
        message: `Imported ${result.imported} exhibit${result.imported === 1 ? '' : 's'}${result.failures.length ? ` · ${result.failures.length} not imported (listed below)` : ''}`,
      });
    });
  };

  const pickedFrom = (files: FileList | File[]): PickedExhibit[] =>
    Array.from(files).map((file) => ({
      file,
      path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    }));

  const collectDropped = async (dt: DataTransfer): Promise<Array<{ label: string; files: PickedExhibit[] }>> => {
    interface EntryLike {
      isFile: boolean;
      isDirectory: boolean;
      name: string;
      fullPath?: string;
      file?: (cb: (f: File) => void, err?: () => void) => void;
      createReader?: () => { readEntries: (cb: (e: EntryLike[]) => void, err?: () => void) => void };
    }
    const walk = async (entry: EntryLike, out: PickedExhibit[]): Promise<void> => {
      if (entry.isFile && entry.file) {
        const file = await new Promise<File | null>((resolve) => entry.file!(resolve, () => resolve(null)));
        if (file) out.push({ file, path: (entry.fullPath ?? `/${entry.name}`).replace(/^\//, '') });
      } else if (entry.isDirectory && entry.createReader) {
        const reader = entry.createReader();
        for (;;) {
          const batch = await new Promise<EntryLike[]>((resolve) =>
            reader.readEntries(resolve, () => resolve([])),
          );
          if (batch.length === 0) break;
          for (const child of batch) await walk(child, out);
        }
      }
    };
    const jobs: Array<{ label: string; files: PickedExhibit[] }> = [];
    const items = Array.from(dt.items ?? []);
    const entries = items
      .map(
        (item) =>
          (item as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.() as
            | EntryLike
            | null
            | undefined,
      )
      .filter((e): e is EntryLike => !!e);
    if (entries.length) {
      // each dropped folder is its own queued job; loose files batch together
      const loose: PickedExhibit[] = [];
      for (const entry of entries) {
        if (entry.isDirectory) {
          const files: PickedExhibit[] = [];
          await walk(entry, files);
          if (files.length) jobs.push({ label: entry.name, files });
        } else {
          await walk(entry, loose);
        }
      }
      if (loose.length) jobs.push({ label: loose.length === 1 ? loose[0]!.file.name : `${loose.length} files`, files: loose });
      return jobs;
    }
    const files = pickedFrom(dt.files);
    return files.length ? [{ label: files.length === 1 ? files[0]!.file.name : `${files.length} files`, files }] : [];
  };

  const moveSelected = async (ids: string[], targetFolderId: string | null) => {
    if (!onMoveExhibits || ids.length === 0) return;
    const result = await onMoveExhibits(ids, targetFolderId);
    setSelected(new Set());
    setImportStatus({
      running: false, done: 0, total: 0, label: '', imported: 0,
      failures: result.failures.map((f) => ({ path: f.title, reason: f.reason })),
      message: `Moved ${result.moved} exhibit${result.moved === 1 ? '' : 's'}${result.failures.length ? ` · ${result.failures.length} could not move (listed below)` : ''}`,
    });
  };

  const dropOnFolder = async (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (isFileDrag(e.dataTransfer)) {
      const dragId = readDragPayload(e.dataTransfer);
      if (dragId) await moveSelected(selected.has(dragId) && selected.size > 1 ? [...selected] : [dragId], targetFolderId);
      return;
    }
    const jobs = await collectDropped(e.dataTransfer);
    enqueue(jobs.map((job) => ({ ...job, targetFolderId })));
  };

  const view = resolveCenter(tree, target);
  const setAndStore = (next: CenterLayout) => {
    setLayout(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // session-only
    }
  };
  const activate = (entry: CenterEntry) => {
    if (entry.target) onNavigate(entry.target);
    else if (entry.page) onOpenDoc(entry.page);
  };
  const bodyKey = `${target.folderId ?? 'root'}/${target.groupId ?? ''}/${layout}`;

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const entryDragProps = (entry: CenterEntry) =>
    entry.page
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => setDragPayload(e.dataTransfer, entry.page!.id, entry.title),
          onDragOver: (e: React.DragEvent) => {
            if (entry.kind !== 'file') e.preventDefault();
          },
          onDrop: (e: React.DragEvent) => {
            if (entry.kind !== 'file') void dropOnFolder(e, entry.page!.id);
          },
        }
      : {};

  const selectBox = (entry: CenterEntry) =>
    entry.page && onMoveExhibits ? (
      <input
        type="checkbox"
        className="fc-select"
        aria-label={`Select ${entry.title} to move`}
        checked={selected.has(entry.page.id)}
        onClick={(e) => e.stopPropagation()}
        onChange={() => toggleSelected(entry.page!.id)}
      />
    ) : null;

  return (
    <section
      className={`fc-root${dragOver ? ' is-dragover' : ''}`}
      aria-label={`File centre — ${view.title}`}
      onDragOver={(e) => {
        if (!isFileDrag(e.dataTransfer)) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!isFileDrag(e.dataTransfer)) void dropOnFolder(e, target.folderId);
      }}
    >
      <nav className="fc-crumbs" aria-label="Folder path">
        {view.crumbs.map((crumb, i) => (
          <span key={`${crumb.label}-${i}`} className="fc-crumb-wrap">
            {i > 0 && <ChevronRight size={13} aria-hidden />}
            <button
              className="fc-crumb"
              aria-current={i === view.crumbs.length - 1 ? 'page' : undefined}
              onClick={() => onNavigate(crumb.target)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => void dropOnFolder(e, crumb.target.folderId)}
            >
              {crumb.label}
            </button>
          </span>
        ))}
      </nav>
      <div className="fc-head">
        <div className="fc-head-text">
          <h1>{view.title}</h1>
          <p className="fc-meta">
            {view.total} document{view.total === 1 ? '' : 's'}
            {view.folderPage && (
              <>
                {' · '}
                <button className="fc-note-link" onClick={() => onOpenDoc(view.folderPage!)}>
                  Open folder note
                </button>
              </>
            )}
          </p>
        </div>
        <div className="fc-view-toggle" role="group" aria-label="File centre view">
          <button
            aria-label="List view"
            title="List view"
            aria-pressed={layout === 'list'}
            className={layout === 'list' ? 'on' : ''}
            onClick={() => setAndStore('list')}
          >
            <List size={15} aria-hidden />
          </button>
          <button
            aria-label="Icon view"
            title="Icon view"
            aria-pressed={layout === 'icons'}
            className={layout === 'icons' ? 'on' : ''}
            onClick={() => setAndStore('icons')}
          >
            <LayoutGrid size={15} aria-hidden />
          </button>
        </div>
      </div>
      {onImportJob && (
        <div className="fc-import">
          <div className="fc-import-row">
            <button className="fc-import-btn" onClick={() => fileInputRef.current?.click()}>
              <Upload size={14} aria-hidden /> Add exhibits
            </button>
            <button className="fc-import-btn" onClick={() => folderInputRef.current?.click()}>
              <FolderUp size={14} aria-hidden /> Add folder
            </button>
            <label className="fc-import-check">
              <input type="checkbox" checked={preserve} onChange={(e) => setPreserve(e.target.checked)} />
              Keep folder structure
            </label>
            <span className="fc-import-hint">or drop files / several folders here — each folder imports as its own queued job</span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-label="Add exhibit files"
            onChange={(e) => {
              const files = pickedFrom(e.target.files ?? []);
              e.target.value = '';
              if (files.length)
                enqueue([{ label: files.length === 1 ? files[0]!.file.name : `${files.length} files`, files, targetFolderId: target.folderId }]);
            }}
          />
          <input
            ref={(el) => {
              folderInputRef.current = el;
              el?.setAttribute('webkitdirectory', '');
            }}
            type="file"
            multiple
            hidden
            aria-label="Add exhibit folder"
            onChange={(e) => {
              const files = pickedFrom(e.target.files ?? []);
              e.target.value = '';
              if (files.length) {
                const label = files[0]!.path.split('/')[0] || 'Folder';
                enqueue([{ label, files, targetFolderId: target.folderId }]);
              }
            }}
          />
          <details className="fc-formats">
            <summary>Supported formats</summary>
            <ul>
              {EXHIBIT_FORMAT_GROUPS.map((group) => (
                <li key={group.label}>
                  <strong>{group.label}</strong> ({group.extensions.map((e) => `.${e}`).join(' ')}) — {group.handling}
                </li>
              ))}
              <li>Any other file dropped here is stored as a download-only exhibit. Imports stay on this machine.</li>
            </ul>
          </details>
          {importStatus && (
            <div className="fc-import-status" role="status">
              {importStatus.running ? (
                <>
                  <span>
                    Importing {importStatus.label} — {importStatus.done}/{importStatus.total} jobs done
                  </span>
                  <progress value={importStatus.done} max={Math.max(1, importStatus.total)} />
                </>
              ) : (
                <span>{importStatus.message}</span>
              )}
              {importStatus.failures.length > 0 && (
                <ul className="fc-import-failures">
                  {importStatus.failures.map((failure, i) => (
                    <li key={i}>
                      {failure.path} — {failure.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      {onMoveExhibits && selected.size > 0 && (
        <div className="fc-move-bar" role="group" aria-label="Move selected exhibits">
          <span>
            {selected.size} selected
          </span>
          <select
            aria-label="Move selected to folder"
            value={moveTarget}
            onChange={(e) => setMoveTarget(e.target.value)}
          >
            <option value="">Move to…</option>
            <option value="__root">Vault root</option>
            {folderOptions.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.label}
              </option>
            ))}
          </select>
          <button
            className="fc-import-btn"
            disabled={!moveTarget}
            onClick={() => void moveSelected([...selected], moveTarget === '__root' ? null : moveTarget)}
          >
            Move
          </button>
          <button className="fc-note-link" onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
          <span className="fc-import-hint">or drag onto a folder</span>
        </div>
      )}
      {view.entries.length === 0 ? (
        <p className="fc-empty" key={bodyKey}>
          Nothing here yet — add exhibits above, or drop files and folders here.
        </p>
      ) : layout === 'list' ? (
        <div className="fc-list" key={bodyKey}>
          {view.entries.map((entry, i) => (
            <div key={entry.id} className="fc-row-wrap" {...entryDragProps(entry)}>
              {selectBox(entry)}
              <button
                className={`fc-row${entry.kind !== 'file' ? ' is-folder' : ''}${entry.page && entry.page.id === openId ? ' on' : ''}`}
                style={{ animationDelay: `${Math.min(i, 14) * 22}ms` }}
                title={entry.ref ? `${entry.ref} ${entry.title}` : entry.title}
                onClick={() => activate(entry)}
              >
                <span className="fc-row-art">
                  {entry.kind === 'file' ? <DocArt size={34} kind={entryKind(entry)} /> : <FolderArt size={42} />}
                </span>
                <span className="fc-ref">{entry.ref ?? ''}</span>
                <span className="fc-row-title">{entry.title}</span>
                <span className="fc-row-meta">{metaOf(entry)}</span>
                {entry.kind !== 'file' && <ChevronRight size={15} aria-hidden className="fc-row-go" />}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="fc-grid" key={bodyKey}>
          {view.entries.map((entry, i) => (
            <div key={entry.id} className="fc-tile-wrap" {...entryDragProps(entry)}>
              {selectBox(entry)}
              <button
                className={`fc-tile${entry.page && entry.page.id === openId ? ' on' : ''}`}
                style={{ animationDelay: `${Math.min(i, 14) * 22}ms` }}
                title={entry.ref ? `${entry.ref} ${entry.title}` : entry.title}
                onClick={() => activate(entry)}
              >
                <span className="fc-tile-art">
                  {entry.kind === 'file' ? <DocArt size={80} kind={entryKind(entry)} /> : <FolderArt size={96} />}
                </span>
                {entry.ref && <span className="fc-tile-ref">{entry.ref}</span>}
                <span className="fc-tile-title">{entry.title}</span>
                <span className="fc-tile-meta">{metaOf(entry)}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
