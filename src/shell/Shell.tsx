import {
  CalendarClock,
  Download,
  ListOrdered,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  LayoutDashboard,
  Plus,
  Lightbulb,
  PanelRight,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  Vault,
  X,
} from 'lucide-react';
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { backlinksTo } from '../core/links';
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, PropValue, WorkspaceState } from '../core/model';
import { getSession, run, useSaveStatus, useWorkspace } from '../app/workspace';
import { newId, saveFile } from '../app/platform/files';
import {
  DEFAULT_DEMO_DATE,
  REAL_TODAY,
  SCREENS,
  FOLDER_MARK,
  canvasPages,
  checkNewName,
  fileTree,
  daysUntil,
  demoToday,
  docText,
  dueToday,
  fmtDate,
  naturalTitle,
  stripDatePrefix,
  livePages,
  nextMilestone,
  optionsOf,
  overdue,
  pageByTitle,
  propLabel,
  rowsOfTitle,
  sourceLinks,
  todayKey,
} from './data';
import type { FileNode, Screen } from './data';
import { DISCLOSURE_ANCHOR_FILE, DISCLOSURE_FILE, DisclosureLog, disclosureMarkdown } from './disclosure';
import type { DisclosureActor, DisclosureEntry } from './disclosure';
import { askAi } from './ai';
import type { AiMode, AskResult } from './ai';
import { RightPanelTabs } from './rightpanel';
import type { RpQuote } from './rightpanel';
import { AaPopover, FocusHint, FocusToggle, SettingsPanel, useAppearance, useFocusMode } from './SettingsPanel';
import { CanvasTabs, CanvasEmptyGuide, emptyCanvasDoc, nextCanvasTitle } from './canvasTabs';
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
import { RevisionBar } from './RevisionBar';
import { applySuggestion, plainText as revisionPlainText } from './trackchanges';
import { FileContextMenu, EvidenceBadge } from './FileContextMenu';
import { fileMenuItems, canDrop, checkRename } from './fileops';
import { readSession, writeSession, decideRestore } from './session';
import { deriveThreeQuestions } from './threeQuestions';
import './shell.css';
import './polish-layout.css';
import './polish-nav.css';
import {
  effectiveRailCollapsed,
  gridColumns,
  layoutMode,
  leftRailOverlay,
  rightRailOverlay,
} from './shellLayout';
import { applyRevision } from './revisionApply';
import type { RevisionRequest } from './revisionApply';

// engine components, reused as-is: canvas drag/layout save and the page
// editor both write back through page.setDoc into the vault files
const CanvasView = lazy(() =>
  import('../app/components/CanvasView').then((m) => ({ default: m.CanvasView })),
);
const PageEditor = lazy(() => import('../app/editor/PageEditor').then((m) => ({ default: m.PageEditor })));

const DEMO_CLOCK_KEY = 'whoop-demo-today';
const RAIL_WIDTH_KEY = 'whoop-rail-width';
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

function readRailWidth(): number {
  try {
    const v = Number(localStorage.getItem(RAIL_WIDTH_KEY));
    return v >= 200 && v <= 420 ? v : 280;
  } catch {
    return 280;
  }
}
const AI_MODE_KEY = 'whoop-ai-mode';

function readAiMode(): AiMode {
  try {
    return localStorage.getItem(AI_MODE_KEY) === 'local' ? 'local' : 'demo';
  } catch {
    return 'demo';
  }
}

export interface ChatMessage {
  role: 'user' | 'ai';
  text: string;
  result?: AskResult;
}

function readDemoClock(): string {
  try {
    const stored = localStorage.getItem(DEMO_CLOCK_KEY);
    if (stored === REAL_TODAY) return '';
    return stored ?? DEFAULT_DEMO_DATE;
  } catch {
    return DEFAULT_DEMO_DATE;
  }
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
  state,
  boardId,
  onBoardChange,
  onSave,
  onOpenPage,
  onCreate,
  onRename,
}: {
  state: WorkspaceState;
  boardId: string | null;
  onBoardChange: (id: string | null) => void;
  onSave: (title: string) => void;
  onOpenPage: (id: string) => void;
  onCreate: (title: string) => string | null;
  onRename: (id: string, title: string) => void;
}) {
  const boards = canvasPages(state);
  const activeId = boardId;
  const setActiveId = onBoardChange;
  const active = boards.find((b) => b.id === activeId) ?? boards[0];
  const cardCount = (id: string) => canvasFromDoc(state.docs[id]).nodes.length;
  return (
    <section className="whoop-canvas-screen">
      <h1>Canvas{active ? <span className="whoop-muted whoop-board-name"> {displayTitle(active)}</span> : null}</h1>
      <CanvasTabs
        canvases={boards.map((b) => ({ id: b.id, title: displayTitle(b), cardCount: cardCount(b.id) }))}
        activeId={active?.id ?? null}
        onSelect={setActiveId}
        onCreate={(title) => { const id = onCreate(nextCanvasTitle(boards.map((b) => displayTitle(b)), title)); if (id) setActiveId(id); }}
        onRename={onRename}
      />
      {active ? (
        <div className="whoop-canvas-frame" key={active.id} style={{ position: 'relative' }}>
          <Suspense fallback={<div className="whoop-muted">Loading canvas…</div>}>
            <CanvasView pageId={active.id} doc={state.docs[active.id]} editable
              onSave={() => onSave(displayTitle(active))} onOpenPage={onOpenPage} />
          </Suspense>
          {cardCount(active.id) === 0 && <CanvasEmptyGuide overlay />}
        </div>
      ) : <p className="whoop-muted">No canvas yet — use + to create one.</p>}
    </section>
  );
}

