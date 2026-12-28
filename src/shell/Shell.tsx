import {
  CalendarClock,
  Download,
  ListOrdered,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Minus,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  LayoutDashboard,
  Lock,
  Plus,
  FolderTree,
  SaveAll,
  Lightbulb,
  PanelRight,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { createPortal } from 'react-dom';
import { DocRibbon } from './DocRibbon';
import type { DocRibbonMode } from './DocRibbon';
import { buildCrossRefIndex, referencedBy } from './crossRef';
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, PropValue, WorkspaceState } from '../core/model';
import { getSession, getState, run, useSaveStatus, useWorkspace } from '../app/workspace';
import { commitEditors, pageEditor } from '../app/editor/commits';
import { newId, saveFile } from '../app/platform/files';
import { recordedCopy } from '../app/platform/recordedSave';
import { useVaultName } from '../app/platform/vault';
import { aiModeKey, demoClockKey, legacyVaultScope, readAiModeFor, readDemoClockFor, vaultScope } from './vaultSettings';
import {
  REAL_TODAY,
  SCREENS,
  FOLDER_MARK,
  canvasPages,
  checkNewName,
  fileTree,
  daysUntil,
  demoToday,
  docText,
  fmtDate,
  isOriginalEvidenceDoc,
  naturalTitle,
  stripDatePrefix,
  livePages,
  nextMilestone,
  optionsOf,
  overdue,
  pageByTitle,
  propLabel,
  rowsOfTitle,
  trashConcealed,
  trashRowLabel,
  trashedRoots,
} from './data';
import type { FileNode, Screen } from './data';
import { disclosureLogForSession, disclosureMarkdown, editPropSummary, exportGate, recordedExport, summaryForLog } from './disclosure';
import { safeFileName } from '../core/vault/paths';
import { isSubmitEnter } from './ime';
import type { DisclosureActor, DisclosureEntry } from './disclosure';
import { askAi, downgradedClassificationFields, effectiveLevel, providerLocalityLabel, readAiConfig, vaultIsSynthetic } from './ai';
import { CROSS_TAB_CHANNEL, crossTabWarning, makeTabMessage } from './crossTab';
import type { AiMode, AskResult } from './ai';
import { RightPanelTabs } from './rightpanel';
import type { RpQuote } from './rightpanel';
import { AaPopover, FocusHint, FocusToggle, SettingsPanel, useAppearance, useFocusMode } from './SettingsPanel';
import { docZoomPercent, fontSizeForDocZoom, pinchZoomFontSize, selectSkinPreset } from './appearance';
import { desktop } from '../app/platform/desktop';
import { CanvasTabs, CanvasEmptyGuide, addCardToCanvas, emptyCanvasDoc, nextCanvasTitle } from './canvasTabs';
import {
  DotNav,
  canvasSummary,
  chronologySummary,
  disclosureSummary,
  filesSummary,
  timetableSummary,
} from './dotnav';
import type { DotItem } from './dotnav';
import { canvasFromDoc } from '../core/canvas';
import { acceptAllRevisions, acceptRevision, applyPlainTextChangeToDoc, authorLabel, parseRevisions, rejectAllRevisions, rejectRevision } from './trackchanges';
import { anchorSpecs, headingJumpIndex, outlineHeadings, stackMarginTops, wordCount } from './inlineRevision';
import { applyRevisionDecision, applyTypingToState, revisionResolveConflict } from './typingRevision';
import { planAiSuggestion } from './suggestRevision';
import type { RevisionEvent } from './trackchanges';
import { REVISIONS_FILE, RevisionStore } from './revisionStore';
import type { DocRevisionState } from './revisionStore';
import { FileContextMenu, EvidenceBadge } from './FileContextMenu';
import { fileMenuItems, canDrop, checkRename, evidenceRef, matchesEvidenceQuery, planBatchMove, stripEvidenceRef } from './fileops';
import { AiModeSwitch, SaveStatusIcon, SyntheticCapsule } from './controls';
import { readSession, writeSession, decideRestore } from './session';
import { deriveThreeQuestions } from './threeQuestions';
import { ChronologyView, TimetableView, useCaseWorkTime } from './ChronoTimetable';
import { WhoopMark } from './logo';
import './skins.css';
import './shell.css';
import './polish-tokens.css';
import './polish-layout.css';
import './polish-nav.css';
import './writing.css';
import { Collapse, FileCenter, ROOT_TARGET, evidenceGroups } from './filecenter';
import { MAX_EXHIBIT_FILE_BYTES, planExhibitImport } from './exhibitImport';
import type { ExhibitFailure, PickedExhibit } from './exhibitImport';
import { remapFileIds } from '../core/doc';
import { MAX_IMPORT_TOTAL_BYTES, takeWithinBudget } from '../core/importer';
import type { CenterTarget } from './filecenter';
import {
  COLLAPSED_RAIL_WIDTH,
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  RIGHT_DEFAULT_WIDTH,
  RIGHT_MAX_WIDTH,
  RIGHT_MIN_WIDTH,
  clampSidebarWidth,
  effectiveRailCollapsed,
  gridColumns,
  layoutMode,
  leftRailOverlay,
  rightRailOverlay,
  sidebarResizeBounds,
} from './shellLayout';
import type { ResizeBounds } from './shellLayout';

// engine components, reused as-is: canvas drag/layout save and the page
// editor both write back through page.setDoc into the vault files
const CanvasView = lazy(() =>
  import('../app/components/CanvasView').then((m) => ({ default: m.CanvasView })),
);
const PageEditor = lazy(() => import('../app/editor/PageEditor').then((m) => ({ default: m.PageEditor })));

const RAIL_WIDTH_KEY = 'whoop-rail-width-v2';
const RIGHT_WIDTH_KEY = 'whoop-right-width';
const RAIL_COLLAPSED_KEY = 'whoop-rail-collapsed';
const CHAT_KEY = 'whoop-chat';
const EXPANDED_KEY = 'whoop-files-expanded';
const SECTIONS_KEY = 'whoop-rail-sections';

const NAV_ICONS: Record<string, typeof Sparkles> = {
  insight: Sparkles,
  chronology: ListOrdered,
  canvas: Network,
  timetable: CalendarClock,
  disclosure: ScrollText,
};

// default 376: the longest evidence name fits whole at 12.5px with its
// badge; narrower drags ellipsize with a tooltip instead of clipping
function readRailWidth(): number {
  try {
    const v = Number(localStorage.getItem(RAIL_WIDTH_KEY));
    return Number.isFinite(v) && v >= RAIL_MIN_WIDTH && v <= RAIL_MAX_WIDTH
      ? Math.round(v)
      : RAIL_DEFAULT_WIDTH;
  } catch {
    return RAIL_DEFAULT_WIDTH;
  }
}
function readRightWidth(): number {
  try {
    const v = Number(localStorage.getItem(RIGHT_WIDTH_KEY));
    return Number.isFinite(v) && v >= RIGHT_MIN_WIDTH && v <= RIGHT_MAX_WIDTH
      ? Math.round(v)
      : RIGHT_DEFAULT_WIDTH;
  } catch {
    return RIGHT_DEFAULT_WIDTH;
  }
}
// breakpoints live in shellLayout.ts (Lane E frame); B visual classes
// is-narrow/is-compact derive from that mode, not a second source

export interface ChatMessage {
  role: 'user' | 'ai';
  text: string;
  result?: AskResult;
}

function readChat(): ChatMessage[] {
  // AI answers and questions are case content: they are not persisted to
  // localStorage. Clear any legacy plaintext copy and start in-memory.
  try {
    localStorage.removeItem(CHAT_KEY);
  } catch {
    // storage unavailable: nothing to clear
  }
  return [];
}

// top-level (not nested in Shell) so a workspace update after a save does
// not remount the canvas/editor and drop viewport or focus
function CanvasScreen({
  suggestion,
  state,
  unreadable,
  boardId,
  onBoardChange,
  onSave,
  onOpenPage,
  onCreate,
  onRename,
  onAddCard,
  readOnly = false,
}: {
  suggestion?: React.ReactNode;
  state: WorkspaceState;
  unreadable: ReadonlySet<string>;
  boardId: string | null;
  onBoardChange: (id: string | null) => void;
  onSave: (title: string) => void;
  onOpenPage: (id: string) => void;
  onCreate: (title: string) => string | null;
  onRename: (id: string, title: string) => void;
  onAddCard: (boardId: string) => void;
  readOnly?: boolean;
}) {
  const boards = canvasPages(state);
  const activeId = boardId;
  const setActiveId = onBoardChange;
  const active = boards.find((b) => b.id === activeId) ?? boards[0];
  // 1352 P1: a locked board's chrome must not leak its card count
  // or offer Add card (CanvasView already self-guards the cards;
  // the title stays, it is in the shell navigation either way)
  const cardCount = (id: string) =>
    unreadable.has(id) ? undefined : canvasFromDoc(state.docs[id]).nodes.length;
  const activeLocked = active ? unreadable.has(active.id) : false;
  return (
    <section className="whoop-canvas-screen">
      <div className="whoop-canvas-head">
        <h1>Canvas{active ? <span className="whoop-muted whoop-board-name"> {displayTitle(active)}</span> : null}</h1>
        {active && !activeLocked && !readOnly && (
          <button
            className="whoop-add-entry"
            aria-label="Add card to canvas"
            title="Add a card by hand — no AI involved"
            onClick={() => onAddCard(active.id)}
          >
            <Plus size={14} aria-hidden /> Add card
          </button>
        )}
      </div>
      {suggestion}
      <CanvasTabs
        canvases={boards.map((b) => ({ id: b.id, title: displayTitle(b), cardCount: cardCount(b.id) }))}
        activeId={active?.id ?? null}
        readOnly={readOnly}
        onSelect={setActiveId}
        onCreate={(title) => { const id = onCreate(nextCanvasTitle(boards.map((b) => displayTitle(b)), title)); if (id) setActiveId(id); }}
        onRename={onRename}
      />
      {active ? (
        <div className="whoop-canvas-frame" key={active.id} style={{ position: 'relative' }}>
          <Suspense fallback={<div className="whoop-muted">Loading canvas…</div>}>
            <CanvasView pageId={active.id} doc={state.docs[active.id]} editable={!readOnly}
              minInitialZoom={0.65}
              onSave={() => onSave(displayTitle(active))} onOpenPage={onOpenPage} />
          </Suspense>
          {!readOnly && !activeLocked && cardCount(active.id) === 0 && <CanvasEmptyGuide overlay onAddNote={() => onAddCard(active.id)} />}
        </div>
      ) : <p className="whoop-muted">No canvases yet — create one to spread the case out.</p>}
    </section>
  );
}

function DocScreen({
  page,
  doc,
  backlinks,
  onOpen,
  onCommit,
  onEditorReady,
  readOnly = false,
}: {
  page: PageMeta;
  doc: DocNode | undefined;
  backlinks: { id: string; title: string; contexts: string[] }[];
  onOpen: (id: string) => void;
  onCommit: (prev: DocNode, next: DocNode) => void;
  onEditorReady?: (editor: Editor) => void;
  readOnly?: boolean;
}) {
  const firstHeading = doc?.content?.find((n) => n.type === 'heading');
  const props = Object.entries(page.properties ?? {}).filter(
    ([, v]) => v !== null && v !== undefined && String(v) !== '',
  );
  return (
    <article className="whoop-doc">
      {/* the editor carries the document's own heading; the shell title is
          a small breadcrumb, not a second headline */}
      {firstHeading ? <div className="whoop-doc-crumb">{displayTitle(page)}</div> : <h1>{displayTitle(page)}</h1>}
      {props.length > 0 && (
        <details className="whoop-properties">
          <summary>Properties</summary>
          {props.map(([k, v]) => (
            <div key={k} className="whoop-prop-row">
              <span className="whoop-muted">{k}</span> {Array.isArray(v) ? v.join(', ') : String(v)}
            </div>
          ))}
        </details>
      )}
      <div className="whoop-editor">
        <Suspense fallback={<pre>{docText(doc) || '(empty)'}</pre>}>
          <PageEditor
            pageId={page.id}
            doc={doc ?? { type: 'doc', content: [{ type: 'paragraph' }] }}
            editable={!readOnly}
            find={null}
            onExitTop={() => {}}
            onDirty={() => {}}
            onReady={onEditorReady}
            onOpenPage={(id) => onOpen(id)}
            onCommit={onCommit}
          />
        </Suspense>
      </div>
      {backlinks.length > 0 && (
        <details className="whoop-backlinks">
          <summary>Linked from · {backlinks.length}</summary>
          {backlinks.map((b) => (
            <div key={b.id} className="whoop-backlink">
              <button className="whoop-link" onClick={() => onOpen(b.id)}>
                {b.title}
              </button>
              {b.contexts[0] && <span className="whoop-muted"> — {b.contexts[0]}</span>}
            </div>
          ))}
        </details>
      )}
    </article>
  );
}

// date shown tribunal-style (14 Feb 2025); click to edit with the native
// picker, so the stored ISO value never changes format
function DateCell({
  value,
  label,
  onChange,
  readOnly = false,
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  if (readOnly) return <span className="whoop-date-label">{fmtDate(value)}</span>;
  if (editing)
    return (
      <input
        className="whoop-date"
        type="date"
        autoFocus
        aria-label={label}
        value={value}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value);
          setEditing(false);
        }}
        onBlur={() => setEditing(false)}
      />
    );
  return (
    <button className="whoop-link whoop-date-label" title="Click to change date" aria-label={`${label}: ${fmtDate(value)}`} onClick={() => setEditing(true)}>
      {fmtDate(value)}
    </button>
  );
}