function DocScreen({
  page,
  doc,
  backlinks,
  onOpen,
  onCommit,
}: {
  page: PageMeta;
  doc: DocNode | undefined;
  backlinks: { id: string; title: string; contexts: string[] }[];
  onOpen: (id: string) => void;
  onCommit: () => void;
}) {
  const firstHeading = doc?.content?.find((n) => n.type === 'heading');
  return (
    <article className="whoop-doc">
      {/* the editor carries the document's own heading; the shell title is
          a small breadcrumb, not a second headline */}
      {firstHeading ? <div className="whoop-doc-crumb">{displayTitle(page)}</div> : <h1>{displayTitle(page)}</h1>}
      <div className="whoop-editor">
        <Suspense fallback={<pre>{docText(doc) || '(empty)'}</pre>}>
          <PageEditor
            pageId={page.id}
            doc={doc ?? { type: 'doc', content: [{ type: 'paragraph' }] }}
            editable
            find={null}
            onExitTop={() => {}}
            onDirty={() => {}}
            onCommit={onCommit}
          />
        </Suspense>
      </div>
      {backlinks.length > 0 && (
        <div className="whoop-card">
          <h2>Linked from</h2>
          {backlinks.map((b) => (
            <div key={b.id} className="whoop-backlink">
              <button className="whoop-link" onClick={() => onOpen(b.id)}>
                {b.title}
              </button>
              {b.contexts[0] && <span className="whoop-muted"> — {b.contexts[0]}</span>}
            </div>
          ))}
        </div>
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
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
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
function DocRevisions({ page, text, onEvent, onApply }: {
  page: PageMeta; text: string;
  onEvent: (summary: string, actor: DisclosureActor) => void;
  /** E transaction (S52) behind A's disclosure gate (S11): resolves
   *  refused when stale/unsafe or the log does not verify */
  onApply: (request: RevisionRequest) => Promise<{ status: string; reason?: string }>;
}) {
  const [marked, setMarked] = useState<string | null>(null);
  const [pending, setPending] = useState<{ baseVersion: number; baseText: string; from: string; to: string } | null>(null);
  const [notice, setNotice] = useState('');
  const current = marked ?? text;
  const suggest = () => {
    const candidate = REVISION_CANDIDATES.find((c) => current.includes(c.from));
    const r = candidate
      ? applySuggestion(current, candidate.from, candidate.to, 'AI', { source: 'ai', note: 'Attribution is disputed; do not pre-find the fact.' })
      : { ok: false as const, text: current };
    if (r.ok && candidate) {
      setMarked(r.text);
      setPending({ baseVersion: page.updatedAt, baseText: revisionPlainText(current), from: candidate.from, to: candidate.to });
      setNotice('');
      onEvent(`AI revision suggested in "${displayTitle(page)}": attribution wording`, 'ai');
    } else {
      setNotice('Nothing to suggest here — the attribution wording was not found.');
    }
  };
  const resolve = async (next: string) => {
    if (!pending) return;
    const plain = revisionPlainText(next);
    if (plain === pending.baseText) {
      // rejected: the vault document already says this; write nothing
      setMarked(null);
      setPending(null);
      return;
    }
    const result = await onApply({
      requestId: `rev-${page.id}-${pending.baseVersion}`,
      documentId: page.id,
      baseVersion: pending.baseVersion,
      actor: 'ai',
      from: pending.from,
      to: pending.to,
    });
    setMarked(null);
    setPending(null);
    setNotice(result.status === 'applied' ? '' : (result.reason ?? 'Revision was not applied.'));
  };
  return (
    <div style={{ marginTop: 16 }}>
      <button className="whoop-capsule" onClick={suggest} title="AI checks attribution wording and proposes a tracked revision">
        AI · Check attribution
      </button>
      {notice && <p className="whoop-error" role="alert">{notice}</p>}
      <RevisionBar text={current} title="Revisions"
        onChange={(next, event) => {
          setMarked(next);
          onEvent(event.summary, event.actor);
          if (!next.includes('{--') && !next.includes('{++')) void resolve(next);
        }}
        onRevisionEvent={(event) => onEvent(event.summary, event.actor)} />
    </div>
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
          score: (p.title.toLowerCase().includes(q) ? 2 : 0) + (p.text.toLowerCase().includes(q) ? 1 : 0),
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
              if (e.key === 'Enter' && results[active]) onOpen(results[active].id);
            }}
          />
        </div>
        <div className="whoop-search-results">
          {results.map((r, i) => (
            <button key={r.id} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => onOpen(r.id)}>
              {r.title}
            </button>
          ))}
          {results.length === 0 && <p className="whoop-muted">No match in this vault.</p>}
        </div>
      </div>
    </div>
  );
}

// AI Insight, first screen: Today reminders derived from the vault, then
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
    text = 'Issue–evidence links are drawn from the vault; double-click a card to open it';
    question = 'Which issues on the canvas have the weakest evidence links?';
  } else if (screen === 'disclosure') {
    text = 'What left this machine, and when — ask for a summary';
    question = 'Summarise every AI use recorded in the disclosure log.';
  }
  if (!text) return null;
  return (
    <div className="whoop-tip" role="note">
      <Lightbulb size={15} aria-hidden />
      <span>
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
   * Web try-it demo only: Reset reseeds the synthetic case. Absent on
   * desktop, where the vault is real and there is nothing to reset.
   * `persistent: false` means browser storage was unavailable and edits
   * last only until the tab closes — said on screen, not hidden.
   */
  webDemo?: { persistent: boolean; onReset: () => void };
}

// Whoop Whoop shell (1-week demo build): five screens over the Morrow engine.
// Edits go through engine commands (page.setProperties / page.create), so
// they land in the vault files; every edit also appends a disclosure line.
export function Shell({ webDemo }: ShellProps) {
  const state = useWorkspace();
  const saveStatus = useSaveStatus();
  const [screen, setScreen] = useState<Screen>('chronology');
  const [openId, setOpenId] = useState<string | null>(null);
  const [entries, setEntries] = useState<DisclosureEntry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [logError, setLogError] = useState('');
  // demo clock: '' = real today; a pinned date only changes board maths,
  // never the seed data (see data.demoToday)
  const [aiMode, setAiMode] = useState<AiMode>(readAiMode);
  const [chat, setChat] = useState<ChatMessage[]>(readChat);
  // chat lives in memory only (see readChat): no localStorage copy of
  // questions or AI answers outside the vault/disclosure log
  const [rightOpen, setRightOpen] = useState(true);
  const [quote, setQuote] = useState<RpQuote | null>(null);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; page: PageMeta; folder: boolean } | null>(null);
  const { appearance, setAppearance, updateTypography, rootRef, rootClass } = useAppearance();
  const [focus, setFocus] = useFocusMode();
  const restoredRef = { current: false };
  const [dismissedTips, setDismissedTips] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<{ screen: Screen; openId: string | null }[]>([
    { screen: 'chronology', openId: null },
  ]);
  const [historyAt, setHistoryAt] = useState(0);
  const [asking, setAsking] = useState(false);
  const [demoClock, setDemoClock] = useState(readDemoClock);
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
  // medium: AI rail resident as an overlay by default; narrow: overlays
  // start closed so the page owns the screen. Entering a breakpoint
  // re-applies that default; preferences themselves never change.
  const [overlayOpen, setOverlayOpen] = useState(() => ({
    left: false,
    right: layoutMode(typeof window === 'undefined' ? 1440 : window.innerWidth) === 'medium',
  }));
  const prevMode = useRef(mode);
  useEffect(() => {
    if (prevMode.current === mode) return;
    prevMode.current = mode;
    setOverlayOpen({ left: false, right: mode === 'medium' });
  }, [mode]);
  const railOverlay = leftRailOverlay(mode, railCollapsed) && overlayOpen.left;
  const effCollapsed = effectiveRailCollapsed(mode, railCollapsed) && !railOverlay;
  const rightOverlay = rightRailOverlay(mode, rightOpen) && overlayOpen.right;
  const toggleRailFrame = () => {
    if (mode === 'narrow') {
      if (overlayOpen.left) setOverlayOpen((o) => ({ ...o, left: false }));
      else {
        if (railCollapsed) toggleRail();
        setOverlayOpen((o) => ({ ...o, left: true }));
      }
    } else toggleRail();
  };
  const toggleRightFrame = () => {
    if (mode === 'wide') setRightOpen((o) => !o);
    else if (overlayOpen.right) setOverlayOpen((o) => ({ ...o, right: false }));
    else {
      setRightOpen(true);
      setOverlayOpen((o) => ({ ...o, right: true }));
    }
  };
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
  const [canvasBoardId, setCanvasBoardId] = useState<string | null>(null);
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  // sidebar accordion: Case / Files / Canvases, choices persist
  const [sections, setSections] = useState<{ case: boolean; files: boolean; canvases: boolean }>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as Partial<
        Record<'case' | 'files' | 'canvases', boolean>
      >;
      return { case: raw.case !== false, files: raw.files !== false, canvases: raw.canvases !== false };
    } catch {
      return { case: true, files: true, canvases: true };
    }
  });
  const toggleSection = (key: 'case' | 'files' | 'canvases') =>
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
    setRailCollapsed((c) => {
      try {
        localStorage.setItem(RAIL_COLLAPSED_KEY, c ? '0' : '1');
      } catch {
        // session-only
      }
      return !c;
    });
  };
  const dragRail = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = railWidth;
    const move = (ev: PointerEvent) => {
      const w = Math.min(420, Math.max(200, startW + ev.clientX - startX));
      setRailWidth(w);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const w = Math.min(420, Math.max(200, startW + ev.clientX - startX));
      try {
        localStorage.setItem(RAIL_WIDTH_KEY, String(w));
      } catch {
        // session-only
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const today = useMemo(() => demoToday(demoClock), [demoClock]);
  const setClock = (value: string) => {
    setDemoClock(value);
    try {
      localStorage.setItem(DEMO_CLOCK_KEY, value || REAL_TODAY);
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
    if (ids.length) setExpanded(new Set(ids));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.length > 0]);
  const open = openId ? state.pages[openId] : undefined;

  const log = useMemo(
    () =>
      new DisclosureLog({
        read: () => getSession().readMeta(DISCLOSURE_FILE),
        write: (text) => getSession().writeMeta(DISCLOSURE_FILE, text),
        readAnchor: () => getSession().readMeta(DISCLOSURE_ANCHOR_FILE),
        writeAnchor: (text) => getSession().writeMeta(DISCLOSURE_ANCHOR_FILE, text),
      }),
    [],
  );

  const refreshLog = async () => {
    try {
      const loaded = await log.entries();
      setEntries(loaded);
      setChainOk(await log.verify());
    } catch (error) {
      setLogError(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    void refreshLog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // one disclosure line per shell action; AI actions (Day 4) use the same path.
  // The vault write lands first (flush), then the line: the log must never
  // claim an edit that a closed tab silently dropped. Identical lines in
  // quick succession (canvas save fires twice per drag) collapse to one.
  const lastRecord = { key: '', at: 0 };
  const recordAs = (actor: DisclosureActor, kind: string, summary: string) => {
    const key = `${actor}:${kind}:${summary}`;
    const now = Date.now();
    if (lastRecord.key === key && now - lastRecord.at < 3000) return;
    lastRecord.key = key;
    lastRecord.at = now;
    void getSession()
      .flush()
      .then(() => log.append(actor, kind, summary))
      .then(refreshLog)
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
    void logWritable().then((ok) => {
      if (ok) fn();
    });
  };
  const record = (kind: string, summary: string) => recordAs('user', kind, summary);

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
    setHistory([{ screen: d.screen as Screen, openId: d.openId }]);
    setHistoryAt(0);
    if (d.scrollTop > 0) requestAnimationFrame(() => document.querySelector('.whoop-main')?.scrollTo(0, d.scrollTop));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages.length]);
  const navigate = (next: Screen, docId: string | null) => {
    writeSession({ screen: next === 'insight' ? 'chronology' : next, lastDocId: docId ?? openId, scrollTop: document.querySelector('.whoop-main')?.scrollTop ?? 0 });
    void getSession().flush();
    setScreen(next);
    setOpenId(docId);
    setHistory((h) => {
      const trimmed = h.slice(0, historyAt + 1);
      const last = trimmed[trimmed.length - 1];
      if (last && last.screen === next && last.openId === docId) return h;
      return [...trimmed, { screen: next, openId: docId }];
    });
    setHistoryAt((at) => {
      const last = history[at];
      return last && last.screen === next && last.openId === docId ? at : at + 1;
    });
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
  };

  const toggleAiMode = () => {
    const next: AiMode = aiMode === 'demo' ? 'local' : 'demo';
    setAiMode(next);
    try {
      localStorage.setItem(AI_MODE_KEY, next);
    } catch {
      // storage unavailable: the switch still applies for this session
    }
  };

  // one question = two disclosure lines (intent + result), written by askAi
  const ask = (question: string, jumpToInsight = false, quote?: RpQuote) => {
    if (jumpToInsight) setRightOpen(true);
    setChat((prev) => [...prev, { role: 'user', text: question || (quote ? `“${quote.text.trim()}”` : '') }]);
    setAsking(true);
    void askAi({ state, question, mode: aiMode, log, quote })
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
    record('edit', `Created ${pending.folder ? 'folder' : 'file'} "${name}"${where}`);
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
          if (e.key === 'Enter') confirmCreate();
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
          className={`whoop-tree-row${openId === page.id ? ' on' : ''}${node.folder && selectedFolder === page.id ? ' selected' : ''}`}
          style={{ paddingLeft: depth === 0 ? 6 : 8 }}
          draggable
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
              if (r.ok) record('edit', `File moved into "${title}"`);
            });
          }}
          onContextMenu={(e) => { e.preventDefault(); setFileMenu({ x: e.clientX, y: e.clientY, page, folder: node.folder }); }}
        >
          {node.folder ? (
            <button className="whoop-tree-chevron" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${title}`} onClick={() => toggleFolder(page.id)}>
              {isOpen ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
            </button>
          ) : (
            <span className="whoop-tree-spacer" />
          )}
          <button
            className="whoop-tree-name"
            title={node.folder ? `${title} — click to select, double-click to open its note` : title}
            onClick={() => {
              if (node.folder) {
                setSelectedFolder(page.id);
                if (!isOpen) toggleFolder(page.id);
              } else {
                setSelectedFolder(page.parentId && state.pages[page.parentId]?.kind === 'page' ? page.parentId : null);
                openDoc(page);
              }
            }}
            onDoubleClick={() => { if (node.folder) openDoc(page); }}
          >
            {node.folder &&
              (isOpen ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />)}
            <EvidenceBadge title={title} />
            <span>{title}</span>
            {node.folder && node.children.length > 0 && (
              <span className="whoop-tree-count">{node.children.length}</span>
            )}
          </button>
          {node.folder && (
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
        {node.folder && isOpen && (
          <div className="whoop-tree-children">
            {creating?.parentId === page.id && createRow(depth + 1)}
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const openByTitle = (title: string) => {
    const target = pageByTitle(state, title);
    if (target) openDoc(target);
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
      record('edit', `${screenName}: "${displayTitle(row)}" ${key} ${before || '(empty)'} -> ${after || '(empty)'}`);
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
        record('create', `Canvas: "${name}" created`);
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
          if (railCollapsed) toggleRail();
          if (!sections.files) toggleSection('files');
          requestAnimationFrame(() =>
            document.querySelector('.whoop-files')?.scrollTo({ top: 0, behavior: 'smooth' }),
          );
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
  const sectionHead = (key: 'case' | 'files' | 'canvases', label: string, count?: number) => (
    <button
      className="whoop-section-head"
      aria-expanded={sections[key]}
      aria-label={`${sections[key] ? 'Collapse' : 'Expand'} ${label} section`}
      onClick={() => toggleSection(key)}
    >
      {sections[key] ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
      <span>{label}</span>
      {count !== undefined && <span className="whoop-section-count">{count}</span>}
    </button>
  );

  return (
    <div ref={rootRef} className={`whoop ${rootClass(focus)}`} style={{ gridTemplateColumns: gridColumns(mode, { focus, railCollapsed, railWidth, rightOpen }) }}>
      {focus && <FocusHint onExit={() => setFocus(false)} />}
      {!focus && (
      <aside className={`whoop-rail${effCollapsed ? ' collapsed' : ''}${railOverlay ? ' ww-layout-rail-overlay' : ''}`}>
        <div className="whoop-rail-top">
          {!effCollapsed && (
            <div className="whoop-vault-wrap">
              <button
                className="whoop-vault-btn"
                aria-haspopup="menu"
                aria-expanded={vaultMenuOpen}
                title="Current vault — one vault is one case"
                onClick={() => setVaultMenuOpen((o) => !o)}
                onKeyDown={(e) => { if (e.key === 'Escape') setVaultMenuOpen(false); }}
              >
                <Vault size={16} aria-hidden />
                <span className="whoop-vault-text">
                  <span className="whoop-vault">Aldermere v. Vostrel</span>
                  <span className="whoop-vault-sub">Synthetic demo · CC BY 4.0</span>
                </span>
                <ChevronDown size={13} aria-hidden />
              </button>
              {vaultMenuOpen && (
                <>
                  <div className="whoop-vault-backdrop" onClick={() => setVaultMenuOpen(false)} />
                  <div className="whoop-vault-menu" role="menu" aria-label="Vault">
                    <div className="whoop-vault-menu-head">Vault · one case per vault</div>
                    <div className="whoop-vault-menu-item on" role="menuitem" aria-current="true">
                      <Check size={14} aria-hidden />
                      <span>
                        Aldermere v. Vostrel
                        <small>Synthetic demo vault · {treeCounts.files} files · {boards.length} canvas{boards.length === 1 ? '' : 'es'}</small>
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
                </>
              )}
            </div>
          )}
          <button className="whoop-icon-btn" aria-label={effCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={effCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleRailFrame}>
            {effCollapsed ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftClose size={16} aria-hidden />}
          </button>
        </div>
        <button className="whoop-search-btn" aria-label="Search (Cmd+K)" title="Search (Cmd+K)" onClick={() => setSearchOpen(true)}>
          <Search size={15} aria-hidden />
          {!effCollapsed && <span>Search</span>}
          {!effCollapsed && <kbd>⌘K</kbd>}
        </button>
        {!effCollapsed && sectionHead('case', 'Case')}
        {(effCollapsed || sections.case) && (
        <nav className="whoop-nav">
          {SCREENS.map((s) => {
            const Icon = NAV_ICONS[s.id] ?? Sparkles;
            return (
              <button key={s.id} className={screen === s.id ? 'on' : ''} aria-label={s.label} title={s.label} onClick={() => goScreen(s.id)}>
                <Icon size={16} aria-hidden />
                {!effCollapsed && <span>{s.label}</span>}
              </button>
            );
          })}
        </nav>
        )}
        {effCollapsed && (
          <>
            <button className="whoop-icon-btn" aria-label="Files" title="Files"
              onClick={() => { toggleRailFrame(); if (!sections.files) toggleSection('files'); }}>
              <Folder size={16} aria-hidden />
            </button>
            <button className={`whoop-icon-btn${screen === 'canvas' ? ' on' : ''}`} aria-label="Canvases" title="Canvases"
              onClick={() => goScreen('canvas')}>
              <LayoutDashboard size={16} aria-hidden />
            </button>
          </>
        )}
        {!effCollapsed && (
          <div className="whoop-files-head">
            {sectionHead('files', 'Files', treeCounts.files)}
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
            </span>
          </div>
        )}
        {!effCollapsed && sections.files && (
          <div className="whoop-files">
            {creating?.parentId === null && createRow(0)}
            {tree.map((node) => renderNode(node, 0))}
          </div>
        )}
        {!effCollapsed && (
          <div className="whoop-files-head">
            {sectionHead('canvases', 'Canvases', boards.length)}
            <span className="whoop-files-actions">
              <button aria-label="New canvas" title="New canvas" onClick={() => createCanvas()}>
                <Plus size={14} aria-hidden />
              </button>
            </span>
          </div>
        )}
        {!effCollapsed && sections.canvases && (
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
        )}
        <button
          className={`whoop-nav-settings${screen === 'settings' ? ' on' : ''}`}
          aria-label="Settings"
          title="Settings"
          onClick={() => goScreen('settings')}
        >
          <Settings size={16} aria-hidden />
          {!effCollapsed && <span>Settings</span>}
        </button>
        {!effCollapsed && <div className="whoop-rail-drag" role="separator" aria-label="Resize sidebar" onPointerDown={dragRail} />}
      </aside>
      )}
      {!focus && (railOverlay || rightOverlay) && (
        <div
          className="ww-layout-backdrop"
          aria-hidden
          onClick={() => setOverlayOpen({ left: false, right: false })}
        />
      )}
      {!focus && <DotNav items={dotItems} />}
      {searchOpen && (
        <SearchOverlay
          pages={evidence.map((p) => ({ id: p.id, title: displayTitle(p), text: docText(state.docs[p.id]) }))}
          onClose={() => setSearchOpen(false)}
          onOpen={(id) => {
            const target = state.pages[id];
            setSearchOpen(false);
            if (target) openDoc(target);
          }}
        />
      )}
      <main className="whoop-main">
        <header className="whoop-top">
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
          <span className="whoop-top-spacer" />
          {demoClock && (
            <span className="whoop-capsule whoop-clock-badge" title="Board maths use this pinned date; seed dates are unchanged">
              Demo date {fmtDate(demoClock)}
            </span>
          )}
          <span className="whoop-save" role="status" aria-label={`Save status ${saveStatus.state}`}>
            {saveStatus.state === 'saved'
              ? 'Saved'
              : saveStatus.state === 'error'
                ? 'Save failed — retrying'
                : 'Saving…'}
          </span>
          <AaPopover typography={appearance.typography} onChange={updateTypography} />
          <FocusToggle focus={focus} onChange={setFocus} />
          <button
            className="whoop-capsule whoop-ai-toggle"
            aria-label={`AI mode ${aiMode === 'demo' ? 'Demo' : 'Local'}, switch to ${aiMode === 'demo' ? 'Local' : 'Demo'}`}
            title={aiMode === 'demo' ? 'Cloud demo, synthetic data only. Click for Local (Ollama).' : 'Local Ollama, nothing leaves this machine. Click for Demo.'}
            onClick={toggleAiMode}
          >
            AI · {aiMode === 'demo' ? 'Demo' : 'Local'}
          </button>
          <span className="whoop-synthetic">Synthetic data only</span>
          {webDemo && !webDemo.persistent && (
            <span className="whoop-capsule whoop-clock-badge" role="status">
              Browser storage unavailable — edits last until this tab closes
            </span>
          )}
          <button
            className="whoop-icon-btn"
            aria-label="Toggle side panel"
            title="Side panel: AI · Notes · Disclosure"
            onClick={toggleRightFrame}
          >
            <PanelRight size={16} aria-hidden />
          </button>
          {webDemo && (
            <button
              className="whoop-capsule whoop-reset-btn"
              title="Delete this browser's demo data and disclosure log, then reseed the synthetic case"
              onClick={() => {
                if (
                  window.confirm(
                    'Reset the web demo? Your edits and the demo disclosure log in this browser will be deleted and the synthetic Aldermere case reseeded.',
                  )
                )
                  webDemo.onReset();
              }}
            >
              Reset demo
            </button>
          )}
        </header>
        {logError && screen !== 'disclosure' && (
          <p className="whoop-error" role="alert">{logError}</p>
        )}
        {screen !== 'doc' && screen !== 'settings' && !dismissedTips.has(screen) && (
          <SuggestionBar
            screen={screen}
            state={state}
            today={today}
            entries={entries.length}
            chainOk={chainOk}
            onAsk={(q) => ask(q, true)}
            onDismiss={() => setDismissedTips((d) => new Set(d).add(screen))}
          />
        )}
        {screen === 'chronology' && <Chronology />}
        {screen === 'canvas' && (
          <CanvasScreen
            state={state}
            boardId={canvasBoardId}
            onBoardChange={setCanvasBoardId}
            onCreate={(title) => createCanvas(title)}
            onRename={(id, title) => guardedEdit(() => { const r = run({ type: 'page.rename', id, title, now: Date.now() }); if (r.ok) record('edit', `Canvas renamed to "${title}"`); })}
            onSave={(title) => record('edit', `Canvas: "${title}" layout updated`)}
            onOpenPage={(id) => {
              const target = state.pages[id];
              if (target) openDoc(target);
            }}
          />
        )}
        {screen === 'timetable' && <Timetable />}
        {screen === 'disclosure' && <Disclosure />}
        {screen === 'settings' && (
          <SettingsPanel appearance={appearance} onAppearanceChange={setAppearance}
            aiMode={aiMode} onAiModeChange={(m) => { if (m !== aiMode) toggleAiMode(); }}
            demoClock={demoClock} onDemoClockChange={setClock}
            focus={focus} onFocusChange={setFocus}
            railCollapsed={railCollapsed} onRailCollapsedChange={(c) => { if (c !== railCollapsed) toggleRail(); }}
            rightPanelOpen={rightOpen} onRightPanelOpenChange={setRightOpen}
            disclosure={{ entries: entries.length, chainOk, onOpen: () => goScreen('disclosure') }}
            vaultLabel="Aldermere v. Vostrel" synthetic />
        )}
        {screen === 'doc' && open && (
          <>
          <DocScreen
            key={open.id}
            page={open}
            doc={state.docs[open.id]}
            backlinks={backlinksTo(state, open.id).map((b) => ({
              id: b.source.id,
              title: displayTitle(b.source),
              contexts: b.contexts,
            }))}
            onOpen={(id) => {
              const target = state.pages[id];
              if (target) openDoc(target);
            }}
            onCommit={() => record('edit', `Document: "${displayTitle(open)}" edited`)}
          />
          <DocRevisions page={open} text={docText(state.docs[open.id])}
            onEvent={(summary, actor) => recordAs(actor, 'edit', summary)}
            onApply={async (request) => {
              // A gate first: a broken disclosure log blocks the write-back
              if (!(await logWritable()))
                return { status: 'rejected', reason: 'Disclosure log does not verify; revision was not written. Nothing was overwritten.' };
              const result = applyRevision(state.docs[open.id], open.updatedAt, request, open.id);
              if (result.status !== 'applied') {
                recordAs('system', 'edit', `Revision blocked in "${displayTitle(open)}": ${result.reason}`);
                return result;
              }
              const r = run({ type: 'page.setDoc', id: open.id, doc: result.doc as never, now: Date.now() });
              if (!r.ok) return { status: 'conflict', reason: r.error };
              record('edit', `Document: "${displayTitle(open)}" revision accepted into text${result.versionMoved ? ' (applied to the latest version)' : ''}`);
              return result;
            }} />
          </>
        )}
      </main>
      {rightOpen && !focus && (mode === 'wide' || overlayOpen.right) && (
        <RightPanelTabs className="whoop-right"
          chat={chat} busy={asking} aiMode={aiMode} onToggleAiMode={toggleAiMode}
          reminders={deriveThreeQuestions(state, today).map((q) => ({ label: `${q.question} — ${q.detail}`, screen: q.screen }))}
          remindersSource="rules"
          onReminder={(scr) => goScreen(scr)}
          disclosureEntries={entries} chainOk={chainOk}
          onOpenDisclosure={() => goScreen('disclosure')}
          notesText={docText(state.docs[pageByTitle(state, 'Tribunal Notes')?.id ?? ''])}
          onSaveNote={(text) => guardedEdit(() => {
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
          onClose={() => setRightOpen(false)}
          onAsk={async (question, ctx) => {
            if (ctx.isMainThread) { ask(question, false, ctx.quote); return; }
            const result = await askAi({ state, question, mode: aiMode, log, quote: ctx.quote });
            void refreshLog();
            return { role: 'ai' as const, text: result.answer, result };
          }}
        />
      )}
      {fileMenu && (
        <FileContextMenu x={fileMenu.x} y={fileMenu.y} title={displayTitle(fileMenu.page)}
          items={fileMenuItems(fileMenu.page, { folder: fileMenu.folder })}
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
                else guardedEdit(() => { const r = run({ type: 'page.rename', id: page.id, title: next.trim(), now: Date.now() }); if (r.ok) record('edit', `Renamed to "${next.trim()}"`); });
              }
            } else if (action === 'duplicate') guardedEdit(() => { const r = run({ type: 'page.duplicate', id: page.id, newId: newId(), now: Date.now() }); if (r.ok) record('create', `Duplicated "${displayTitle(page)}"`); });
            else if (action === 'toggle-favorite') guardedEdit(() => run({ type: 'page.setFavorite', id: page.id, favorite: !page.favorite }));
            else if (action === 'move-to-root') guardedEdit(() => { const r = run({ type: 'page.move', id: page.id, parentId: null }); if (r.ok) record('edit', `Moved "${displayTitle(page)}" to vault root`); });
            else if (action === 'trash') { if (window.confirm(`Move "${displayTitle(page)}" to trash?`)) guardedEdit(() => { const r = run({ type: 'page.trash', id: page.id, now: Date.now() }); if (r.ok) record('edit', `Trashed "${displayTitle(page)}"`); }); }
            else if (action === 'copy-citation') void navigator.clipboard?.writeText(displayTitle(page));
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
      <section>
        <h1>Chronology</h1>
        <table className="whoop-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Event</th>
              <th>Party</th>
              <th>Status</th>
              <th className="whoop-amount">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whoop-nowrap">
                  <DateCell
                    value={String(r.properties.date ?? '')}
                    label={`${displayTitle(r)} date`}
                    onChange={(v) => editProp('Chronology', r, parent, 'date', v)}
                  />
                </td>
                <td>
                  <button className="whoop-link" onClick={() => openDoc(r)}>
                    {stripDatePrefix(displayTitle(r))}
                  </button>
                  <div className="whoop-sources">
                    {sourceLinks(r).map((title) => (
                      <button key={title} className="whoop-source" onClick={() => openByTitle(title)}>
                        {title}
                      </button>
                    ))}
                  </div>
                </td>
                <td>
                  <Select row={r} parent={parent} propKey="party" screenName="Chronology" />
                </td>
                <td>
                  <span className={`whoop-badge ${propLabel(r, parent, 'status').toLowerCase().replace(' ', '-')}`}>
                    <Select row={r} parent={parent} propKey="status" screenName="Chronology" />
                  </span>
                </td>
                <td className="whoop-amount">
                  {typeof r.properties.amount === 'number' ? `£${r.properties.amount.toLocaleString('en-GB')}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  function Timetable() {
    const parent = pageByTitle(state, 'Timetable');
    const rows = rowsOfTitle(state, 'Timetable');
    const next = nextMilestone(rows, today);
    const dueNow = dueToday(rows, today);
    const late = overdue(rows, today);
    const stages = optionsOf(parent, 'stage');
    const [title, setTitle] = useState('');
    const [due, setDue] = useState('');
    const [stage, setStage] = useState(stages[0]?.id ?? '');
    const [owner, setOwner] = useState(optionsOf(parent, 'owner')[0]?.id ?? '');

    const addItem = () => {
      if (!parent || !title.trim() || !due) return;
      guardedEdit(() => {
      const result = run({
        type: 'page.create',
        id: newId(),
        parentId: parent.id,
        now: Date.now(),
        title: title.trim(),
        properties: { due, stage, owner, status: 'todo', milestone: false },
      });
      if (!result.ok) return;
      record('create', `Timetable: added "${title.trim()}" due ${due}`);
      setTitle('');
      setDue('');
      });
    };

    return (
      <section>
        <h1>Timetable</h1>
        <div className="whoop-card">
          {next ? (
            <p>
              <strong>{daysUntil(String(next.properties.due), today)} days</strong> to {stripDatePrefix(displayTitle(next))} (
              {fmtDate(String(next.properties.due))})
            </p>
          ) : (
            <p>No upcoming milestone.</p>
          )}
          <p className="whoop-muted">
            {dueNow.length} due today · {late.length} overdue
          </p>
          <p className="whoop-clock">
            <label>
              Today{' '}
              <input
                className="whoop-date"
                type="date"
                aria-label="Demo clock today"
                value={demoClock || todayKey(today)}
                onChange={(e) => setClock(e.target.value)}
              />
            </label>{' '}
            {demoClock ? (
              <>
                <span className="whoop-muted">demo date pinned — seed dates unchanged</span>{' '}
                <button className="whoop-link whoop-clock-reset" onClick={() => setClock('')}>
                  Use real today
                </button>
              </>
            ) : (
              <span className="whoop-muted">real today</span>
            )}
          </p>
        </div>
        {stages.map((s) => {
          const inStage = rows.filter((r) => r.properties.stage === s.id);
          if (!inStage.length) return null;
          return (
            <div key={s.id}>
              <h2>{s.name}</h2>
              <table className="whoop-table">
                <tbody>
                  {inStage.map((r) => (
                    <tr key={r.id} className={daysUntil(String(r.properties.due ?? ''), today) < 0 && r.properties.status !== 'done' ? 'whoop-late' : ''}>
                      <td className="whoop-nowrap">
                        <DateCell
                          value={String(r.properties.due ?? '')}
                          label={`${displayTitle(r)} due`}
                          onChange={(v) => editProp('Timetable', r, parent, 'due', v)}
                        />
                      </td>
                      <td>
                        {stripDatePrefix(displayTitle(r))}
                        {r.properties.milestone === true && <span className="whoop-badge milestone">Milestone</span>}
                      </td>
                      <td>
                        <Select row={r} parent={parent} propKey="owner" screenName="Timetable" />
                      </td>
                      <td>
                        <Select row={r} parent={parent} propKey="status" screenName="Timetable" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
        <div className="whoop-card whoop-add">
          <input
            className="whoop-input"
            placeholder="New item"
            aria-label="New timetable item title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input className="whoop-date" type="date" aria-label="New item due date" value={due} onChange={(e) => setDue(e.target.value)} />
          <select className="whoop-select" aria-label="New item stage" value={stage} onChange={(e) => setStage(e.target.value)}>
            {stages.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <select className="whoop-select" aria-label="New item owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            {optionsOf(parent, 'owner').map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <button className="whoop-add-btn" onClick={addItem} disabled={!title.trim() || !due}>
            Add
          </button>
        </div>
      </section>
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
      // fresh read so the export never lags the screen; the export itself
      // is then recorded as the next line (it appears in the next export)
      const fresh = await log.entries().catch(() => entries);
      const ok = await log.verify().catch(() => false);
      saveFile('Disclosure Log.md', disclosureMarkdown(fresh, ok), 'text/markdown');
      record('export', 'Disclosure log exported as Disclosure Log.md');
    };
    return (
      <section>
        <h1>Disclosure</h1>
        <div className="whoop-card">
          <p className="whoop-muted">
            Append-only · {entries.length} entr{entries.length === 1 ? 'y' : 'ies'} · hash chain{' '}
            {chainOk === null ? 'checking…' : chainOk ? 'verified' : 'BROKEN'} · times are the real clock{' '}
            <button className="whoop-export-btn" onClick={() => void exportLog()}>
              <Download size={14} aria-hidden /> Export Disclosure Log.md
            </button>
          </p>
          {logError && <p className="whoop-error">{logError}</p>}
          {entries.length === 0 ? (
            <p className="whoop-muted">No entries yet. Edits and AI actions will appear here and cannot be edited or deleted.</p>
          ) : (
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
          )}
        </div>
      </section>
    );
  }
}