// Word-style tracked changes for the open document. AI attribution
// suggestions land as revisions (never silent edits). Accepting applies
// the phrase replacement to the *current* vault document through
// revisionApply (structure preserved, stale targets refused) — never a
// whole-document rebuild from this component's snapshot (GLM P1-8).
const REVISION_CANDIDATES: { from: string; to: string }[] = [
  { from: 'Vostrel requested', to: 'An email purporting to be from Vostrel requested' },
  { from: 'payment-diversion dispute', to: 'alleged payment-diversion dispute' },
];
function DocRevisions({ page, text, headings, synthetic, readOnly = false, outlineOpen = false, fontSize, onFontSize, onEvent, onResolveText, registerTyping, onDowngrade }: {
  page: PageMeta; text: string;
  /** reading size (Aa font size): status-bar −/%/+ zoom, 18px = 100% */
  fontSize: number;
  onFontSize: (fontSize: number) => void;
  /** Word navigation pane / Obsidian outline: document headings */
  headings: { level: number; text: string }[];
  /** synthetic vault: status bar says so on the doc screen too
   *  (the sidebar label is folded away here; storyboard seg 1/5) */
  synthetic?: boolean;
  readOnly?: boolean;
  /** Word Navigation / Outline pane visibility toggled from DocRibbon */
  outlineOpen?: boolean;
  /** disclosure line: real revision kind + ids suffix only (no title,
   *  no deleted wording — the call site gates the title by level) */
  onEvent: (kind: string, idsSuffix: string, actor: DisclosureActor) => void;
  /** Make the vault document read `targetPlain` (accept: final text,
   *  reject: original text) behind the disclosure gate; no-op when it
   *  already does. Logs revision.accepted/rejected only on success. */
  onResolveText: (
    targetPlain: string,
    kind: string,
    idsSuffix: string,
    // S8: true when the live vault text moved under the pending
    // revision (typing/external edit) — resolve must conflict,
    // never write the decided text over it
    conflict: (currentPlain: string) => boolean,
  ) => Promise<{ status: string; reason?: string }>;
  /** demo-closure: editor commits (prev/next plain text) land here so
   *  typing becomes a tracked user revision while Track is on */
  registerTyping: (handler: ((prev: string, next: string) => void) | null) => void;
  /** policy 1: explicit manual downgrade of a quarantined import claim */
  onDowngrade: (claim: string) => void;
}) {
  // Pending revisions are persisted per document in the vault meta
  // sidecar (revisionStore.ts): switching away, refreshing or closing
  // the tab keeps them, and key={open.id} at the call site plus the
  // keyed store make cross-document carry-over impossible (P0-1/P0-2).
  const store = useMemo(
    () =>
      new RevisionStore({
        read: () => getSession().readMeta(REVISIONS_FILE),
        write: (next) => getSession().writeMeta(REVISIONS_FILE, next),
      }),
    [],
  );
  const [state, setState] = useState<DocRevisionState | null>(null);
  const [notice, setNotice] = useState('');
  const resolving = useRef(false);
  const [resolvingUi, setResolvingUi] = useState(false);
  const suggesting = useRef(false);
  // the suggest guard holds until the persisted state actually lands,
  // so a same-tick double-click cannot create two revisions
  useEffect(() => {
    suggesting.current = false;
  }, [state]);
  useEffect(() => {
    let live = true;
    store
      .load(page.id)
      .then((loaded) => {
        if (live) setState(loaded);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setState({ marked: null, pending: null, tracking: true });
        setNotice(
          `Pending revisions could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return () => {
      live = false;
    };
    // page.id is stable for this mount (key={open.id})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  // typing revisions: handler reads the latest state through a ref so
  // the editor commit path never captures a stale pending/tracking
  const stateRef = useRef<DocRevisionState | null>(null);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const persist = (next: DocRevisionState) => {
    // keep the ref at the latest known state synchronously: setState
    // only lands on the next render, and a flush/typing commit in the
    // same tick must not judge against the pre-persist snapshot
    stateRef.current = next;
    setState(next);
    void store.save(page.id, next).catch((error: unknown) => {
      setNotice(
        `Revision state could not be saved: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };
  const logEvent = (event: RevisionEvent) => {
    // wave8: ids only — the call site adds the title through the
    // level-aware logSummary gate, never raw into the exported log
    const ids = event.revisionIds.length ? ` [${event.revisionIds.join(', ')}]` : '';
    onEvent(event.kind, ids, event.actor);
  };
  useEffect(() => {
    registerTyping((prev, next) => {
      const current = stateRef.current;
      if (!current || resolving.current) return;
      const out = applyTypingToState(current, prev, next, {
        author: 'You',
        ts: new Date().toISOString(),
        baseVersion: page.updatedAt,
      });
      if (out.state !== current) {
        stateRef.current = out.state;
        persist(out.state);
        if (out.event) logEvent(out.event);
      }
    });
    return () => registerTyping(null);
    // persist/logEvent are stable enough for this mount (key={open.id})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registerTyping]);
  const current = state?.marked ?? text;
  const suggest = () => {
    if (!state || suggesting.current || resolving.current) return;
    suggesting.current = true;
    // wave9 + definite-1: flush uncommitted keystrokes first, then
    // judge pending/cleanBase/baseHash on the state re-read after the
    // flush (stateRef) — the flush itself can create or clear a
    // typing pending, and the render-closure `state` is stale by then
    // planAiSuggestion reports its failure stage in the outcome, so
    // a planning/read error is never blamed on the editor flush
    const outcome = planAiSuggestion({
      state,
      // patrol 1652 (S8 P2): the candidates are hardcoded Aldermere
      // demo wording — in a real vault they must not pose as an AI
      // check (or fire on a coincidental phrase)
      candidates: synthetic ? REVISION_CANDIDATES : [],
      flush: commitEditors,
      readState: () => stateRef.current,
      readDocText: () => docText(getState().docs[page.id]),
      baseVersion: page.updatedAt,
      ts: new Date().toISOString(),
    });
    if (outcome.kind === 'flush-failed') {
      suggesting.current = false;
      setNotice(`The editor could not be flushed, so no suggestion was made: ${outcome.message}`);
    } else if (outcome.kind === 'suggest-failed') {
      suggesting.current = false;
      setNotice(
        outcome.flushed
          ? `Your latest edits were saved, but no suggestion could be made: ${outcome.message}`
          : `No suggestion was made: ${outcome.message}`,
      );
    } else if (outcome.kind === 'state-unavailable') {
      suggesting.current = false;
      setNotice(
        outcome.flushed
          ? 'Revision state is still loading — try again in a moment. Your latest edits were saved first; no suggestion was made.'
          : 'Revision state is still loading — try again in a moment. No suggestion was made.',
      );
    } else if (outcome.kind === 'tracking-off') {
      suggesting.current = false;
      setNotice(
        outcome.flushed
          ? 'Track changes is off for this document — turn it on to receive AI revisions. Your latest edits were saved first; no AI revision was made.'
          : 'Track changes is off for this document — turn it on to receive AI revisions. Nothing was edited.',
      );
    } else if (outcome.kind === 'pending') {
      suggesting.current = false;
      // never silently overwrite an undecided revision (P1-1)
      setNotice('A revision is already pending — accept or reject it before asking for another.');
    } else if (outcome.kind === 'suggested') {
      persist(outcome.state);
      setNotice('');
      logEvent(outcome.event);
    } else {
      suggesting.current = false;
      setNotice('Nothing to suggest here — the attribution wording was not found.');
    }
  };
  const resolve = async (next: string, base: DocRevisionState, kind: string) => {
    const pending = base.pending;
    if (!pending || resolving.current) return;
    resolving.current = true;
    setResolvingUi(true);
    try {
      // demo-closure: one path for both origins. `next` is the decided
      // plain text (accept = final, reject = original). AI pending:
      // vault holds original, accept writes. User typing pending:
      // vault holds typed final, reject writes back. onResolveText
      // compares against the vault and writes only when different.
      // R1: target is the decided text verbatim — re-running plainText
      // on it re-reads literal {--draft--} wording as markup and
      // swallows/truncates it on write-back.
      const target = next;
      const ids = pending.revisionIds.length ? ` [${pending.revisionIds.join(', ')}]` : '';
      const result = await onResolveText(target, kind, ids, (currentPlain) =>
        revisionResolveConflict(base, currentPlain, target),
      );
      if (result.status === 'applied') {
        persist({ marked: null, pending: null, tracking: base.tracking });
        setNotice('');
      } else {
        // keep the pending revision persisted so the arbitrator can
        // retry or reject it; never drop it on a refused write-back.
        // base.marked (with markup) must be kept: `next` is the clean
        // accepted text, and storing it would fake acceptance in the
        // UI while pending blocks any further decision
        persist({ ...base });
        setNotice(result.reason ?? 'Revision was not applied. It remains pending.');
      }
    } finally {
      resolving.current = false;
      setResolvingUi(false);
    }
  };
  const importClaim = typeof page.extra?.importedClassificationClaim === 'string'
    ? page.extra.importedClassificationClaim
    : null;
  // habit surface (2026-12-20 23:59): revisions live where Word puts
  // them — the half present in the editor is underlined/struck in
  // place, the other half is a margin note anchored to its paragraph,
  // Accept/Reject happens in place. No list card, no second document.
  const revisions = useMemo(
    () => (state?.marked ? parseRevisions(state.marked) : []),
    [state],
  );
  const [openRev, setOpenRev] = useState<string | null>(null);
  const [tops, setTops] = useState<number[]>([]);
  const [selCount, setSelCount] = useState(0);
  const decide = (next: string, event: RevisionEvent | null) => {
    if (!event) return;
    // wave11: a decision is already applying — a second click must not
    // log a decision that never happens. Accept/reject are logged once
    // by the resolve path after the vault write lands (R1: decided-ness
    // judged by pending coverage, never by re-parsing decided text).
    if (!state || resolving.current) return;
    // patrol 1322 P2: flush uncommitted keystrokes BEFORE judging —
    // they coalesce into the pending revision, and deciding against
    // the pre-flush base made resolve report a false conflict. If
    // the flush moved the marked text, recompute the same decision
    // on the fresh text.
    commitEditors();
    const fresh = stateRef.current ?? state;
    let decidedNext = next;
    let decidedEvent = event;
    if (fresh.marked && fresh.marked !== state.marked) {
      const recomputed =
        event.kind === 'revision.accepted-all'
          ? acceptAllRevisions(fresh.marked)
          : event.kind === 'revision.rejected-all'
            ? rejectAllRevisions(fresh.marked)
            : event.kind === 'revision.accepted' && event.revisionIds[0]
              ? acceptRevision(fresh.marked, event.revisionIds[0])
              : event.kind === 'revision.rejected' && event.revisionIds[0]
                ? rejectRevision(fresh.marked, event.revisionIds[0])
                : null;
      if (recomputed?.event) {
        decidedNext = recomputed.text;
        decidedEvent = recomputed.event;
      }
    }
    const outcome = applyRevisionDecision(fresh, decidedNext, decidedEvent);
    if (outcome.action === 'resolve') void resolve(outcome.target, fresh, decidedEvent.kind);
    else if (outcome.action === 'persist') {
      logEvent(decidedEvent);
      persist(outcome.state);
    }
    setOpenRev(null);
  };
  const toggleTracking = () => {
    if (!state || resolvingUi) return;
    const tracking = !state.tracking;
    persist({ ...state, tracking });
    logEvent({
      kind: tracking ? 'revision.tracking-on' : 'revision.tracking-off',
      actor: 'user',
      summary: tracking
        ? 'Track changes turned on'
        : 'Track changes turned OFF — subsequent edits will not be shown as revisions',
      revisionIds: [],
      ts: new Date().toISOString(),
    });
  };
  // anchor layout (N1 fix 2026-12-21): specs carry the edited
  // occurrence ordinal derived from the marked text; the editor
  // draws them as ProseMirror decorations (in-editor ins/del), and
  // each margin note aligns to the decorated paragraph. No overlay
  // lines, no first-occurrence search, no DOM class mutation.
  useLayoutEffect(() => {
    let cancelled = false;
    const marked = state?.marked;
    const specs = marked
      ? revisions.flatMap((rev) => anchorSpecs(marked, rev, state?.pending?.origin ?? rev.source))
      : [];
    const measure = () => {
      if (cancelled) return;
      const wrap = document.querySelector('.whoop-doc-wrap');
      const margin = wrap?.querySelector('.whoop-margin');
      if (!wrap || !margin) return;
      // note tops are relative to the margin column, not the wrap
      // (the column's own margin-top offset every note by that much)
      const baseTop = margin.getBoundingClientRect().top;
      const rawTops: number[] = [];
      for (const rev of revisions) {
        const el = wrap.querySelector(`.whoop-rev[data-whoop-rev="${CSS.escape(rev.id)}"]`);
        const para = el?.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th');
        if (para) rawTops.push(para.getBoundingClientRect().top - baseTop);
        else rawTops.push(rawTops.length ? rawTops[rawTops.length - 1]! + 110 : 120);
      }
      const heights = [...margin.querySelectorAll<HTMLElement>('.whoop-margin-note')]
        .map((n) => n.offsetHeight || 92);
      // first note starts below the in-flow outline / accept-all row
      let floor = -Infinity;
      for (const el of margin.querySelectorAll(':scope > :not(.whoop-margin-note)')) {
        floor = Math.max(floor, el.getBoundingClientRect().bottom - baseTop + 12);
      }
      const stacked = stackMarginTops(rawTops, heights, 18, floor);
      setTops((prev) =>
        prev.length === stacked.length && prev.every((t, i) => Math.abs(t - stacked[i]!) < 1)
          ? prev
          : stacked,
      );
    };
    const apply = () => {
      const editor = pageEditor(page.id);
      if (!editor) return false;
      void import('../app/editor/revisionDecorations').then((m) => {
        if (cancelled) return;
        m.setRevisionAnchors(editor, specs);
        requestAnimationFrame(measure);
      });
      return true;
    };
    // N2: the editor is lazy; if sidecar state lands first, wait for
    // the editor subtree to mount instead of never laying out
    let mo: MutationObserver | null = null;
    if (!apply()) {
      const wrap = document.querySelector('.whoop-doc-wrap');
      if (wrap && typeof MutationObserver !== 'undefined') {
        mo = new MutationObserver(() => {
          if (apply()) mo?.disconnect();
        });
        mo.observe(wrap, { childList: true, subtree: true });
      }
    } else {
      measure();
    }
    window.addEventListener('resize', measure);
    // clicking the underlined/struck words opens the decision in place
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-whoop-rev]');
      const id = el?.getAttribute('data-whoop-rev');
      if (id) setOpenRev((prev) => (prev === id ? null : id));
    };
    const onKey = (e: KeyboardEvent) => {
      // patrol 1122: Esc cancelling IME composition (or already
      // handled) must not also close the popover — EditorMenus口径
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) setOpenRev(null);
    };
    window.addEventListener('keydown', onKey);
    const wrap = document.querySelector('.whoop-doc-wrap');
    wrap?.addEventListener('click', onClick as EventListener);
    return () => {
      cancelled = true;
      mo?.disconnect();
      window.removeEventListener('resize', measure);
      wrap?.removeEventListener('click', onClick as EventListener);
      window.removeEventListener('keydown', onKey);
    };
    // page.id is stable for this mount (key={open.id})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revisions, text, state?.marked, state?.pending?.origin, openRev]);
  // leaving the document clears its decorations; the next document's
  // editor starts clean and receives only its own specs
  useEffect(
    () => () => {
      const editor = pageEditor(page.id);
      if (editor) {
        void import('../app/editor/revisionDecorations').then((m) =>
          m.setRevisionAnchors(editor, []),
        );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection();
      const editor = document.querySelector('.whoop-doc-wrap .ProseMirror');
      if (!sel || sel.isCollapsed || !editor || sel.rangeCount === 0) {
        setSelCount(0);
        return;
      }
      // patrol 1712: clip the range to the editor — a selection
      // dragged into the margin notes counted their text too, and
      // could report more selected words than the document holds
      const range = sel.getRangeAt(0);
      if (!range.intersectsNode(editor)) {
        setSelCount(0);
        return;
      }
      const clipped = range.cloneRange();
      const bounds = document.createRange();
      bounds.selectNodeContents(editor);
      if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0)
        clipped.setStart(bounds.startContainer, bounds.startOffset);
      if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0)
        clipped.setEnd(bounds.endContainer, bounds.endOffset);
      setSelCount(wordCount(clipped.toString()));
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, []);
  const jumpHeading = (index: number) => {
    const heads = document.querySelectorAll(
      '.whoop-doc-wrap .ProseMirror h1,.whoop-doc-wrap .ProseMirror h2,.whoop-doc-wrap .ProseMirror h3,.whoop-doc-wrap .ProseMirror h4,.whoop-doc-wrap .ProseMirror h5,.whoop-doc-wrap .ProseMirror h6',
    );
    const at = headingJumpIndex([...heads].map((h) => h.textContent ?? ''), index);
    if (at >= 0) heads[at]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  return (
    <>
      <div className="whoop-margin">
        {outlineOpen && (
          <nav className="whoop-outline" aria-label="Document outline">
            <div className="whoop-outline-head">Navigation</div>
            {headings.length > 0 ? (
              headings.map((h, i) => (
                <button key={i} className="whoop-outline-item" style={{ paddingLeft: (h.level - 1) * 12 }}
                  onClick={() => jumpHeading(i)}>
                  {h.text}
                </button>
              ))
            ) : (
              <p className="whoop-outline-empty">No headings in this document.</p>
            )}
          </nav>
        )}
        {importClaim && (
          <p className="whoop-error" role="status">
            Imported file claimed {importClaim}; held at L3 until you downgrade it.{' '}
            <button className="whoop-link" onClick={() => onDowngrade(importClaim)}>
              Downgrade to {importClaim}
            </button>
          </p>
        )}
        {notice && <p className="whoop-error" role="alert">{notice}</p>}
        {revisions.length > 1 && (
          <div className="whoop-margin-all">
            <button className="whoop-decide whoop-decide-accept" disabled={resolvingUi}
              onClick={() => { const r = acceptAllRevisions(current); decide(r.text, r.event); }}>
              Accept all
            </button>
            <button className="whoop-decide whoop-decide-reject" disabled={resolvingUi}
              onClick={() => { const r = rejectAllRevisions(current); decide(r.text, r.event); }}>
              Reject all
            </button>
          </div>
        )}
        {revisions.map((rev, i) => (
          <div key={rev.id} className="whoop-margin-note" style={{ top: tops[i] ?? 120 }}>
            <button className="whoop-margin-meta" aria-expanded={openRev === rev.id}
              onClick={() => setOpenRev(openRev === rev.id ? null : rev.id)}>
              {authorLabel(rev.author)}
              {state?.pending?.origin === 'ai'
                ? ' · AI'
                : rev.source === 'ai'
                  ? ' · AI (unverified)'
                  : ''}
            </button>
            <div className="whoop-margin-body">
              {rev.deleted !== undefined && <del>{rev.deleted}</del>}
              {rev.deleted !== undefined && rev.inserted !== undefined && ' '}
              {rev.inserted !== undefined && <ins>{rev.inserted}</ins>}
            </div>
            {rev.note && <div className="whoop-margin-note-text">{rev.note}</div>}
            <div className="whoop-margin-actions">
              <button className="whoop-decide whoop-decide-accept" disabled={resolvingUi}
                aria-label={`Accept revision by ${authorLabel(rev.author)}`}
                onClick={() => { const r = acceptRevision(current, rev.id); decide(r.text, r.event); }}>
                Accept
              </button>
              <button className="whoop-decide whoop-decide-reject" disabled={resolvingUi}
                aria-label={`Reject revision by ${authorLabel(rev.author)}`}
                onClick={() => { const r = rejectRevision(current, rev.id); decide(r.text, r.event); }}>
                Reject
              </button>
            </div>
            {openRev === rev.id && (
              <div className="whoop-rev-pop" role="dialog" aria-label="Revision decision">
                <div className="whoop-margin-body">
                  {rev.deleted !== undefined && <del>{rev.deleted}</del>}
                  {rev.deleted !== undefined && rev.inserted !== undefined && ' → '}
                  {rev.inserted !== undefined && <ins>{rev.inserted}</ins>}
                </div>
                <div className="whoop-margin-actions">
                  <button className="whoop-decide whoop-decide-accept" disabled={resolvingUi}
                    onClick={() => { const r = acceptRevision(current, rev.id); decide(r.text, r.event); }}>
                    Accept
                  </button>
                  <button className="whoop-decide whoop-decide-reject" disabled={resolvingUi}
                    onClick={() => { const r = rejectRevision(current, rev.id); decide(r.text, r.event); }}>
                    Reject
                  </button>
                  <button className="whoop-decide" onClick={() => setOpenRev(null)}>Close</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="whoop-statusbar">
        <span>{selCount > 0 ? <>{selCount} of {wordCount(text)} words</> : <>{wordCount(text)} words</>}</span>
        {!readOnly && (
          <>
            <span aria-label={`${revisions.length} pending revisions`}>{revisions.length} pending</span>
            <button className="whoop-status-btn" role="switch" aria-checked={state?.tracking ?? true}
              aria-label="Track changes" disabled={!state || resolvingUi} onClick={toggleTracking}>
              Track changes {state?.tracking === false ? 'off' : 'on'}
            </button>
          </>
        )}
        <span className="whoop-top-spacer" />
        <span className="whoop-zoom-ctl" role="group" aria-label="Reading size">
          <button className="whoop-zoom-btn" aria-label="Reading size smaller"
            title="Reading size smaller (or Ctrl/⌘+scroll over the document)"
            onClick={() => onFontSize(fontSize - 1)}>
            <Minus size={13} aria-hidden />
          </button>
          <button className="whoop-zoom-pct" aria-label={`Reading size ${docZoomPercent(fontSize)} percent, reset to 100 percent`}
            title="Reset reading size to 100%"
            onClick={() => onFontSize(fontSizeForDocZoom(100))}>
            {docZoomPercent(fontSize)}%
          </button>
          <button className="whoop-zoom-btn" aria-label="Reading size larger"
            title="Reading size larger (or Ctrl/⌘+scroll over the document)"
            onClick={() => onFontSize(fontSize + 1)}>
            <Plus size={13} aria-hidden />
          </button>
        </span>
        {synthetic && <span>Synthetic demo</span>}
        {synthetic && !readOnly && (
          <button className="whoop-status-btn" onClick={suggest} disabled={!state}
            title="AI checks attribution wording and proposes a tracked revision">
            AI · Check attribution
          </button>
        )}
      </div>
    </>
  );
}

// Cmd+K: search titles and body text across the vault, Enter opens
function SearchOverlay({
  pages,
  onOpen,
  onClose,
}: {
  pages: { id: string; title: string; text: string }[];
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const q = query.trim().toLowerCase();
  const results = q
    ? pages
        .map((p) => ({
          ...p,
          // an exact exhibit number (C-10, c10) outranks any text match
          score:
            (matchesEvidenceQuery(p.title, query) ? 100 : 0) +
            (p.title.toLowerCase().includes(q) ? 2 : 0) +
            (p.text.toLowerCase().includes(q) ? 1 : 0),
        }))
        .filter((p) => p.score > 0)
        .sort((a, b) => b.score - a.score || naturalTitle(a.title, b.title))
        .slice(0, 12)
    : pages.slice(0, 12);
  return (
    <div className="whoop-search-backdrop" onClick={onClose}>
      <div className="whoop-search" role="dialog" aria-label="Search the vault" onClick={(e) => e.stopPropagation()}>
        <div className="whoop-search-box">
          <Search size={16} aria-hidden />
          <input
            autoFocus
            aria-label="Search the vault"
            placeholder="Search files and content…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              }
              if (isSubmitEnter(e) && results[active]) onOpen(results[active].id);
            }}
          />
        </div>
        <div className="whoop-search-results">
          {results.map((r, i) => (
            <button key={r.id} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => onOpen(r.id)}>
              <EvidenceBadge title={r.title} />
              <span>{stripEvidenceRef(r.title)}</span>
            </button>
          ))}
          {results.length === 0 && (
            <p className="whoop-muted">No matching files — try an exhibit number like C-10.</p>
          )}
        </div>
      </div>
    </div>
  );
}

// Suggestion bar: Today reminders derived from the vault, then
// ask-the-vault chat. Every answer shows its sources and where it came
// from (cloud demo / local Ollama / labelled retrieval fallback / blocked).
function SuggestionBar({
  screen,
  state,
  today,
  entries: _entries,
  chainOk: _chainOk,
  onAsk,
  onDismiss,
}: {
  screen: Screen;
  state: WorkspaceState;
  today: Date;
  entries: number;
  chainOk: boolean | null;
  onAsk: (question: string) => void;
  onDismiss: () => void;
}) {
  let text = '';
  let question = '';
  if (screen === 'chronology') {
    const parent = pageByTitle(state, 'Chronology');
    const rows = rowsOfTitle(state, 'Chronology');
    const disputed = rows.filter((r) => propLabel(r, parent, 'status') === 'Disputed').length;
    const toCheck = rows.filter((r) => propLabel(r, parent, 'status') === 'To check').length;
    text = `${disputed} disputed · ${toCheck} to check of ${rows.length} events`;
    question = 'Which chronology events are disputed, and what evidence supports each side?';
  } else if (screen === 'timetable') {
    const rows = rowsOfTitle(state, 'Timetable');
    const next = nextMilestone(rows, today);
    text = next
      ? `Next: ${stripDatePrefix(displayTitle(next))} in ${daysUntil(String(next.properties.due), today)} days`
      : 'No upcoming milestone';
    question = 'What must the tribunal prepare before the next timetable milestone?';
  } else if (screen === 'canvas') {
    text = 'Links from the vault · double-click a card to open';
    question = 'Which issues on the canvas have the weakest evidence links?';
  } else if (screen === 'disclosure') {
    text = 'What left this machine, and when — ask for a summary';
    question = 'Summarise every AI use recorded in the disclosure log.';
  }
  if (!text) return null;
  return (
    <div className="whoop-tip" role="note">
      <Lightbulb size={15} aria-hidden />
      <span className="whoop-tip-text" title={text}>
        <strong>AI suggestion</strong> · {text}
      </span>
      <button className="whoop-link whoop-tip-ask" onClick={() => onAsk(question)}>
        Ask AI
      </button>
      <button className="whoop-icon-btn" aria-label="Dismiss suggestion" title="Dismiss" onClick={onDismiss}>
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}

// connection levels L0 (public) to L3 (case material, never leaves the
// machine). Static, honest list: nothing here is connected yet except the
// AI capsule backends; no fake connect buttons.
export interface ShellProps {
  /**
   * Web judge demo only: read-only synthetic case, nothing stored in
   * the browser, no Reset, AI locked to the cloud-endpoint (demo)
   * path — Local/Ollama is a desktop capability and is not offered
   * here. Absent on desktop, where the vault is real and editable.
   */
  webDemo?: { readOnly: true };
}

// Whoop Whoop shell (1-week demo build): five screens over the Morrow engine.
// Edits go through engine commands (page.setProperties / page.create), so
// they land in the vault files; every edit also appends a disclosure line.
export function Shell({ webDemo }: ShellProps) {
  const readOnly = Boolean(webDemo);
  const state = useWorkspace();
  const workTime = useCaseWorkTime(!readOnly);
  const saveStatus = useSaveStatus();
  const [screen, setScreen] = useState<Screen>('chronology');
  const [openId, setOpenId] = useState<string | null>(null);
  const [entries, setEntries] = useState<DisclosureEntry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [disclosureStatus, setDisclosureStatus] = useState<string | null>(null);
  const [logError, setLogError] = useState('');
  // demo-closure policy 2: cross-tab last-write-wins, made explicit
  const [crossTabNotice, setCrossTabNotice] = useState('');
  const [tabId] = useState(() => `tab-${Math.random().toString(36).slice(2)}`);
  const tabIdRef = useRef(tabId);
  const tabChannelRef = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CROSS_TAB_CHANNEL);
    tabChannelRef.current = channel;
    channel.onmessage = (event: MessageEvent) => {
      const warning = crossTabWarning(tabIdRef.current, event.data);
      if (warning) setCrossTabNotice(warning);
    };
    return () => {
      channel.close();
      tabChannelRef.current = null;
    };
  }, []);
  // D4: lastSavedAt only moves on a real (non-quiet) queue write landing,
  // so this covers direct writes that bypass recordAs; the ref guard keeps
  // a remount from broadcasting a save that predates this tab
  const lastBroadcastSaveRef = useRef(saveStatus.lastSavedAt);
  useEffect(() => {
    if (saveStatus.lastSavedAt === null) return;
    if (saveStatus.lastSavedAt === lastBroadcastSaveRef.current) return;
    lastBroadcastSaveRef.current = saveStatus.lastSavedAt;
    tabChannelRef.current?.postMessage(makeTabMessage(tabIdRef.current, saveStatus.lastSavedAt));
  }, [saveStatus.lastSavedAt]);
  // demo clock: '' = real today; a pinned date only changes board maths,
  // never the seed data (see data.demoToday)
  // S10: the synthetic stamp and vault label are derived from the
  // open vault, never hardcoded — a real case vault must not wear
  // the Aldermere demo label, and Demo (cloud) mode / the demo clock
  // are per-vault choices that default safe outside a synthetic vault
  const syntheticVault = vaultIsSynthetic(state);
  const scope = vaultScope(getSession().location);
  const legacyScope = legacyVaultScope(getSession().location);
  const folderVaultName = useVaultName(getSession().location);
  const vaultLabel = readOnly && syntheticVault ? 'Aldermere v. Vostrel' : folderVaultName || (syntheticVault ? 'Aldermere v. Vostrel' : 'Case vault');
  const [aiMode, setAiMode] = useState<AiMode>(() =>
    // web demo: cloud endpoint or labelled excerpt fallback only;
    // never Local/Ollama (MiniCPM is deleted; local is desktop-only)
    readOnly
      ? 'demo'
      : readAiModeFor(typeof localStorage !== 'undefined' ? localStorage : null, scope, syntheticVault, legacyScope),
  );
  const [chat, setChat] = useState<ChatMessage[]>(readChat);
  // chat lives in memory only (see readChat): no localStorage copy of
  // questions or AI answers outside the vault/disclosure log
  // 2026-12-20: AI panel is not resident — closed by default in every
  // mode, the transparent toggle slides it in on demand
  const [rightOpen, setRightOpen] = useState(false);
  const [quote, setQuote] = useState<RpQuote | null>(null);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; page: PageMeta; folder: boolean } | null>(null);
  const { appearance, setAppearance, updateTypography, rootRef, rootClass } = useAppearance();
  const [focus, setFocus] = useFocusMode();
  // document zoom (2026-12-22 habit fix): pinch / ctrl/meta+wheel over
  // the document steps the Aa font size (--whoop-font-size, one source
  // with the Aa popover and the status-bar −/%/+). Non-passive native
  // listener: React wheel handlers cannot preventDefault the browser's
  // own pinch-zoom. Canvas/lightbox keep their own wheel zoom — they
  // are not inside .whoop-doc-wrap.
  const typographyRef = useRef(appearance.typography);
  useEffect(() => {
    typographyRef.current = appearance.typography;
  }, [appearance.typography]);
  useEffect(() => {
    let anchor: { scroller: HTMLElement; el: Element; pointerY: number; offset: number } | null = null;
    let anchorFrame = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== 'function' || !target.closest('.whoop-doc-wrap')) return;
      e.preventDefault();
      // pinch (ctrl+wheel trickle) and ctrl/meta+scroll share one
      // continuous path; shadow the size in the ref so a burst steps
      // from the last event, not the last render
      const t = typographyRef.current;
      const fontSize = pinchZoomFontSize(t.fontSize, e.deltaY, e.deltaMode);
      if (fontSize === t.fontSize) return;
      // anchor: keep the line under the pointer in place across the
      // reflow — capture its fraction of the scroll height before the
      // size change, restore after layout (版面适配, Raymond 2026-12-23)
      const scroller = target.closest('.whoop-main') as HTMLElement | null;
      const rect = scroller?.getBoundingClientRect();
      const pointerY = rect ? e.clientY - rect.top : 0;
      // capture the anchor once per burst: the paragraph under the
      // pointer. Mid-burst scrollTop is stale (layout changed,
      // restore pending); the element identity is invariant.
      if (scroller && (!anchor || anchor.scroller !== scroller)) {
        const el = target.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th') ?? target;
        const offset = pointerY - (el.getBoundingClientRect().top - (rect?.top ?? 0));
        anchor = { scroller, el, pointerY, offset };
      } else if (anchor) {
        anchor.pointerY = pointerY;
      }
      typographyRef.current = { ...t, fontSize };
      updateTypography(typographyRef.current);
      if (anchor) {
        // write the CSS var synchronously (the appearance effect
        // writes the same value after render) so layout is final
        // now and the anchor restore measures the new layout, not
        // the old one — async restore drifted a paragraph per burst
        const root = anchor.scroller.closest('.whoop') as HTMLElement | null;
        root?.style.setProperty('--whoop-font-size', `${fontSize}px`);
        const sRect = anchor.scroller.getBoundingClientRect();
        const eRect = anchor.el.getBoundingClientRect();
        anchor.scroller.scrollTop += (eRect.top - sRect.top) - (anchor.pointerY - anchor.offset);
        // keep the anchor for the rest of the burst; a short idle
        // gap ends it so the next pinch re-anchors under the pointer
        cancelAnimationFrame(anchorFrame);
        const a = anchor;
        anchorFrame = requestAnimationFrame(() => {
          setTimeout(() => { if (anchor === a) anchor = null; }, 180);
        });
      }
    };
    document.addEventListener('wheel', onWheel, { passive: false });
    return () => document.removeEventListener('wheel', onWheel);
  }, [updateTypography]);
  // desktop window zoom (⌘± in the tauri bridge) shows its percent for
  // a moment, like the old App shell; web has no bridge, no pill
  const [windowZoom, setWindowZoom] = useState<number | null>(null);
  useEffect(() => {
    let timer = 0;
    const stop = desktop?.onZoom?.((percent) => {
      setWindowZoom(percent);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setWindowZoom(null), 1400);
    });
    return () => {
      stop?.();
      window.clearTimeout(timer);
    };
  }, []);
  const restoredRef = useRef(false);
  // demo-closure: DocRevisions registers its typing handler here;
  // DocScreen editor commits feed it prev/next plain text
  const typingRef = useRef<((prev: string, next: string) => void) | null>(null);
  const registerTyping = useCallback(
    (handler: ((prev: string, next: string) => void) | null) => {
      typingRef.current = handler;
    },
    [],
  );
  const [dismissedTips, setDismissedTips] = useState<Set<string>>(new Set());
  const [centerTarget, setCenterTarget] = useState<CenterTarget | null>(null);
  const [history, setHistory] = useState<
    { screen: Screen; openId: string | null; center: CenterTarget | null }[]
  >([{ screen: 'chronology', openId: null, center: null }]);
  const [historyAt, setHistoryAt] = useState(0);
  const [asking, setAsking] = useState(false);
  const [demoClock, setDemoClock] = useState(() =>
    readDemoClockFor(typeof localStorage !== 'undefined' ? localStorage : null, scope, syntheticVault, legacyScope),
  );
  // patrol 1322 P2: aiMode was mount-once — importing a real page
  // into the synthetic vault flipped the stamp but left Demo
  // (cloud) mode running on real material. The demo clock stays:
  // it only changes board maths, and unpinning it mid-session
  // rewrites the chronology under the user's own demo edits.
  const wasSynthetic = useRef(syntheticVault);
  useEffect(() => {
    if (wasSynthetic.current && !syntheticVault) {
      setAiMode('local');
      // patrol 1412 B3: persist the flip — state-only left stored
      // 'demo' in place, and a remount revived Demo (cloud) on the
      // now-real vault. The demo clock unpins on disk too, so the
      // stored seed date does not re-pin the board after remount;
      // mid-session board maths still does not move.
      try {
        localStorage.setItem(aiModeKey(scope), 'local');
        localStorage.setItem(demoClockKey(scope), REAL_TODAY);
      } catch {
        // storage unavailable: the flip still applies this session
      }
    }
    wasSynthetic.current = syntheticVault;
  }, [syntheticVault, scope]);
  const [railWidth, setRailWidth] = useState(readRailWidth);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem(RAIL_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const mode = layoutMode(windowWidth);
  // medium/narrow: overlays start closed so the page owns the screen
  // (Kimi polish3 P0-2: a default-open medium drawer covered the main
  // column's right half and the capsule's Aa/Demo/panel controls at
  // 1024px, with the toggle itself unreachable under the drawer). The
  // panel toggle opens it on demand; entering a breakpoint re-applies
  // the closed default, and the wide-mode rightOpen preference itself
  // never changes, so returning to wide restores the rail.
  const [overlayOpen, setOverlayOpen] = useState({ left: false, right: false });
  const prevMode = useRef(mode);
  useEffect(() => {
    if (prevMode.current === mode) return;
    prevMode.current = mode;
    setOverlayOpen({ left: false, right: false });
  }, [mode]);
  // habit surface: opening a document collapses the file rail to the
  // narrow track (Obsidian file tree put away while writing); expanding
  // it is a per-document act and resets on the next document. The rail
  // preference itself is untouched, so other screens keep their layout.
  const [docRail, setDocRail] = useState<{ id: string | null; open: boolean }>({ id: null, open: false });
  const docRailOpen = docRail.id === openId ? docRail.open : null;
  const setDocRailOpen = (open: boolean) => setDocRail({ id: openId, open });
  // Word-style document reader ribbon state (per-document, UI-only)
  const [docEditorState, setDocEditorState] = useState<{ id: string | null; editor: Editor | null }>({
    id: null,
    editor: null,
  });
  const docEditor = docEditorState.id === openId ? docEditorState.editor : null;
  const open = openId ? state.pages[openId] : undefined;
  const docReadOnly = readOnly || isOriginalEvidenceDoc(open);
  const [docModeState, setDocModeState] = useState<{ id: string | null; mode: DocRibbonMode }>({
    id: null,
    mode: docReadOnly ? 'viewing' : 'editing',
  });
  const docMode: DocRibbonMode = docReadOnly
    ? 'viewing'
    : docModeState.id === openId
      ? docModeState.mode
      : 'editing';
  const effectiveDocReadOnly = docReadOnly || docMode === 'viewing';
  const [docOutlineState, setDocOutlineState] = useState<{ id: string | null; open: boolean }>({
    id: null,
    open: false,
  });
  const docOutlineOpen = docOutlineState.id === openId ? docOutlineState.open : false;
  const wideDocWidth = appearance.typography.measureCh >= 96;
  const handleDocEditorReady = useCallback(
    (editor: Editor) => setDocEditorState({ id: openId, editor }),
    [openId],
  );
  const triggerDocFind = useCallback(() => {
    window.dispatchEvent(new Event('morrow:find'));
  }, []);
  useEffect(() => {
    if (screen !== 'doc') return;
    const onFindKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        window.dispatchEvent(new Event('morrow:find'));
      }
    };
    window.addEventListener('keydown', onFindKey);
    return () => window.removeEventListener('keydown', onFindKey);
  }, [screen]);
  const frameRailCollapsed = screen === 'doc' ? !(docRailOpen ?? false) : railCollapsed;
  const railOverlay = leftRailOverlay(mode, frameRailCollapsed) && overlayOpen.left;
  const effCollapsed = effectiveRailCollapsed(mode, frameRailCollapsed) && !railOverlay;
  const rightOverlay = rightRailOverlay(mode, rightOpen) && overlayOpen.right;
  const rightShown = rightOpen && (mode === 'wide' || overlayOpen.right);
  const toggleRailFrame = () => {
    if (mode === 'narrow') {
      if (overlayOpen.left) setOverlayOpen((o) => ({ ...o, left: false }));
      else {
        if (screen === 'doc') setDocRailOpen(true);
        else if (railCollapsed) toggleRail();
        setOverlayOpen((o) => ({ ...o, left: true }));
      }
    } else if (screen === 'doc') setDocRailOpen(effCollapsed);
    else toggleRail();
  };
  const toggleRightFrame = () => {
    if (focus) {
      setFocus(false);
      setRightOpen(true);
      if (mode !== 'wide') setOverlayOpen((o) => ({ ...o, right: true }));
    } else if (mode === 'wide') setRightOpen((o) => !o);
    else if (overlayOpen.right) setOverlayOpen((o) => ({ ...o, right: false }));
    else {
      setRightOpen(true);
      setOverlayOpen((o) => ({ ...o, right: true }));
    }
  };
  const [rightWidth, setRightWidth] = useState(readRightWidth);
  const [draggingSide, setDraggingSide] = useState<'left' | 'right' | null>(null);
  const shellRootRef = useRef<HTMLDivElement | null>(null);
  const rightWrapRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);
  const leftDocked = !focus && !effCollapsed && !railOverlay;
  const rightDocked = !focus && mode === 'wide' && rightShown;
  const leftBounds = sidebarResizeBounds('left', windowWidth, rightDocked ? rightWidth : 0);
  const effectiveRailWidth = clampSidebarWidth(railWidth, leftBounds, RAIL_DEFAULT_WIDTH);
  const rightBounds = sidebarResizeBounds(
    'right',
    windowWidth,
    leftDocked ? effectiveRailWidth : focus ? 0 : COLLAPSED_RAIL_WIDTH,
  );
  const effectiveRightWidth = clampSidebarWidth(rightWidth, rightBounds, RIGHT_DEFAULT_WIDTH);
  // files tree: expanded folders persist; null selection = vault root
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(EXPANDED_KEY);
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set<string>();
    } catch {
      return new Set<string>();
    }
  });
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [closedEvidenceGroups, setClosedEvidenceGroups] = useState<Set<string>>(new Set());
  const [canvasBoardId, setCanvasBoardId] = useState<string | null>(null);
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  // floaters portal to the .whoop root (not body) so the --w-*/--ap-*
  // tokens still apply, while escaping the rail/main overflow clipping
  // that cut them off at the sidebar edge (brief 72 A5)
  const vaultBtnRef = useRef<HTMLButtonElement | null>(null);
  // the switcher lives at the rail foot (Obsidian habit, 2026-12-22),
  // so its menu anchors by `bottom` and opens upward
  const [vaultMenuPos, setVaultMenuPos] = useState<{ left: number; bottom: number } | null>(null);
  const toggleVaultMenu = () => {
    if (vaultMenuOpen) { setVaultMenuOpen(false); return; }
    const r = vaultBtnRef.current?.getBoundingClientRect();
    if (r) {
      setVaultMenuPos({
        left: Math.max(8, Math.min(r.left, window.innerWidth - 296)),
        bottom: Math.max(8, window.innerHeight - r.top + 8),
      });
    }
    setVaultMenuOpen(true);
  };
  useEffect(() => {
    if (!vaultMenuOpen) return;
    const close = () => setVaultMenuOpen(false);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [vaultMenuOpen]);
  // sidebar accordion: Case / Files / Canvases, choices persist
  const [sections, setSections] = useState<{ case: boolean; files: boolean; canvases: boolean; trash: boolean }>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as Partial<
        Record<'case' | 'files' | 'canvases' | 'trash', boolean>
      >;
      return { case: raw.case !== false, files: raw.files !== false, canvases: raw.canvases !== false, trash: raw.trash === true };
    } catch {
      return { case: true, files: true, canvases: true, trash: false };
    }
  });
  const toggleSection = (key: 'case' | 'files' | 'canvases' | 'trash') =>
    setSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
      } catch {
        // session-only
      }
      return next;
    });
  const [creating, setCreating] = useState<{ parentId: string | null; folder: boolean } | null>(null);
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState('');
  const toggleFolder = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {
        // session-only
      }
      return next;
    });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const toggleRail = () => {
    // preference only; narrow overlay behaviour is toggleRailFrame (E)
    setRailCollapsed((c) => {
      try {
        localStorage.setItem(RAIL_COLLAPSED_KEY, c ? '0' : '1');
      } catch {
        // session-only
      }
      return !c;
    });
  };
  const startSidebarDrag = (
    side: 'left' | 'right',
    e: React.PointerEvent<HTMLDivElement>,
    startW: number,
    bounds: ResizeBounds,
    applyState: (w: number) => void,
    key: string,
  ) => {
    if (e.button !== 0 || dragCleanupRef.current) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const sign: 1 | -1 = side === 'left' ? 1 : -1;
    const fixedRail = side === 'left' ? startW : effectiveRailWidth;
    const fixedRight = side === 'right' ? startW : effectiveRightWidth;
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // pointer capture unavailable in synthetic test environments
    }

    const applyDomWidth = (w: number) => {
      const root = shellRootRef.current;
      if (root) {
        root.style.gridTemplateColumns = gridColumns(mode, {
          focus,
          railCollapsed: frameRailCollapsed,
          railWidth: side === 'left' ? w : fixedRail,
          rightOpen,
          rightWidth: side === 'right' ? w : fixedRight,
        });
      }
      if (side === 'right' && rightWrapRef.current) {
        rightWrapRef.current.style.setProperty('--w-right-w', `${w}px`);
      }
      handle.setAttribute('aria-valuenow', String(w));
    };

    const root = shellRootRef.current;
    if (root) {
      root.classList.add('w-dragging');
      root.dataset.resizing = side;
    }
    setDraggingSide(side);
    let currentW = startW;
    let settled = false;

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      handle.removeEventListener('lostpointercapture', onCancel);
      dragCleanupRef.current = null;
      try {
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } catch {
        // ignore if already released
      }
    };

    const finish = (finalW: number, cancelled: boolean) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      // Commit the exact final pixel width to DOM before React clears w-dragging
      // so grid-template-columns never transitions or jumps on release.
      applyDomWidth(finalW);
      if (!cancelled) {
        try {
          localStorage.setItem(key, String(finalW));
        } catch {
          // session-only
        }
      }
      applyState(finalW);
      setDraggingSide(null);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const nextW = clampSidebarWidth(startW + sign * (ev.clientX - startX), bounds, startW);
      if (nextW !== currentW) {
        currentW = nextW;
        applyDomWidth(nextW);
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const finalW = clampSidebarWidth(startW + sign * (ev.clientX - startX), bounds, currentW);
      finish(finalW, false);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish(startW, true);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(startW, true);
      }
    };

    dragCleanupRef.current = () => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      applyDomWidth(startW);
      if (shellRootRef.current) {
        shellRootRef.current.classList.remove('w-dragging');
        delete shellRootRef.current.dataset.resizing;
      }
      setDraggingSide(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    handle.addEventListener('lostpointercapture', onCancel);
  };
  const dragRail = (e: React.PointerEvent<HTMLDivElement>) =>
    startSidebarDrag('left', e, effectiveRailWidth, leftBounds, setRailWidth, RAIL_WIDTH_KEY);
  const dragRight = (e: React.PointerEvent<HTMLDivElement>) =>
    startSidebarDrag('right', e, effectiveRightWidth, rightBounds, setRightWidth, RIGHT_WIDTH_KEY);
  const onDividerKeyDown = (
    side: 'left' | 'right',
    e: React.KeyboardEvent<HTMLDivElement>,
    currentW: number,
    bounds: ResizeBounds,
    applyState: (w: number) => void,
    key: string,
  ) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const step = e.shiftKey ? 32 : 16;
    const sign = side === 'left' ? 1 : -1;
    let next: number;
    if (e.key === 'ArrowLeft') next = currentW - sign * step;
    else if (e.key === 'ArrowRight') next = currentW + sign * step;
    else if (e.key === 'Home') next = bounds.min;
    else if (e.key === 'End') next = bounds.max;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const clamped = clampSidebarWidth(next, bounds, currentW);
    applyState(clamped);
    try {
      localStorage.setItem(key, String(clamped));
    } catch {
      // session-only
    }
  };
  const today = useMemo(() => demoToday(demoClock), [demoClock]);
  const setClock = (value: string) => {
    setDemoClock(value);
    try {
      localStorage.setItem(demoClockKey(scope), value || REAL_TODAY);
    } catch {
      // storage unavailable: the pin still applies for this session
    }
  };
  const pages = useMemo(() => livePages(state), [state]);
  const evidence = useMemo(
    () =>
      pages
        .filter((p) => p.kind === 'page')
        // database rows (Chronology/Timetable entries) are not files;
        // listing them here doubled the rail and buried the evidence
        .filter((p) => !p.parentId || state.pages[p.parentId]?.kind !== 'database')
        .sort((a, b) => naturalTitle(displayTitle(a), displayTitle(b))),
    [pages, state.pages],
  );
  const tree = useMemo(() => fileTree(pages), [pages]);
  // S11: trash was one-way in the shell — trashed roots list with
  // restore (delete-forever stays out of the shell). 1352: read
  // from all pages via the helper; filtering livePages was dead
  // code (it already removed every trashed page)
  const trashRoots = trashedRoots(state);
  const restoreTrashed = (page: PageMeta) =>
    guardedEdit(() => {
      const r = run({ type: 'page.restore', id: page.id });
      if (r.ok)
        record(
          'edit',
          // patrol 1611: a locked/archived root's title stays out
          // of the log whatever its stamp claims
          trashConcealed(state, page, getSession().unreadable)
            ? `Restored a ${trashRowLabel(state, page, getSession().unreadable).toLowerCase()} from trash (title withheld)`
            : logSummary(page, `Restored "${displayTitle(page)}" from trash`, (level) => `Restored a page from trash (title withheld at level ${level})`),
        );
    });
  // first visit: folders start open so the evidence is visible, then the
  // user's own expand/collapse choices persist
  useEffect(() => {
    try {
      if (localStorage.getItem(EXPANDED_KEY) !== null) return;
    } catch {
      return;
    }
    const ids: string[] = [];
    const walk = (nodes: FileNode[]) => nodes.forEach((n) => { if (n.folder) { ids.push(n.page.id); walk(n.children); } });
    walk(tree);
    // one-time sync: first visit has no stored preference, so open all
    // folders once the tree exists; later choices persist via toggleFolder
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ids.length) setExpanded(new Set(ids));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.length > 0]);
  const openHeadings = useMemo(
    () => (open ? outlineHeadings(state.docs[open.id]) : []),
    [open, state.docs],
  );
  const openPlainText = useMemo(
    () => (open ? docText(state.docs[open.id]) : ''),
    [open, state.docs],
  );

  // shared with the desktop assistant (P0-1): one log instance per
  // session, so appends serialise on one queue
  const log = useMemo(() => disclosureLogForSession(getSession()), []);

  const refreshLog = async () => {
    try {
      const loaded = await log.entries();
      setEntries(loaded);
      setChainOk(await log.verify());
      setDisclosureStatus(await log.status());
    } catch (error) {
      // an unreadable log is a broken chain, not a stale "verified"
      setChainOk(false);
      setLogError(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    // initial load from the vault (external system); state updates land
    // after the await inside refreshLog, not synchronously in the effect
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshLog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // one disclosure line per shell action; AI actions (Day 4) use the same path.
  // The vault write lands first (flush), then the line: the log must never
  // claim an edit that a closed tab silently dropped. Identical lines in
  // quick succession (canvas save fires twice per drag) collapse to one
  // inside DisclosureLog.append, where the window starts on success; a
  // shell-side pre-filter here would swallow the retry after a failure.
  const recordAs = (actor: DisclosureActor, kind: string, summary: string) => {
    void getSession()
      .flush()
      .then((saved) => {
        if (!saved) throw new Error('Save failed; disclosure line not written for an edit that did not land.');
        // policy 2 / D4: the vault write has landed — tell other tabs now,
        // before the disclosure append; if the append then fails, the other
        // tab still gets its last-write-wins warning
        tabChannelRef.current?.postMessage(makeTabMessage(tabIdRef.current, Date.now()));
        return log.append(actor, kind, summary);
      })
      .then(() => refreshLog())
      .catch((error: unknown) => {
        setChainOk(false);
        setLogError(error instanceof Error ? error.message : String(error));
      });
  };

  // Fail-closed editing: a vault mutation the shell initiates runs only
  // after the disclosure log (chain + tail anchor) verifies writable.
  // If the log is broken or unreadable the edit is refused and the error
  // is shown, instead of the vault changing with no disclosure line.
  // (The page editor and canvas view commit internally before their
  // callbacks fire; those paths still record, and a failure there flips
  // the log to broken so subsequent shell edits are blocked.)
  const logWritable = async (): Promise<boolean> => {
    try {
      const ok = await log.verify();
      setChainOk(ok);
      if (!ok) {
        setLogError('Disclosure log chain is broken — edits are blocked until the log is restored. Nothing was changed.');
        return false;
      }
      setLogError('');
      return true;
    } catch (error) {
      setChainOk(false);
      setLogError(
        `Disclosure log cannot be verified (${error instanceof Error ? error.message : String(error)}) — edits are blocked. Nothing was changed.`,
      );
      return false;
    }
  };
  const guardedEdit = (fn: () => void) => {
    if (readOnly) return; // judge demo: no case edits, full stop
    void logWritable().then((ok) => {
      if (ok) fn();
    });
  };
  const record = (kind: string, summary: string) => recordAs('user', kind, summary);

  // wave8: title/value-bearing summaries are level-aware (see
  // summaryForLog) — the exported log must not become a plaintext copy
  // of L3 case material. `page` null = a just-created page with no
  // classification of its own: synthetic vault reads L2, real vault L3.
  const logSummary = (
    page: PageMeta | null | undefined,
    full: string,
    withheld: (level: string) => string,
  ): string => {
    const synthetic = vaultIsSynthetic(state);
    const level = page ? effectiveLevel(page, state) : synthetic ? 'L2' : 'L3';
    return summaryForLog(level, synthetic, full, withheld(level));
  };

  // Exhibit import (Raymond 2026-12-21): local only — files are read
  // on this machine, originals stored as attachments, pages inserted
  // through pages.insert so quarantine/L3 and locked-attachment rules
  // apply unchanged. One disclosure line per job; a failed insert
  // rolls the stored attachments back (patrol NO-GO 4).
  const importExhibitJob = async (
    label: string,
    picked: PickedExhibit[],
    preserveStructure: boolean,
    targetFolderId: string | null,
  ): Promise<{ imported: number; failures: ExhibitFailure[] }> => {
    if (readOnly)
      return { imported: 0, failures: [{ path: label, reason: 'read-only web demo — importing is a desktop capability' }] };
    if (!(await logWritable()))
      return { imported: 0, failures: [{ path: label, reason: 'disclosure log does not verify — nothing imported' }] };
    const failures: ExhibitFailure[] = [];
    // aggregate budget from sizes, before reading anything (NO-GO 2)
    const withinFile = picked.filter((item) => {
      if (item.file.size > MAX_EXHIBIT_FILE_BYTES) {
        failures.push({ path: item.path, reason: 'larger than the 100 MB per-file limit — skipped' });
        return false;
      }
      return true;
    });
    const aggregate = takeWithinBudget(withinFile, (item) => item.file.size, MAX_IMPORT_TOTAL_BYTES);
    for (const item of aggregate.skipped)
      failures.push({ path: item.path, reason: 'import total size limit reached — skipped' });
    const entries = [];
    for (const item of aggregate.kept) {
      try {
        const data = new Uint8Array(await item.file.arrayBuffer());
        let pdfText: string | undefined;
        let pdfNote: string | undefined;
        if (/\.pdf$/i.test(item.file.name)) {
          try {
            const { pdfToMarkdown } = await import('../app/pdfImport');
            const pdf = await pdfToMarkdown(data.slice());
            pdfText = pdf.text;
            if (pdf.readPages < pdf.totalPages)
              pdfNote = `PDF text covers the first ${pdf.readPages} of ${pdf.totalPages} pages; the original above is complete.`;
          } catch {
            pdfNote = 'PDF stored; its text could not be extracted (it still previews in the page).';
          }
        }
        entries.push({ path: item.path, data, pdfText, pdfNote });
      } catch (error) {
        failures.push({ path: item.path, reason: `could not be read (${error instanceof Error ? error.message : String(error)})` });
      }
    }
    const evidence = pageByTitle(state, 'Evidence');
    const parentId = targetFolderId ?? (evidence && !evidence.encrypted ? evidence.id : null);
    // eslint-disable-next-line react-hooks/purity -- event handler, not render
    const plan = planExhibitImport(getState(), entries, parentId, newId, Date.now(), { preserveStructure });
    failures.push(...plan.failures);
    if (plan.pages.length === 0) return { imported: 0, failures };
    const fileIds = new Map<string, string>();
    if (plan.files.length) {
      const stored = await getSession().addFiles(
        plan.files.map((file) => ({ meta: file.meta, data: file.data.slice().buffer as ArrayBuffer })),
      );
      if (!stored.ok) return { imported: 0, failures: [...failures, { path: label, reason: stored.error }] };
      plan.files.forEach((file, index) => fileIds.set(file.meta.id, stored.value[index]!.id));
    }
    const docs = Object.fromEntries(
      Object.entries(plan.docs).map(([id, doc]) => [id, remapFileIds(doc, fileIds)]),
    );
    const result = run({ type: 'pages.insert', pages: plan.pages, docs });
    if (!result.ok) {
      // 4a: a failed rollback is declared, never claimed as rolled back
      let rollbackNote = 'rolled back';
      if (fileIds.size) {
        try {
          await getSession().deleteFiles([...fileIds.values()]);
        } catch (error) {
          // Astra R5: the failure report names the paths that remain
          rollbackNote = `stored attachments could not be rolled back and may remain unreferenced: ${error instanceof Error ? error.message : 'unknown error'}`;
        }
      }
      return { imported: 0, failures: [...failures, { path: label, reason: `import failed (${result.error}); ${rollbackNote}` }] };
    }
    const kinds = [...new Set(plan.imported.map((item) => item.kind))].join(', ');
    // re-review B: imported exhibits are unmarked (L3) whatever the
    // parent folder's level — source/folder names and rename notes
    // never enter the exported log in plaintext
    record(
      'import',
      `Imported ${plan.imported.length} exhibits (${kinds}; source and folder names withheld at level L3)${failures.length ? `; ${failures.length} not imported` : ''}${plan.notes.length ? `; ${plan.notes.length} renamed on import` : ''}`,
    );
    return { imported: plan.imported.length, failures };
  };

  const moveExhibits = async (ids: string[], targetFolderId: string | null) => {
    if (readOnly) return { moved: 0, failures: [] };
    if (!(await logWritable()))
      return { moved: 0, failures: ids.map((id) => ({ title: displayTitle(state.pages[id]), reason: 'disclosure log does not verify — nothing moved' })) };
    const plan = planBatchMove(pages, ids, targetFolderId);
    let moved = 0;
    const failures = plan.failures.map((f) => ({ title: f.title, reason: f.reason }));
    for (const move of plan.moves) {
      const r = run({ type: 'page.move', id: move.id, parentId: targetFolderId });
      if (r.ok) moved++;
      else failures.push({ title: move.title, reason: r.error });
    }
    if (moved) {
      // re-review B: the strictest level among the moved pages and
      // the target decides, judged on post-move state
      const fresh = getState();
      const levels = [
        ...plan.moves.map((move) => fresh.pages[move.id]),
        targetFolderId ? fresh.pages[targetFolderId] : undefined,
      ]
        .filter((page): page is PageMeta => Boolean(page))
        .map((page) => effectiveLevel(page, fresh));
      const strictest = levels.includes('L3') ? 'L3' : levels.includes('L2') ? 'L2' : levels.includes('L1') ? 'L1' : 'L0';
      const where = targetFolderId ? displayTitle(fresh.pages[targetFolderId]) : 'vault root';
      record(
        'edit',
        summaryForLog(
          strictest,
          vaultIsSynthetic(fresh),
          `Moved ${moved} exhibit${moved === 1 ? '' : 's'} into "${where}"${failures.length ? `; ${failures.length} could not move` : ''}`,
          `Moved ${moved} exhibits into a folder (name withheld at level ${strictest})${failures.length ? `; ${failures.length} could not move` : ''}`,
        ),
      );
    }
    return { moved, failures };
  };

  const folderMoveTargets = (): Array<{ id: string; label: string }> => {
    const out: Array<{ id: string; label: string }> = [];
    const walk = (nodes: FileNode[], prefix: string) => {
      for (const node of nodes) {
        if (!node.folder) continue;
        const label = prefix ? `${prefix} / ${displayTitle(node.page)}` : displayTitle(node.page);
        out.push({ id: node.page.id, label });
        walk(node.children, label);
      }
    };
    walk(tree, '');
    return out;
  };

  // pending edits flush when the tab hides/closes or the screen changes,
  // instead of waiting out the save queue's debounce
  useEffect(() => {
    const flush = () => void getSession().flush();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);
  // M1 first screen: reopen where the arbitrator left off (session.ts);
  // AI lives in the right rail, there is no Insight landing screen.
  useEffect(() => {
    if (restoredRef.current || pages.length === 0) return;
    restoredRef.current = true;
    const d = decideRestore(readSession(), pages);
    setScreen(d.screen as Screen);
    setOpenId(d.openId);
    setHistory([{ screen: d.screen as Screen, openId: d.openId, center: null }]);
    setHistoryAt(0);
    if (d.scrollTop > 0) requestAnimationFrame(() => document.querySelector('.whoop-main')?.scrollTo(0, d.scrollTop));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages.length]);
  const navigate = (next: Screen, docId: string | null, center: CenterTarget | null = null) => {
    // the file centre is a browsing position, not a landing screen:
    // a reopen returns to the last document, never into a folder grid
    writeSession({ screen: next === 'insight' || next === 'files' ? 'chronology' : next, lastDocId: docId ?? openId, scrollTop: document.querySelector('.whoop-main')?.scrollTop ?? 0 });
    void getSession().flush();
    setOverlayOpen((o) => (o.left || o.right ? { left: false, right: false } : o));
    setScreen(next);
    setOpenId(docId);
    setCenterTarget(center);
    const sameCenter = (a: CenterTarget | null) =>
      (a?.folderId ?? null) === (center?.folderId ?? null) && (a?.groupId ?? null) === (center?.groupId ?? null);
    setHistory((h) => {
      const trimmed = h.slice(0, historyAt + 1);
      const last = trimmed[trimmed.length - 1];
      if (last && last.screen === next && last.openId === docId && sameCenter(last.center)) return h;
      return [...trimmed, { screen: next, openId: docId, center }];
    });
    setHistoryAt((at) => {
      const last = history[at];
      return last && last.screen === next && last.openId === docId && sameCenter(last.center) ? at : at + 1;
    });
  };
  // brief 72 §12/13: a folder/group click lands in the centre column
  const openCenter = (target: CenterTarget) => {
    setSelectedFolder(target.folderId);
    navigate('files', openId, target);
  };
  const goScreen = (next: Screen) => navigate(next, openId);
  const stepHistory = (delta: number) => {
    const at = historyAt + delta;
    const entry = history[at];
    if (!entry) return;
    void getSession().flush();
    setHistoryAt(at);
    setScreen(entry.screen);
    setOpenId(entry.openId);
    setCenterTarget(entry.center);
  };

  const toggleAiMode = () => {
    if (readOnly) return; // demo stays on the cloud-endpoint path
    const next: AiMode = aiMode === 'demo' ? 'local' : 'demo';
    setAiMode(next);
    try {
      localStorage.setItem(aiModeKey(scope), next);
    } catch {
      // storage unavailable: the switch still applies for this session
    }
  };

  // one question = two disclosure lines (intent + result), written by askAi
  const ask = (question: string, jumpToInsight = false, quote?: RpQuote) => {
    if (jumpToInsight) {
      setRightOpen(true);
      if (mode !== 'wide') setOverlayOpen((o) => ({ ...o, right: true }));
    }
    setChat((prev) => [...prev, { role: 'user', text: question || (quote ? `“${quote.text.trim()}”` : '') }]);
    setAsking(true);
    void getSession()
      .allSnapshots()
      .then(
        (history) => ({ history, historyUnavailable: false }),
        () => ({ history: [], historyUnavailable: true }),
      )
      .then(({ history, historyUnavailable }) =>
        askAi({ state, question, mode: aiMode, log, quote, unreadable: getSession().unreadable, history, historyUnavailable }),
      )
      .then((result) => setChat((prev) => [...prev, { role: 'ai', text: result.answer, result }]))
      .catch((error: unknown) =>
        setChat((prev) => [
          ...prev,
          { role: 'ai', text: `Could not ask: ${error instanceof Error ? error.message : String(error)}` },
        ]),
      )
      .finally(() => {
        setAsking(false);
        void refreshLog();
      });
  };

  const openDoc = (p: PageMeta) => navigate('doc', p.id);

  // new file/folder lands in the vault through the engine: a folder is a
  // page (its subpages live in the same-named directory), marked in
  // frontmatter so an empty folder still renders as one after reload
  const startCreate = (parentId: string | null, folder: boolean) => {
    if (parentId && !expanded.has(parentId)) toggleFolder(parentId);
    setSelectedFolder(parentId);
    setCreating({ parentId, folder });
    setCreateName('');
    setCreateError('');
  };
  const confirmCreate = () => {
    if (!creating) return;
    const pending = creating;
    const name = createName.trim();
    const problem = checkNewName(pages, pending.parentId, name);
    if (problem) {
      setCreateError(problem);
      return;
    }
    guardedEdit(() => {
    const id = newId();
    const result = run({ type: 'page.create', id, parentId: pending.parentId, now: Date.now(), title: name });
    if (!result.ok) {
      setCreateError(result.error);
      return;
    }
    if (pending.folder) {
      run({ type: 'page.setFields', id, extra: { [FOLDER_MARK]: true }, now: Date.now() });
      if (!expanded.has(id)) toggleFolder(id);
      setSelectedFolder(id);
    }
    const where = pending.parentId ? ` in "${displayTitle(state.pages[pending.parentId]!)}"` : ' at vault root';
    record('edit', logSummary(pending.parentId ? state.pages[pending.parentId] : null,
      `Created ${pending.folder ? 'folder' : 'file'} "${name}"${where}`,
      (level) => `Created ${pending.folder ? 'folder' : 'file'} (name withheld at level ${level})`));
    setCreating(null);
    setCreateName('');
    setCreateError('');
    if (!pending.folder) navigate('doc', id);
    });
  };
  const createRow = (depth: number) => (
    <div className="whoop-create" style={{ paddingLeft: depth === 0 ? 10 : 12 }}>
      {creating?.folder ? <Folder size={14} aria-hidden /> : <FilePlus2 size={14} aria-hidden />}
      <input
        autoFocus
        aria-label={creating?.folder ? 'New folder name' : 'New file name'}
        placeholder={creating?.folder ? 'Folder name' : 'File name'}
        value={createName}
        onChange={(e) => { setCreateName(e.target.value); setCreateError(''); }}
        onKeyDown={(e) => {
          if (isSubmitEnter(e)) confirmCreate();
          if (e.key === 'Escape') { setCreating(null); setCreateError(''); }
        }}
        onBlur={() => { if (!createName.trim()) { setCreating(null); setCreateError(''); } }}
      />
      {createError && <div className="whoop-create-error" role="alert">{createError}</div>}
    </div>
  );
  const renderNode = (node: FileNode, depth: number): React.ReactNode => {
    const page = node.page;
    const title = displayTitle(page);
    const isOpen = expanded.has(page.id);
    return (
      <div key={page.id} className="whoop-tree-node">
        <div
          className={`whoop-tree-row${node.folder ? ' is-folder' : ''}${openId === page.id || (screen === 'files' && node.folder && centerTarget?.folderId === page.id && !centerTarget.groupId) ? ' on' : ''}${node.folder && selectedFolder === page.id ? ' selected' : ''}`}
          style={{ paddingLeft: depth * 10 }}
          draggable={!readOnly}
          onDragStart={(e) => e.dataTransfer.setData('text/plain', page.id)}
          onDragOver={(e) => { if (node.folder) e.preventDefault(); }}
          onDrop={(e) => {
            e.preventDefault();
            const dragId = e.dataTransfer.getData('text/plain');
            if (!dragId || !node.folder) return;
            const check = canDrop(pages, dragId, page.id);
            if (!check.ok) { setCreateError(check.reason); return; }
            guardedEdit(() => {
              const r = run({ type: 'page.move', id: dragId, parentId: page.id });
              if (r.ok) record('edit', logSummary(page, `File moved into "${title}"`, (level) => `File moved into a folder (name withheld at level ${level})`));
            });
          }}
          onContextMenu={(e) => { e.preventDefault(); setFileMenu({ x: e.clientX, y: e.clientY, page, folder: node.folder }); }}
        >
          {node.folder ? (
            <button className="whoop-tree-chevron" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${title}`} aria-expanded={isOpen} onClick={() => toggleFolder(page.id)}>
              <ChevronRight size={13} aria-hidden className={`fc-chev${isOpen ? ' is-open' : ''}`} />
            </button>
          ) : (
            <span className="whoop-tree-spacer" />
          )}
          <button
            className="whoop-tree-name"
            title={node.folder ? `${title} — open in file centre; double-click opens its note` : title}
            onClick={() => {
              if (node.folder) {
                openCenter({ folderId: page.id, groupId: null });
              } else {
                setSelectedFolder(page.parentId && state.pages[page.parentId]?.kind === 'page' ? page.parentId : null);
                openDoc(page);
              }
            }}
            onDoubleClick={() => { if (node.folder) openDoc(page); }}
          >
            {node.folder &&
              (isOpen ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />)}
            {!node.folder && !evidenceRef(title) && <span className="whoop-ref-spacer" aria-hidden />}
            <EvidenceBadge title={title} />
            <span>{stripEvidenceRef(title)}</span>
          </button>
          {!readOnly && node.folder && (
            <span className="whoop-tree-actions">
              <button aria-label={`New file in ${title}`} title={`New file in ${title}`} onClick={() => startCreate(page.id, false)}>
                <FilePlus2 size={13} aria-hidden />
              </button>
              <button aria-label={`New subfolder in ${title}`} title={`New subfolder in ${title}`} onClick={() => startCreate(page.id, true)}>
                <FolderPlus size={13} aria-hidden />
              </button>
            </span>
          )}
        </div>
        {node.folder && (
          <Collapse open={isOpen}>
          <div className="whoop-tree-children">
            {creating?.parentId === page.id && createRow(depth + 1)}
            {title === 'Evidence'
              ? evidenceGroups(node.children).map((group) => {
                  const closed = closedEvidenceGroups.has(group.id);
                  return (
                    <div key={group.id} className="whoop-evidence-group-wrap">
                      <div className="fc-group-head">
                        <button
                          className="fc-group-chev"
                          aria-expanded={!closed}
                          aria-label={`${closed ? 'Expand' : 'Collapse'} ${group.label} group`}
                          onClick={() =>
                            setClosedEvidenceGroups((prev) => {
                              const next = new Set(prev);
                              if (next.has(group.id)) next.delete(group.id);
                              else next.add(group.id);
                              return next;
                            })
                          }
                        >
                          <ChevronRight size={12} aria-hidden className={`fc-chev${closed ? '' : ' is-open'}`} />
                        </button>
                        <button
                          className={`whoop-evidence-group${screen === 'files' && centerTarget?.folderId === page.id && centerTarget.groupId === group.id ? ' on' : ''}`}
                          title={`${group.label} — open in file centre`}
                          onClick={() => openCenter({ folderId: page.id, groupId: group.id })}
                        >
                          <span>{group.label}</span>
                          <span className="whoop-tree-count">{group.children.length}</span>
                          <ArrowUpRight size={12} aria-hidden className="fc-group-open" />
                        </button>
                      </div>
                      <Collapse open={!closed}>
                        {group.children.map((child) => renderNode(child, depth + 1))}
                      </Collapse>
                    </div>
                  );
                })
              : node.children.map((child) => renderNode(child, depth + 1))}
          </div>
          </Collapse>
        )}
      </div>
    );
  };

  const hasReadableTitle = (title: string): boolean => {
    const target = pageByTitle(state, title);
    return Boolean(target && !getSession().unreadable.has(target.id));
  };

  const openByTitle = (title: string) => {
    const target = pageByTitle(state, title);
    if (target && !getSession().unreadable.has(target.id)) openDoc(target);
  };

  // edit one database property, persist via the engine, log the change
  const editProp = (screenName: string, row: PageMeta, parent: PageMeta | undefined, key: string, value: PropValue) => {
    const before = propLabel(row, parent, key) || String(row.properties[key] ?? '');
    guardedEdit(() => {
    const result = run({ type: 'page.setProperties', id: row.id, values: { [key]: value }, now: Date.now() });
    if (!result.ok) return;
    const after =
      optionsOf(parent, key).find((o) => o.id === value)?.name ?? String(value ?? '');
    if (before !== after) {
      record('edit', editPropSummary(screenName, displayTitle(row), key, before, after, effectiveLevel(row, state), vaultIsSynthetic(state)));
    }
    });
  };


  // sidebar + dot-rail derived data: live counts, never hard-coded
  const boards = canvasPages(state);
  const boardCards = boards.reduce((n, b) => n + canvasFromDoc(state.docs[b.id]).nodes.length, 0);
  const countNodes = (nodes: FileNode[]): { files: number; folders: number } =>
    nodes.reduce(
      (acc, n) => {
        const inner = countNodes(n.children);
        return {
          files: acc.files + (n.folder ? 0 : 1) + inner.files,
          folders: acc.folders + (n.folder ? 1 : 0) + inner.folders,
        };
      },
      { files: 0, folders: 0 },
    );
  const treeCounts = countNodes(tree);
  const createCanvas = (title?: string) => {
    // A: fail-closed — no vault mutation unless the disclosure log verifies;
    // selection happens inside the guard, so callers get null synchronously
    guardedEdit(() => {
      const id = newId();
      const name = nextCanvasTitle(boards.map((b) => displayTitle(b)), title);
      const r = run({ type: 'page.create', id, parentId: null, now: Date.now(), title: name, kind: 'canvas', doc: emptyCanvasDoc() } as never);
      if (r.ok) {
        record('create', logSummary(null, `Canvas: "${name}" created`, (level) => `Canvas created (name withheld at level ${level})`));
        setCanvasBoardId(id);
        goScreen('canvas');
      }
    });
    return null;
  };
  const scrollMainTop = () =>
    requestAnimationFrame(() => document.querySelector('.whoop-main')?.scrollTo({ top: 0, behavior: 'smooth' }));
  const dotItems: DotItem[] = (() => {
    const chronoParent = pageByTitle(state, 'Chronology');
    const chronoRows = rowsOfTitle(state, 'Chronology');
    const ttRows = rowsOfTitle(state, 'Timetable');
    const next = nextMilestone(ttRows, today);
    const items: DotItem[] = [];
    if (screen === 'doc' && open)
      items.push({
        id: 'doc',
        label: displayTitle(open),
        summary: 'Open document — back to the top',
        active: true,
        onSelect: scrollMainTop,
      });
    items.push(
      {
        id: 'chronology',
        label: 'Chronology',
        summary: chronologySummary(
          chronoRows.length,
          chronoRows.filter((r) => propLabel(r, chronoParent, 'status') === 'Disputed').length,
          chronoRows.filter((r) => propLabel(r, chronoParent, 'status') === 'To check').length,
        ),
        active: screen === 'chronology',
        onSelect: () => { goScreen('chronology'); scrollMainTop(); },
      },
      {
        id: 'canvas',
        label: 'Canvas',
        summary: canvasSummary(boards.length, boardCards),
        active: screen === 'canvas',
        onSelect: () => { goScreen('canvas'); scrollMainTop(); },
      },
      {
        id: 'timetable',
        label: 'Timetable',
        summary: timetableSummary(
          next ? stripDatePrefix(displayTitle(next)) : null,
          next ? daysUntil(String(next.properties.due), today) : null,
          overdue(ttRows, today).length,
        ),
        active: screen === 'timetable',
        onSelect: () => { goScreen('timetable'); scrollMainTop(); },
      },
      {
        id: 'disclosure',
        label: 'Disclosure',
        summary: disclosureSummary(entries.length, chainOk),
        active: screen === 'disclosure',
        onSelect: () => { goScreen('disclosure'); scrollMainTop(); },
      },
      {
        id: 'files',
        label: 'Files',
        summary: `${filesSummary(treeCounts.files, treeCounts.folders)} — show in sidebar`,
        active: false,
        onSelect: () => {
          if (screen === 'doc') setDocRailOpen(true);
          else if (railCollapsed) toggleRail();
          if (!sections.files) toggleSection('files');
          // visible answer to the click even when Files is already open:
          // scroll the tree into view and pulse it once (brief 72 §14)
          requestAnimationFrame(() => {
            const tree = document.querySelector('.whoop-files');
            if (!tree) return;
            tree.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            tree.scrollTo({ top: 0, behavior: 'smooth' });
            tree.classList.remove('dn-flash');
            void (tree as HTMLElement).offsetWidth;
            tree.classList.add('dn-flash');
            window.setTimeout(() => tree.classList.remove('dn-flash'), 1200);
          });
        },
      },
      {
        id: 'settings',
        label: 'Settings',
        summary: 'Appearance, typography, AI & privacy',
        active: screen === 'settings',
        onSelect: () => { goScreen('settings'); scrollMainTop(); },
      },
    );
    return items;
  })();
  const sectionHead = (key: 'case' | 'files' | 'canvases' | 'trash', label: string, count?: number) => (
    <button
      className="whoop-section-head"
      aria-expanded={sections[key]}
      aria-label={`${sections[key] ? 'Collapse' : 'Expand'} ${label} section`}
      onClick={() => toggleSection(key)}
    >
      <ChevronRight size={12} aria-hidden className={`fc-chev${sections[key] ? ' is-open' : ''}`} />
      <span>{label}</span>
      {count !== undefined && <span className="whoop-section-count">{count}</span>}
    </button>
  );
  // AI suggestion sits enlarged directly under each screen's title
  const suggestionFor = (s: Screen) =>
    !dismissedTips.has(s) ? (
      <SuggestionBar
        screen={s}
        state={state}
        today={today}
        entries={entries.length}
        chainOk={chainOk}
        onAsk={(q) => ask(q, true)}
        onDismiss={() => setDismissedTips((d) => new Set(d).add(s))}
      />
    ) : null;
  const vaultInitials = useMemo(() => {
    const words = vaultLabel
      .replace(/\bv\.?\b/gi, ' ')
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean);
    if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
    return (words[0] ?? vaultLabel.trim() ?? 'W').slice(0, 2).toUpperCase();
  }, [vaultLabel]);

  // vault/name selector at the rail foot above Settings (Obsidian vault
  // switcher habit, 2026-12-22): the traffic-light row keeps only the
  // logo + collapse button. Collapsed rail: compact initials capsule in
  // the same foot slot with full title on hover.
  const vaultSwitcher = (
    <div className={`whoop-vault-wrap whoop-vault-foot${effCollapsed ? ' whoop-vault-foot--icon' : ''}`}>
      <button
        ref={vaultBtnRef}
        className={`whoop-vault-btn${effCollapsed ? ' whoop-vault-btn--icon' : ''}`}
        aria-haspopup="menu"
        aria-expanded={vaultMenuOpen}
        aria-label={effCollapsed ? `Vault: ${vaultLabel} — switch vault` : undefined}
        title={`${vaultLabel} — current vault, one vault is one case`}
        onClick={toggleVaultMenu}
        onKeyDown={(e) => { if (e.key === 'Escape') setVaultMenuOpen(false); }}
      >
        {effCollapsed ? (
          <span className="whoop-vault-badge" aria-hidden>{vaultInitials}</span>
        ) : (
          <>
            <span className="whoop-vault-badge" aria-hidden>{vaultInitials}</span>
            <span className="whoop-vault-text">
              <span className="whoop-vault">{vaultLabel}</span>
              <span className="whoop-vault-sub">
                {syntheticVault ? 'Synthetic demo · CC BY 4.0' : 'Case vault · local first'}
              </span>
            </span>
            <ChevronsUpDown size={14} strokeWidth={1.5} aria-hidden />
          </>
        )}
      </button>
      {vaultMenuOpen && document.querySelector('.whoop') && createPortal(
        <>
          <div className="whoop-vault-backdrop" onClick={() => setVaultMenuOpen(false)} />
          <div className="whoop-vault-menu" role="menu" aria-label="Vault"
            style={vaultMenuPos ? { left: vaultMenuPos.left, bottom: vaultMenuPos.bottom } : undefined}>
            <div className="whoop-vault-menu-head">Vault · one case per vault</div>
            <div className="whoop-vault-menu-item on" role="menuitem" aria-current="true">
              <Check size={14} aria-hidden />
              <span>
                {vaultLabel}
                <small>
                  {syntheticVault ? 'Synthetic demo vault' : 'Case vault'} · {treeCounts.files} files ·{' '}
                  {boards.length} canvas{boards.length === 1 ? '' : 'es'}
                </small>
              </span>
            </div>
            <button className="whoop-vault-menu-item" role="menuitem" disabled
              title={webDemo ? 'Not available in the web demo' : 'Vault switching is not wired yet'}>
              <span className="whoop-vault-menu-spacer" />
              <span>
                Open another vault…
                <small>{webDemo ? 'Desktop app only — not in this web demo' : 'Not wired yet — this build opens one vault'}</small>
              </span>
            </button>
          </div>
        </>,
        document.querySelector('.whoop')!,
      )}
    </div>
  );

  return (
    <div
      ref={(el) => {
        shellRootRef.current = el;
        rootRef(el);
      }}
      className={`whoop ${rootClass(focus)}${mode !== 'wide' ? ' is-narrow' : ''}${mode === 'narrow' ? ' is-compact' : ''}${draggingSide ? ' w-dragging' : ''}`}
      data-left-docked={leftDocked ? 'true' : 'false'}
      data-right-docked={rightDocked ? 'true' : 'false'}
      data-resizing={draggingSide ?? undefined}
      style={{
        gridTemplateColumns: gridColumns(mode, {
          focus,
          railCollapsed: frameRailCollapsed,
          railWidth: effectiveRailWidth,
          rightOpen,
          rightWidth: effectiveRightWidth,
        }),
      }}
    >
      {focus && <FocusHint onExit={() => setFocus(false)} />}
      {windowZoom !== null && (
        <div className="whoop-zoom-pill" role="status" aria-label={`Window zoom ${windowZoom} percent`}>
          {windowZoom}%
        </div>
      )}
      <aside aria-hidden={focus || undefined} className={`whoop-rail${effCollapsed ? ' collapsed' : ''}${railOverlay ? ' ww-layout-rail-overlay' : ''}`}>
        <div className="whoop-rail-top" data-tauri-drag-region>
          <span className="whoop-mark-wrap" title="Whoop Whoop" data-tauri-drag-region><WhoopMark size={effCollapsed ? 20 : 22} /></span>
          <button className="whoop-icon-btn" aria-label={effCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={effCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleRailFrame}>
            {effCollapsed ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftClose size={16} aria-hidden />}
          </button>
        </div>
        <button className="whoop-search-btn" aria-label="Search (Cmd+K)" title="Search (Cmd+K)" onClick={() => setSearchOpen(true)}>
          <Search size={15} strokeWidth={1.5} aria-hidden />
          {!effCollapsed && <span>Search</span>}
          {!effCollapsed && <kbd>⌘K</kbd>}
        </button>
        {!effCollapsed && sectionHead('case', 'Case')}
        <Collapse open={effCollapsed || sections.case}>
        <nav className="whoop-nav">
          {SCREENS.map((s) => {
            const Icon = NAV_ICONS[s.id] ?? Sparkles;
            return (
              <button key={s.id} className={screen === s.id ? 'on' : ''} aria-label={s.label} title={s.label} onClick={() => goScreen(s.id)}>
                <Icon size={16} strokeWidth={1.5} aria-hidden />
                {!effCollapsed && <span>{s.label}</span>}
              </button>
            );
          })}
        </nav>
        </Collapse>
        {effCollapsed && (
          <>
            <span className="whoop-rail-divider" aria-hidden />
            <button className="whoop-icon-btn" aria-label="Files" title="Files"
              onClick={() => { toggleRailFrame(); if (!sections.files) toggleSection('files'); }}>
              <FolderTree size={16} strokeWidth={1.5} aria-hidden />
            </button>
            <button className={`whoop-icon-btn${screen === 'canvas' ? ' on' : ''}`} aria-label="Canvases" title="Canvases"
              onClick={() => goScreen('canvas')}>
              <LayoutDashboard size={16} strokeWidth={1.5} aria-hidden />
            </button>
          </>
        )}
        {!effCollapsed && (
          <div className="whoop-files-head">
            {sectionHead('files', 'Files')}
            {selectedFolder && state.pages[selectedFolder] && (
              <button
                className="whoop-folder-chip"
                title="Selected folder — click to clear (new files go to the vault root)"
                onClick={() => setSelectedFolder(null)}
              >
                <FolderOpen size={11} aria-hidden />
                <span>{displayTitle(state.pages[selectedFolder]!)}</span>
                <X size={11} aria-hidden />
              </button>
            )}
            <span className="whoop-files-actions">
              <button
                aria-label="Open file centre"
                title="Open file centre"
                onClick={() => openCenter(ROOT_TARGET)}
              >
                <ArrowUpRight size={14} aria-hidden />
              </button>
              {!readOnly && (<>
              <button
                aria-label={selectedFolder ? `New file in ${displayTitle(state.pages[selectedFolder]!)}` : 'New file at vault root'}
                title={selectedFolder ? `New file in ${displayTitle(state.pages[selectedFolder]!)}` : 'New file'}
                onClick={() => { if (!sections.files) toggleSection('files'); startCreate(selectedFolder, false); }}
              >
                <FilePlus2 size={14} aria-hidden />
              </button>
              <button
                aria-label={selectedFolder ? `New folder in ${displayTitle(state.pages[selectedFolder]!)}` : 'New folder at vault root'}
                title={selectedFolder ? `New folder in ${displayTitle(state.pages[selectedFolder]!)}` : 'New folder'}
                onClick={() => { if (!sections.files) toggleSection('files'); startCreate(selectedFolder, true); }}
              >
                <FolderPlus size={14} aria-hidden />
              </button>
              </>)}
            </span>
          </div>
        )}
        {!effCollapsed && (
          <Collapse open={sections.files} fill className="fc-files-wrap">
            <div className="whoop-files">
              {creating?.parentId === null && createRow(0)}
              {tree.map((node) => renderNode(node, 0))}
            </div>
          </Collapse>
        )}
        {!effCollapsed && (
          <div className="whoop-files-head">
            {sectionHead('canvases', 'Canvases', boards.length)}
            <span className="whoop-files-actions">
              {!readOnly && (
                <button aria-label="New canvas" title="New canvas" onClick={() => createCanvas()}>
                  <Plus size={14} aria-hidden />
                </button>
              )}
            </span>
          </div>
        )}
        {!effCollapsed && (
          <Collapse open={sections.canvases}>
          <div className="whoop-canvases">
            {boards.length === 0 && <div className="whoop-canvases-empty">No canvas yet</div>}
            {boards.map((b) => (
              <button
                key={b.id}
                className={`whoop-canvas-row${screen === 'canvas' && (canvasBoardId ?? boards[0]?.id) === b.id ? ' on' : ''}`}
                title={displayTitle(b)}
                onClick={() => { setCanvasBoardId(b.id); goScreen('canvas'); }}
              >
                <LayoutDashboard size={14} aria-hidden />
                <span>{displayTitle(b)}</span>
                <span className="whoop-tree-count">{canvasFromDoc(state.docs[b.id]).nodes.length}</span>
              </button>
            ))}
          </div>
          </Collapse>
        )}
        {!effCollapsed && trashRoots.length > 0 && (
          <>
            <div className="whoop-files-head">{sectionHead('trash', 'Trash', trashRoots.length)}</div>
            <Collapse open={sections.trash}>
              <div className="whoop-canvases">
                {trashRoots.map((page) => (
                  <div key={page.id} className="whoop-canvas-row">
                    <span>{trashRowLabel(state, page, getSession().unreadable)}</span>
                    <button
                      aria-label={`Restore ${trashRowLabel(state, page, getSession().unreadable)}`}
                      title="Restore from trash"
                      onClick={() => restoreTrashed(page)}
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </Collapse>
          </>
        )}
        {vaultSwitcher}
        <button
          className={`whoop-nav-settings${screen === 'settings' ? ' on' : ''}`}
          aria-label="Settings"
          title="Settings"
          onClick={() => goScreen('settings')}
        >
          <Settings size={16} aria-hidden />
          {!effCollapsed && <span>Settings</span>}
        </button>
      </aside>
      {leftDocked && (
        <div
          className="whoop-rail-drag"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={leftBounds.min}
          aria-valuemax={leftBounds.max}
          aria-valuenow={effectiveRailWidth}
          tabIndex={0}
          onPointerDown={dragRail}
          onKeyDown={(e) =>
            onDividerKeyDown('left', e, effectiveRailWidth, leftBounds, setRailWidth, RAIL_WIDTH_KEY)
          }
        />
      )}
      {!focus && (railOverlay || rightOverlay) && (
        <div
          className="ww-layout-backdrop"
          aria-hidden
          onClick={() => setOverlayOpen({ left: false, right: false })}
        />
      )}
      <DotNav items={dotItems} />
      {searchOpen && (
        <SearchOverlay
          pages={evidence.map((p) => ({
            id: p.id,
            title: displayTitle(p),
            // S7 (0432 D1): encrypted/unreadable bodies are not a
            // search oracle — title stays findable, text does not
            text: p.encrypted || getSession().unreadable.has(p.id) ? '' : docText(state.docs[p.id]),
          }))}
          onClose={() => setSearchOpen(false)}
          onOpen={(id) => {
            const target = state.pages[id];
            setSearchOpen(false);
            if (target) openDoc(target);
          }}
        />
      )}
      <main className="whoop-main">
        <header className="whoop-top" data-tauri-drag-region>
          <div className="whoop-top-capsule" data-tauri-drag-region>
          <span className="whoop-history">
            <button className="whoop-icon-btn" aria-label="Back" title="Back" disabled={historyAt === 0} onClick={() => stepHistory(-1)}>
              <ArrowLeft size={16} aria-hidden />
            </button>
            <button
              className="whoop-icon-btn"
              aria-label="Forward"
              title="Forward"
              disabled={historyAt >= history.length - 1}
              onClick={() => stepHistory(1)}
            >
              <ArrowRight size={16} aria-hidden />
            </button>
          </span>
          <SyntheticCapsule synthetic={syntheticVault} />
          {screen === 'doc' && open && (
            <span className="whoop-top-doc-title" title={displayTitle(open)}>
              {displayTitle(open)}
            </span>
          )}
            <span className="whoop-top-spacer" />
          <SaveStatusIcon state={saveStatus.state} />
          {!readOnly && (
          <button
            className="whoop-icon-btn"
            aria-label="Save as"
            title={open ? `Save “${displayTitle(open)}” as Markdown` : 'Save as — open a document first'}
            disabled={!open}
            onClick={() => {
              if (!open) return;
              void (async () => {
                // wave5: egress gate — broken chain / pending revision
                // blocks export; filename goes through safeFileName
                const revisions = await new RevisionStore({
                  read: () => getSession().readMeta(REVISIONS_FILE),
                  write: (next) => getSession().writeMeta(REVISIONS_FILE, next),
                }).load(open.id).catch(() => null);
                const gate = await exportGate(log, Boolean(revisions?.pending));
                if (!gate.ok) {
                  setLogError(gate.reason);
                  return;
                }
                const name = `${safeFileName(displayTitle(open))}.md`;
                // wave8: intent line lands before the file does; a
                // cancelled dialog records a cancel (wave7), and an
                // outcome-append failure still leaves the intent line
                // proving the egress attempt
                try {
                  const result = await recordedExport(
                    log,
                    logSummary(open, `Export started: “${name}”`, (level) => `Export started (filename withheld at level ${level})`),
                    () => saveFile(name, docText(state.docs[open.id]), 'text/markdown'),
                    (saved) => logSummary(open,
                      saved ? `Saved as “${name}”` : `Save as “${name}” cancelled — nothing exported`,
                      (level) => saved ? `Saved as Markdown (filename withheld at level ${level})` : `Save as cancelled — nothing exported (filename withheld at level ${level})`),
                  );
                  if (!result.outcomeRecorded)
                    setLogError('The file was saved, but the export outcome could not be recorded — the export intent line is in the disclosure log.');
                } catch (error) {
                  setLogError(`Export blocked: the disclosure intent line could not be recorded (${error instanceof Error ? error.message : String(error)}). Nothing was exported.`);
                }
                void refreshLog();
              })();
            }}
          >
            <SaveAll size={16} aria-hidden />
          </button>
          )}
          <AaPopover
            typography={appearance.typography}
            onChange={updateTypography}
            skin={appearance.skin}
            onSkinChange={(skin) => setAppearance(selectSkinPreset(appearance, skin))}
            theme={appearance.theme}
            onThemeChange={(theme) => setAppearance({ ...appearance, theme })}
          />
          <FocusToggle focus={focus} onChange={setFocus} />
          </div>
          {webDemo && (
            <span className="whoop-capsule whoop-clock-badge" role="status"
              title="Read-only judge demo: synthetic case, nothing stored in this browser">
              Read-only demo
            </span>
          )}
          {/* the one operable AI-mode switch in the app (Settings keeps
              its own); the right rail shows a read-only mode note */}
          {!readOnly && (
            <span className={`whoop-mode-pill${aiMode === 'local' ? ' is-local' : ''}`}>
              <AiModeSwitch mode={aiMode} onToggle={toggleAiMode}
                localityLabel={providerLocalityLabel(aiMode, readAiConfig())} />
            </span>
          )}
          <button
            className="whoop-icon-btn whoop-panel-toggle"
            aria-label="Toggle side panel"
            aria-expanded={rightShown && !focus}
            title={focus ? 'Show AI panel (leaves focus)' : rightShown ? 'Hide AI panel' : 'Show AI panel'}
            onClick={toggleRightFrame}
          >
            <PanelRight size={17} aria-hidden />
          </button>
        </header>
        {logError && screen !== 'disclosure' && (
          <p className="whoop-error" role="alert">{logError}</p>
        )}
        {crossTabNotice && (
          <p className="whoop-error" role="alert">
            {crossTabNotice}{' '}
            <button className="whoop-link" onClick={() => setCrossTabNotice('')}>Dismiss</button>
          </p>
        )}
        {/* called, not mounted: a nested component type remounts on every
            work-clock tick and would drop the filter/view state inside */}
        {screen === 'chronology' && Chronology()}
        {screen === 'canvas' && (
          <CanvasScreen
            suggestion={suggestionFor('canvas')}
            state={state}
            unreadable={getSession().unreadable}
            boardId={canvasBoardId}
            onBoardChange={setCanvasBoardId}
            readOnly={readOnly}
            onCreate={(title) => createCanvas(title)}
            onRename={(id, title) => guardedEdit(() => { const r = run({ type: 'page.rename', id, title, now: Date.now() }); if (r.ok) record('edit', logSummary(state.pages[id], `Canvas renamed to "${title}"`, (level) => `Canvas renamed (name withheld at level ${level})`)); })}
            onSave={(title) => record('edit', logSummary(canvasBoardId ? state.pages[canvasBoardId] : null, `Canvas: "${title}" layout updated`, (level) => `Canvas layout updated (name withheld at level ${level})`))}
            onAddCard={(boardId) =>
              guardedEdit(() => {
                const board = state.pages[boardId];
                const doc = addCardToCanvas(state.docs[boardId], {
                  kind: 'text',
                  text: 'New card — double-click to edit',
                });
                const r = run({ type: 'page.setDoc', id: boardId, doc: doc as never, now: Date.now() });
                if (r.ok)
                  record(
                    'create',
                    logSummary(board, `Canvas: card manually added to "${board ? displayTitle(board) : 'canvas'}" (Manual · no AI invoked)`, (level) => `Canvas: card manually added (board name withheld at level ${level}) (Manual · no AI invoked)`),
                  );
              })
            }
            onOpenPage={(id) => {
              const target = state.pages[id];
              if (target) openDoc(target);
            }}
          />
        )}
        {screen === 'files' && (
          <FileCenter
            tree={tree}
            target={centerTarget ?? ROOT_TARGET}
            openId={openId}
            onNavigate={openCenter}
            onOpenDoc={openDoc}
            onImportJob={readOnly ? undefined : importExhibitJob}
            onMoveExhibits={readOnly ? undefined : moveExhibits}
          />
        )}
        {screen === 'timetable' && Timetable()}
        {screen === 'disclosure' && Disclosure()}
        {screen === 'settings' && (
          <SettingsPanel appearance={appearance} onAppearanceChange={setAppearance}
            aiMode={aiMode} onAiModeChange={readOnly ? undefined : (m) => { if (m !== aiMode) toggleAiMode(); }}
            demoClock={demoClock} onDemoClockChange={readOnly ? undefined : setClock}
            focus={focus} onFocusChange={setFocus}
            railCollapsed={railCollapsed} onRailCollapsedChange={(c) => { if (c !== railCollapsed) toggleRail(); }}
            rightPanelOpen={rightOpen} onRightPanelOpenChange={setRightOpen}
            disclosure={{ entries: entries.length, chainOk, onOpen: () => goScreen('disclosure') }}
            vaultLabel={vaultLabel} synthetic={syntheticVault} />
        )}
        {screen === 'doc' && open && (
          <>
          <DocRibbon
            key={`ribbon-${open.id}`}
            editor={docEditor}
            readOnly={docReadOnly}
            docMode={docMode}
            onDocModeChange={docReadOnly ? undefined : (m) => setDocModeState({ id: open.id, mode: m })}
            docTitle={displayTitle(open)}
            docText={openPlainText}
            headingsCount={openHeadings.length}
            outlineOpen={docOutlineOpen}
            onToggleOutline={() => setDocOutlineState({ id: open.id, open: !docOutlineOpen })}
            fontSize={appearance.typography.fontSize}
            onFontSize={(fontSize) => updateTypography({ ...appearance.typography, fontSize })}
            wideWidth={wideDocWidth}
            onToggleWideWidth={() =>
              updateTypography({ ...appearance.typography, measureCh: wideDocWidth ? 72 : 104 })
            }
            onFind={triggerDocFind}
            onCopy={(text, label) =>
              recordedCopy(label, async () => {
                await navigator.clipboard.writeText(text);
                return true;
              })
            }
          />
          <div
            className="whoop-doc-wrap"
            data-outline={docOutlineOpen ? 'open' : 'closed'}
            data-doc-width={wideDocWidth ? 'wide' : 'normal'}
          >
          <DocScreen
            key={open.id}
            readOnly={effectiveDocReadOnly}
            page={open}
            doc={state.docs[open.id]}
            onEditorReady={handleDocEditorReady}
            backlinks={(() => {
              // bidirectional index, local scope (owner's view, the
              // backlinksTo口径): body links plus chronology/timetable
              // [[source]] and other property references, each with
              // its ¶/field locator; own-document revisions are not
              // "linked from" and stay in the revision rail
              const refs = referencedBy(
                buildCrossRefIndex(state, { scope: 'local', unreadable: getSession().unreadable }),
                open.id,
              ).filter((e) => e.sourceId !== open.id);
              const grouped = new Map<string, { id: string; title: string; contexts: string[] }>();
              for (const e of refs) {
                const where =
                  e.locator.kind === 'field' ? e.locator.field : `¶${e.locator.paragraph ?? ''}`;
                const row = grouped.get(e.sourceId) ?? { id: e.sourceId, title: e.sourceTitle, contexts: [] };
                row.contexts.push(`${where} · ${e.context}`);
                grouped.set(e.sourceId, row);
              }
              return [...grouped.values()];
            })()}
            onOpen={(id) => {
              const target = state.pages[id];
              if (!target || getSession().unreadable.has(target.id)) return;
              const name = displayTitle(target).trim().toLowerCase();
              if (target.kind === 'database' && name === 'chronology') {
                goScreen('chronology');
              } else if (target.kind === 'database' && name === 'timetable') {
                goScreen('timetable');
              } else if (target.kind === 'canvas') {
                setCanvasBoardId(target.id);
                goScreen('canvas');
              } else if (name === 'disclosure log') {
                goScreen('disclosure');
              } else if (target.kind === 'page' && name === 'evidence') {
                openCenter({ folderId: target.id, groupId: null });
              } else {
                openDoc(target);
              }
            }}
            onCommit={(prev, next) => {
              if (docReadOnly) return;
              record('edit', logSummary(open, `Document: "${displayTitle(open)}" edited`, (level) => `Document edited (title withheld at level ${level})`));
              typingRef.current?.(docText(prev), docText(next));
            }}
          />
          <DocRevisions key={`rev-${open.id}`} page={open} synthetic={vaultIsSynthetic(state)} readOnly={effectiveDocReadOnly} outlineOpen={docOutlineOpen} text={openPlainText}
            fontSize={appearance.typography.fontSize}
            onFontSize={(fontSize) => updateTypography({ ...appearance.typography, fontSize })}
            headings={openHeadings}
            registerTyping={registerTyping}
            onDowngrade={(claim) => guardedEdit(() => {
              // D2: rewrite every classification bag quarantine touched
              // (extra + properties), not extra alone
              const fields = downgradedClassificationFields(open, claim);
              const r = run({ type: 'page.setFields', id: open.id, extra: fields.extra, properties: fields.properties, now: Date.now() });
              if (r.ok) record('classification.downgraded', logSummary(open, `Document: "${displayTitle(open)}" manually downgraded from L3 to ${claim} (imported claim)`, (level) => `Document manually downgraded from L3 to ${claim} (title withheld at level ${level})`));
            })}
            onEvent={(kind, ids, actor) => recordAs(actor, kind, logSummary(open, `${kind} in "${displayTitle(open)}"${ids}`, (level) => `${kind} (title withheld at level ${level})${ids}`))}
            onResolveText={async (targetPlain, kind, ids, conflict) => {
              if (docReadOnly)
                return {
                  status: 'rejected',
                  reason: readOnly
                    ? 'Read-only web demo — revisions are decided in the desktop app. Nothing was written.'
                    : 'Original evidence is read-only — revisions cannot be written to an original document. Nothing was written.',
                };
              // wave9: flush the editor's 250ms-debounced commit first —
              // deciding against the pre-keystroke vault doc and writing
              // it back made the editor's external-doc sync wipe the
              // uncommitted typing (or the late commit overwrote the
              // decision). The flush itself feeds the typing handler,
              // which coalesces into the pending revision being decided.
              commitEditors();
              // A gate first: a broken disclosure log blocks the write-back
              if (!(await logWritable()))
                return { status: 'rejected', reason: 'Disclosure log does not verify; revision was not written. Nothing was overwritten.' };
              // flush again after the async gate: keystrokes typed while
              // it verified are included, and from here to the write
              // there is no await for more to slip in
              commitEditors();
              const latest = getState();
              const doc = latest.docs[open.id];
              const currentPlain = docText(doc);
              if (conflict(currentPlain)) {
                const reason =
                  'The document changed while this revision was pending, so it was not applied over your later edits. It remains pending — undo the later edits or decide again once the text matches.';
                recordAs('system', 'revision.blocked', logSummary(open, `Revision blocked in "${displayTitle(open)}": ${reason}`, (level) => `Revision blocked (title withheld at level ${level}): ${reason}`));
                return { status: 'conflict', reason };
              }
              if (currentPlain === targetPlain) {
                // AI reject / user-typing accept: vault already reads
                // as decided; log the decision, write nothing
                record(kind, logSummary(open, `${kind} in "${displayTitle(open)}"${ids}`, (level) => `${kind} (title withheld at level ${level})${ids}`));
                return { status: 'applied' };
              }
              const nextDoc = doc ? applyPlainTextChangeToDoc(doc, currentPlain, targetPlain) : null;
              if (!nextDoc) {
                const reason = 'The changed span could not be located exactly once in the current document. Nothing was written.';
                recordAs('system', 'revision.blocked', logSummary(open, `Revision blocked in "${displayTitle(open)}": ${reason}`, (level) => `Revision blocked (title withheld at level ${level}): ${reason}`));
                return { status: 'conflict', reason };
              }
              const r = run({ type: 'page.setDoc', id: open.id, doc: nextDoc as never, now: Date.now() });
              if (!r.ok) return { status: 'conflict', reason: r.error };
              record(kind, logSummary(open, `${kind} in "${displayTitle(open)}"${ids}`, (level) => `${kind} (title withheld at level ${level})${ids}`));
              return { status: 'applied' };
            }} />
          </div>
          </>
        )}
      </main>
      {rightDocked && (
        <div
          className="whoop-right-drag"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize side panel"
          aria-valuemin={rightBounds.min}
          aria-valuemax={rightBounds.max}
          aria-valuenow={effectiveRightWidth}
          tabIndex={0}
          onPointerDown={dragRight}
          onKeyDown={(e) =>
            onDividerKeyDown('right', e, effectiveRightWidth, rightBounds, setRightWidth, RIGHT_WIDTH_KEY)
          }
        />
      )}
      <div
          ref={rightWrapRef}
          className={`whoop-right-wrap whoop-right${rightShown && !focus ? '' : ' is-closed'}`}
          aria-hidden={!rightShown || focus || undefined}
          style={{ '--w-right-w': `${effectiveRightWidth}px` } as React.CSSProperties}
        >
          <RightPanelTabs
          chat={chat} busy={asking} aiMode={aiMode}
          reminders={deriveThreeQuestions(state, today).map((q) => ({
            label: `${q.question} — ${q.detail}`,
            screen: q.screen,
            sources: q.sources.filter((s) => s.docId).map((s) => ({ docId: s.docId, title: s.title })),
          }))}
          remindersSource="rules"
          onReminder={(scr) => goScreen(scr)}
          disclosureEntries={entries} chainOk={chainOk}
          onCopyText={(text, label) =>
            recordedCopy(label, async () => {
              await navigator.clipboard.writeText(text);
              return true;
            })
          }
          onOpenDisclosure={() => goScreen('disclosure')}
          notesText={docText(state.docs[pageByTitle(state, 'Tribunal Notes')?.id ?? ''])}
          onSaveNote={readOnly ? undefined : (text) => guardedEdit(() => {
            const existing = pageByTitle(state, 'Tribunal Notes');
            const id = existing?.id ?? newId();
            if (!existing) run({ type: 'page.create', id, parentId: null, now: Date.now(), title: 'Tribunal Notes' });
            const doc = { type: 'doc', content: text.split(/\n\n+/).filter(Boolean).map((para) => ({ type: 'paragraph', content: [{ type: 'text', text: para }] })) };
            const result = run({ type: 'page.setDoc', id, doc: doc as never, now: Date.now() });
            if (result.ok) record('edit', 'Tribunal Notes updated from side panel');
          })}
          compareDocs={evidence.map((pg) => ({ id: pg.id, title: displayTitle(pg), text: docText(state.docs[pg.id]) }))}
          onOpenDoc={(id) => { const t = state.pages[id]; if (t) openDoc(t); }}
          pendingQuote={quote} onQuoteConsumed={() => setQuote(null)}
          onClose={() => {
            if (mode === 'wide') setRightOpen(false);
            else setOverlayOpen((o) => ({ ...o, right: false }));
          }}
          onAsk={async (question, ctx) => {
            if (ctx.isMainThread) { ask(question, false, ctx.quote); return; }
            const { history, historyUnavailable } = await getSession()
              .allSnapshots()
              .then(
                (snapshots) => ({ history: snapshots, historyUnavailable: false }),
                () => ({ history: [], historyUnavailable: true }),
              );
            const result = await askAi({ state, question, mode: aiMode, log, quote: ctx.quote, unreadable: getSession().unreadable, history, historyUnavailable });
            void refreshLog();
            return { role: 'ai' as const, text: result.answer, result };
          }}
          />
      </div>
      {fileMenu && (
        <FileContextMenu x={fileMenu.x} y={fileMenu.y} title={displayTitle(fileMenu.page)}
          items={fileMenuItems(fileMenu.page, { folder: fileMenu.folder, moveTargets: folderMoveTargets(), readOnly })}
          onClose={() => setFileMenu(null)}
          onAction={(action) => {
            const page = fileMenu.page;
            if (action === 'open') openDoc(page);
            else if (action === 'new-file') startCreate(page.id, false);
            else if (action === 'new-folder') startCreate(page.id, true);
            else if (action === 'rename') {
              const next = window.prompt('Rename', displayTitle(page));
              if (next && next.trim()) {
                const err = checkRename(pages, page.id, next.trim());
                if (err) setCreateError(err);
                else guardedEdit(() => { const r = run({ type: 'page.rename', id: page.id, title: next.trim(), now: Date.now() }); if (r.ok) record('edit', logSummary(page, `Renamed to "${next.trim()}"`, (level) => `Renamed (name withheld at level ${level})`)); });
              }
            } else if (action === 'duplicate') guardedEdit(() => { const r = run({ type: 'page.duplicate', id: page.id, newId: newId(), now: Date.now() }); if (r.ok) record('create', logSummary(page, `Duplicated "${displayTitle(page)}"`, (level) => `Duplicated a page (title withheld at level ${level})`)); });
            else if (action === 'toggle-favorite') guardedEdit(() => run({ type: 'page.setFavorite', id: page.id, favorite: !page.favorite }));
            else if (action.startsWith('move-to:')) void moveExhibits([page.id], action.slice('move-to:'.length));
            else if (action === 'move-to-root') guardedEdit(() => { const r = run({ type: 'page.move', id: page.id, parentId: null }); if (r.ok) record('edit', logSummary(page, `Moved "${displayTitle(page)}" to vault root`, (level) => `Moved a page to vault root (title withheld at level ${level})`)); });
            else if (action === 'trash') { if (window.confirm(`Move "${displayTitle(page)}" to trash?`)) guardedEdit(() => { const r = run({ type: 'page.trash', id: page.id, now: Date.now() }); if (r.ok) record('edit', logSummary(page, `Trashed "${displayTitle(page)}"`, (level) => `Trashed a page (title withheld at level ${level})`)); }); }
            else if (action === 'copy-citation')
              void recordedCopy('citation title to clipboard', async () => {
                await navigator.clipboard.writeText(displayTitle(page));
                return true;
              });
          }} />
      )}
    </div>
  );

  function Select({
    row,
    parent,
    propKey,
    screenName,
  }: {
    row: PageMeta;
    parent: PageMeta | undefined;
    propKey: string;
    screenName: string;
  }) {
    const value = String(row.properties[propKey] ?? '');
    // read-only demo: plain label, not a disabled select that still
    // looks clickable (Raymond acceptance residual 2026-12-25)
    if (readOnly)
      return (
        <span className="whoop-select-label" aria-label={`${displayTitle(row)} ${propKey}`}>
          {propLabel(row, parent, propKey) || value}
        </span>
      );
    return (
      <select
        className="whoop-select"
        aria-label={`${displayTitle(row)} ${propKey}`}
        value={value}
        onChange={(e) => editProp(screenName, row, parent, propKey, e.target.value)}
      >
        {optionsOf(parent, propKey).map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }

  function Chronology() {
    const parent = pageByTitle(state, 'Chronology');
    const rows = rowsOfTitle(state, 'Chronology');
    return (
      <ChronologyView
        readOnly={readOnly}
        rows={rows}
        parent={parent}
        suggestion={suggestionFor('chronology')}
        work={workTime}
        onAdd={readOnly ? undefined : ({ title, date, party, status, source, amount }) => {
          if (!parent) return;
          guardedEdit(() => {
            const properties: Record<string, PropValue> = { date, party, status };
            if (source) properties.source = source.startsWith('[[') ? source : `[[${source}]]`;
            if (amount !== null) properties.amount = amount;
            const result = run({
              type: 'page.create',
              id: newId(),
              parentId: parent.id,
              now: Date.now(),
              title: `${date} ${title}`,
              properties,
            });
            if (result.ok)
              record('create', logSummary(parent, `Chronology: manually added "${title}" on ${date} (Manual · no AI invoked)`, (level) => `Chronology: manually added a row (title and date withheld at level ${level}) (Manual · no AI invoked)`));
          });
        }}
        onOpenRow={openDoc}
        onOpenSource={openByTitle}
        hasSource={hasReadableTitle}
        detailText={(r) => docText(state.docs[r.id])}
        renderSelect={(r, propKey) => (
          <Select row={r} parent={parent} propKey={propKey} screenName="Chronology" />
        )}
        renderDate={(r, value, label) => (
          <DateCell
            value={value}
            label={label}
            readOnly={readOnly} onChange={(v) => editProp('Chronology', r, parent, 'date', v)}
          />
        )}
      />
    );
  }

  function Timetable() {
    const parent = pageByTitle(state, 'Timetable');
    const rows = rowsOfTitle(state, 'Timetable');
    return (
      <TimetableView
        readOnly={readOnly}
        rows={rows}
        parent={parent}
        today={today}
        demoClock={demoClock}
        onClock={setClock}
        suggestion={suggestionFor('timetable')}
        work={workTime}
        onAdd={readOnly ? undefined : ({ title, due, stage, owner }) => {
          if (!parent) return;
          guardedEdit(() => {
          const result = run({
            type: 'page.create',
            id: newId(),
            parentId: parent.id,
            now: Date.now(),
            title,
            properties: { due, stage, owner, status: 'todo', milestone: false },
          });
          if (result.ok)
            record('create', logSummary(parent, `Timetable: manually added "${title}" due ${due} (Manual · no AI invoked)`, (level) => `Timetable: manually added a row (title and due date withheld at level ${level}) (Manual · no AI invoked)`));
          });
        }}
        renderSelect={(r, propKey) => (
          <Select row={r} parent={parent} propKey={propKey} screenName="Timetable" />
        )}
        renderDate={(r, value, label) => (
          <DateCell
            value={value}
            label={label}
            readOnly={readOnly} onChange={(v) => editProp('Timetable', r, parent, 'due', v)}
          />
        )}
      />
    );
  }

  function Disclosure() {
    const actorLabel: Record<string, string> = { user: 'You', ai: 'AI', system: 'System' };
    const kindLabel: Record<string, string> = {
      edit: 'Edit',
      create: 'Created',
      export: 'Export',
      'ai.ask': 'AI question',
      'ai.result': 'AI answer',
      'demo.seed': 'Demo seed',
    };
    const exportLog = async () => {
      // wave5: no stale fallback — an unreadable log blocks its own
      // export instead of rendering the screen's old subset as truth;
      // a broken chain likewise (the export line could not be recorded)
      const gate = await exportGate(log, false);
      if (!gate.ok) {
        setLogError(gate.reason);
        return;
      }
      // wave8: intent first (it is included in the exported log),
      // then save, then the outcome line
      try {
        const result = await recordedExport(
          log,
          'Export started: “Disclosure Log.md”',
          async () => saveFile('Disclosure Log.md', disclosureMarkdown(await log.entries(), true), 'text/markdown'),
          (saved) => saved ? 'Disclosure log exported as Disclosure Log.md' : 'Disclosure log export cancelled — nothing exported',
        );
        if (!result.outcomeRecorded)
          setLogError('The disclosure log file was saved, but the export outcome could not be recorded — the export intent line is in the log.');
      } catch (error) {
        setLogError(`Export blocked: the disclosure intent line could not be recorded (${error instanceof Error ? error.message : String(error)}). Nothing was exported.`);
      }
      void refreshLog();
    };
    return (
      <section>
        <div className="whoop-disc-head">
          <Lock size={20} aria-hidden />
          <h1>Disclosure</h1>
          <span className="whoop-readonly-badge" title="Append-only audit record — entries cannot be added, edited or deleted here">
            <Lock size={12} aria-hidden /> Read-only
          </span>
        </div>
        {suggestionFor('disclosure')}
        <div className="whoop-card">
          <p className="whoop-muted">
            Append-only · {entries.length} entr{entries.length === 1 ? 'y' : 'ies'} · hash chain{' '}
            {chainOk === null ? 'checking…' : chainOk ? 'verified' : 'BROKEN'} · times are the real clock{' '}
            <button className="whoop-export-btn" onClick={() => void exportLog()} title="Export Disclosure Log.md">
              <Download size={14} aria-hidden /> Export
            </button>
          </p>
          {logError && <p className="whoop-error">{logError}</p>}
          {disclosureStatus === 'missing-anchor' && (
            <p className="whoop-error" role="alert">
              Legacy log without a tail anchor — edits stay blocked. Re-anchoring records the
              current tail ({entries.length} entries) as trusted; this cannot be distinguished
              from a truncated log whose anchor was deleted.{' '}
              <button
                className="whoop-capsule"
                onClick={() => {
                  if (!window.confirm(`Re-anchor this legacy disclosure log at its current tail (${entries.length} entries)? This is recorded in the log itself.`)) return;
                  void log.reanchorLegacy()
                    .then(() => { setLogError(''); return refreshLog(); })
                    .catch((error: unknown) => setLogError(`Re-anchor refused: ${error instanceof Error ? error.message : String(error)}`));
                }}
              >
                Re-anchor legacy log
              </button>
            </p>
          )}
          {entries.length === 0 ? (
            <p className="whoop-muted">No disclosure entries yet — this log is read-only.</p>
          ) : (
            <div className="whoop-table-wrap">
            <table className="whoop-table whoop-disclosure-table">
              <thead>
                <tr>
                  <th className="whoop-disc-seq">#</th>
                  <th className="whoop-disc-time">Time</th>
                  <th className="whoop-disc-actor">Actor</th>
                  <th className="whoop-disc-kind">Action</th>
                  <th>Details</th>
                  <th className="whoop-disc-hash">Hash</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.seq}>
                    <td>{e.seq}</td>
                    <td>{e.ts.slice(0, 16).replace('T', ' ')}</td>
                    <td title={e.actor}>{actorLabel[e.actor] ?? e.actor}</td>
                    <td title={e.kind}>{kindLabel[e.kind] ?? e.kind}</td>
                    <td className="whoop-disc-detail">{e.summary}</td>
                    <td className="whoop-hash" title={e.hash}>
                      {e.hash.slice(0, 8)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>
      </section>
    );
  }
}
