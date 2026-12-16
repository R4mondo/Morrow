import {
  ArrowUp,
  CalendarClock,
  Download,
  ListOrdered,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Folder,
  FolderPlus,
  Lightbulb,
  PanelRight,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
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
import { DISCLOSURE_FILE, DisclosureLog, disclosureMarkdown, verifyDisclosure } from './disclosure';
import type { DisclosureEntry } from './disclosure';
import { askAi, deriveReminders } from './ai';
import type { AiMode, AskResult, Reminder } from './ai';
import './shell.css';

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
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    const parsed = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
    return Array.isArray(parsed) ? parsed.slice(-50) : [];
  } catch {
    return [];
  }
}

// top-level (not nested in Shell) so a workspace update after a save does
// not remount the canvas/editor and drop viewport or focus
function CanvasScreen({
  state,
  onSave,
  onOpenPage,
}: {
  state: WorkspaceState;
  onSave: (title: string) => void;
  onOpenPage: (id: string) => void;
}) {
  const boards = canvasPages(state);
  return (
    <section>
      {boards.map((b) => (
        <div key={b.id}>
          <h1>
            Canvas <span className="whoop-muted whoop-board-name">{displayTitle(b)}</span>
          </h1>
          <div className="whoop-canvas-frame">
            <Suspense fallback={<div className="whoop-muted">Loading canvas…</div>}>
              <CanvasView
                pageId={b.id}
                doc={state.docs[b.id]}
                editable
                onSave={() => onSave(displayTitle(b))}
                onOpenPage={onOpenPage}
                minInitialZoom={0.65}
              />
            </Suspense>
          </div>
        </div>
      ))}
      {boards.length === 0 && <p className="whoop-muted">No canvas in this vault.</p>}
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
function InsightScreen({
  reminders,
  messages,
  busy,
  mode,
  onAsk,
  onOpenSource,
  onReminder,
}: {
  reminders: Reminder[];
  messages: ChatMessage[];
  busy: boolean;
  mode: AiMode;
  onAsk: (question: string) => void;
  onOpenSource: (pageId: string) => void;
  onReminder: (screen: Reminder['screen']) => void;
}) {
  const [draft, setDraft] = useState('');
  const submit = () => {
    const q = draft.trim();
    if (!q || busy) return;
    setDraft('');
    onAsk(q);
  };
  return (
    <section className="whoop-insight">
      <h1>AI Insight</h1>
      <div className="whoop-card whoop-today">
        <h2>Today</h2>
        {reminders.length === 0 ? (
          <p className="whoop-muted">Nothing needs attention.</p>
        ) : (
          reminders.map((r) => (
            <p key={r.label} className="whoop-reminder">
              <button className="whoop-link" onClick={() => onReminder(r.screen)}>
                {r.label}
              </button>
            </p>
          ))
        )}
      </div>
      <div className="whoop-chat">
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="whoop-msg whoop-msg-user">
              {m.text}
            </div>
          ) : (
            <div key={i} className="whoop-msg whoop-msg-ai">
              <p className="whoop-answer">{m.text}</p>
              {m.result && m.result.sources.length > 0 && (
                <div className="whoop-sources">
                  {m.result.sources.map((s, n) => (
                    <button
                      key={`${s.pageId}-${n}`}
                      className="whoop-source"
                      title={`${s.title} · ${s.anchor}`}
                      onClick={() => onOpenSource(s.pageId)}
                    >
                      [{n + 1}] {s.title}
                      {s.anchor !== 'properties' && ` · ${s.anchor}`}
                    </button>
                  ))}
                </div>
              )}
              {m.result && (
                <p className={m.result.status === 'blocked' || m.result.status === 'unavailable' ? 'whoop-error' : 'whoop-muted'}>
                  {m.result.provenance}
                </p>
              )}
            </div>
          ),
        )}
        {busy && <p className="whoop-muted">Asking…</p>}
      </div>
      <div className="whoop-ask">
        <Sparkles size={16} aria-hidden />
        <input
          className="whoop-input"
          placeholder={mode === 'demo' ? 'Ask the vault (Demo · synthetic data only)' : 'Ask the vault (Local · Ollama)'}
          aria-label="Ask the vault"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button className="whoop-ask-btn" aria-label="Ask" onClick={submit} disabled={!draft.trim() || busy}>
          <ArrowUp size={16} aria-hidden />
        </button>
      </div>
    </section>
  );
}

// per-screen AI suggestion, computed from the vault (not canned), closable;
// the Ask button runs the real ask path and lands on AI Insight
function SuggestionBar({
  screen,
  state,
  today,
  entries,
  chainOk,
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
    text = `${entries} entries · hash chain ${chainOk ? 'verified' : chainOk === null ? 'checking' : 'BROKEN'}`;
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
const CONNECTIONS: { name: string; level: string; status: string }[] = [
  { name: 'Local model (Ollama)', level: 'L3', status: 'Via AI · Local capsule' },
  { name: 'Case vault files', level: 'L3', status: 'This vault, on this machine' },
  { name: 'Cloud AI (Demo)', level: 'L2', status: 'Synthetic data only, disclosed' },
  { name: 'Gmail', level: 'L2', status: 'Not connected' },
  { name: 'Google Drive', level: 'L1', status: 'Not connected' },
  { name: 'Calendar', level: 'L1', status: 'Not connected' },
  { name: 'Legal research', level: 'L0', status: 'Not connected' },
];

function SettingsScreen({
  mode,
  onToggleMode,
  demoClock,
  onClock,
}: {
  mode: AiMode;
  onToggleMode: () => void;
  demoClock: string;
  onClock: (value: string) => void;
}) {
  return (
    <section>
      <h1>Settings</h1>
      <div className="whoop-card whoop-settings">
        <h2>AI</h2>
        <p>
          <button className="whoop-capsule whoop-ai-toggle" onClick={onToggleMode}>
            AI · {mode === 'demo' ? 'Demo' : 'Local'}
          </button>{' '}
          <span className="whoop-muted">
            {mode === 'demo'
              ? 'Demo answers from synthetic data only; L3 material is blocked before any cloud call.'
              : 'Local answers via Ollama on this machine; nothing leaves it.'}
          </span>
        </p>
        <h2>Demo date</h2>
        <p className="whoop-clock">
          <label>
            Today{' '}
            <input
              className="whoop-date"
              type="date"
              aria-label="Demo clock today"
              value={demoClock}
              onChange={(e) => onClock(e.target.value)}
            />
          </label>{' '}
          {demoClock ? (
            <button className="whoop-link whoop-clock-reset" onClick={() => onClock('')}>
              Use real today
            </button>
          ) : (
            <span className="whoop-muted">real today</span>
          )}
        </p>
        <h2>Connections</h2>
        <table className="whoop-table">
          <tbody>
            {CONNECTIONS.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td>
                  <span className={`whoop-badge level-${c.level.toLowerCase()}`}>{c.level}</span>
                </td>
                <td className="whoop-muted">{c.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="whoop-muted">L3 case material never leaves this machine. L2 needs disclosure. L0–L1 are public or low-sensitivity.</p>
      </div>
    </section>
  );
}

type RightTab = 'ai' | 'notes' | 'disclosure';

function RightPanel({
  tab,
  onTab,
  onClose,
  chat,
  busy,
  mode,
  onAsk,
  onOpenSource,
  notesPage,
  notesText,
  onSaveNotes,
  entries,
  chainOk,
  onOpenDisclosure,
}: {
  tab: RightTab;
  onTab: (t: RightTab) => void;
  onClose: () => void;
  chat: ChatMessage[];
  busy: boolean;
  mode: AiMode;
  onAsk: (q: string) => void;
  onOpenSource: (id: string) => void;
  notesPage: PageMeta | undefined;
  notesText: string;
  onSaveNotes: (text: string) => void;
  entries: DisclosureEntry[];
  chainOk: boolean | null;
  onOpenDisclosure: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState<string | null>(null);
  const tabs: { id: RightTab; label: string; Icon: typeof Sparkles }[] = [
    { id: 'ai', label: 'AI Insight', Icon: Sparkles },
    { id: 'notes', label: 'Notes', Icon: StickyNote },
    { id: 'disclosure', label: 'Disclosure', Icon: ScrollText },
  ];
  return (
    <aside className="whoop-right">
      <div className="whoop-right-tabs">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} className={tab === id ? 'on' : ''} aria-label={label} title={label} onClick={() => onTab(id)}>
            <Icon size={15} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
        <button className="whoop-icon-btn" aria-label="Close side panel" title="Close" onClick={onClose}>
          <X size={15} aria-hidden />
        </button>
      </div>
      {tab === 'ai' && (
        <div className="whoop-right-body">
          <div className="whoop-chat whoop-chat-side">
            {chat.length === 0 && <p className="whoop-muted">Ask the vault here, or on AI Insight.</p>}
            {chat.slice(-6).map((m, i) =>
              m.role === 'user' ? (
                <div key={i} className="whoop-msg whoop-msg-user">
                  {m.text}
                </div>
              ) : (
                <div key={i} className="whoop-msg whoop-msg-ai">
                  <p className="whoop-answer">{m.text}</p>
                  {m.result && m.result.sources.length > 0 && (
                    <div className="whoop-sources">
                      {m.result.sources.slice(0, 3).map((src, n) => (
                        <button key={`${src.pageId}-${n}`} className="whoop-source" onClick={() => onOpenSource(src.pageId)}>
                          [{n + 1}] {src.title}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
            {busy && <p className="whoop-muted">Asking…</p>}
          </div>
          <div className="whoop-ask whoop-ask-side">
            <input
              className="whoop-input"
              aria-label="Ask the vault from side panel"
              placeholder={mode === 'demo' ? 'Ask (Demo)' : 'Ask (Local)'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim() && !busy) {
                  onAsk(draft.trim());
                  setDraft('');
                }
              }}
            />
            <button
              className="whoop-ask-btn"
              aria-label="Ask from side panel"
              disabled={!draft.trim() || busy}
              onClick={() => {
                onAsk(draft.trim());
                setDraft('');
              }}
            >
              <ArrowUp size={15} aria-hidden />
            </button>
          </div>
        </div>
      )}
      {tab === 'notes' && (
        <div className="whoop-right-body">
          <p className="whoop-muted">{notesPage ? 'Tribunal Notes, saved in this vault.' : 'Creates Tribunal Notes in this vault.'}</p>
          <textarea
            className="whoop-notes"
            aria-label="Tribunal notes"
            value={notes ?? notesText}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes for the tribunal…"
          />
          <button
            className="whoop-add-btn"
            disabled={notes === null || notes === notesText}
            onClick={() => {
              if (notes !== null) onSaveNotes(notes);
              setNotes(null);
            }}
          >
            Save to vault
          </button>
        </div>
      )}
      {tab === 'disclosure' && (
        <div className="whoop-right-body">
          <p className="whoop-muted">
            {entries.length} entries · hash chain {chainOk ? 'verified' : chainOk === null ? 'checking' : 'BROKEN'}
          </p>
          {entries.slice(-8).reverse().map((e) => (
            <div key={e.seq} className="whoop-right-entry">
              <span className="whoop-muted">{e.ts.slice(5, 16).replace('T', ' ')}</span> {e.summary}
            </div>
          ))}
          <button className="whoop-link" onClick={onOpenDisclosure}>
            Open full log
          </button>
        </div>
      )}
    </aside>
  );
}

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
  const [screen, setScreen] = useState<Screen>('insight');
  const [openId, setOpenId] = useState<string | null>(null);
  const [entries, setEntries] = useState<DisclosureEntry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [logError, setLogError] = useState('');
  // demo clock: '' = real today; a pinned date only changes board maths,
  // never the seed data (see data.demoToday)
  const [aiMode, setAiMode] = useState<AiMode>(readAiMode);
  const [chat, setChat] = useState<ChatMessage[]>(readChat);
  useEffect(() => {
    try {
      localStorage.setItem(CHAT_KEY, JSON.stringify(chat.slice(-50)));
    } catch {
      // storage unavailable: chat lasts for the session
    }
  }, [chat]);
  const [rightTab, setRightTab] = useState<'ai' | 'notes' | 'disclosure' | null>(null);
  const [dismissedTips, setDismissedTips] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<{ screen: Screen; openId: string | null }[]>([
    { screen: 'insight', openId: null },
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
      }),
    [],
  );

  const refreshLog = async () => {
    try {
      const loaded = await log.entries();
      setEntries(loaded);
      setChainOk(await verifyDisclosure(loaded));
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
  const record = (kind: string, summary: string) => {
    const key = `${kind}:${summary}`;
    const now = Date.now();
    if (lastRecord.key === key && now - lastRecord.at < 3000) return;
    lastRecord.key = key;
    lastRecord.at = now;
    void getSession()
      .flush()
      .then(() => log.append('user', kind, summary))
      .then(refreshLog)
      .catch((error: unknown) => setLogError(error instanceof Error ? error.message : String(error)));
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
  const navigate = (next: Screen, docId: string | null) => {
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
  const ask = (question: string, jumpToInsight = false) => {
    if (jumpToInsight) navigate('insight', openId);
    setChat((prev) => [...prev, { role: 'user', text: question }]);
    setAsking(true);
    void askAi({ state, question, mode: aiMode, log })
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
    const name = createName.trim();
    const problem = checkNewName(pages, creating.parentId, name);
    if (problem) {
      setCreateError(problem);
      return;
    }
    const id = newId();
    const result = run({ type: 'page.create', id, parentId: creating.parentId, now: Date.now(), title: name });
    if (!result.ok) {
      setCreateError(result.error);
      return;
    }
    if (creating.folder) {
      run({ type: 'page.setFields', id, extra: { [FOLDER_MARK]: true }, now: Date.now() });
      if (!expanded.has(id)) toggleFolder(id);
      setSelectedFolder(id);
    }
    const where = creating.parentId ? ` in "${displayTitle(state.pages[creating.parentId]!)}"` : ' at vault root';
    record('edit', `Created ${creating.folder ? 'folder' : 'file'} "${name}"${where}`);
    setCreating(null);
    setCreateName('');
    setCreateError('');
    if (!creating.folder) navigate('doc', id);
  };
  const createRow = (depth: number) => (
    <div className="whoop-create" style={{ paddingLeft: 10 + depth * 14 }}>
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
          style={{ paddingLeft: 6 + depth * 14 }}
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
            {node.folder && <Folder size={14} aria-hidden />}
            <span>{title}</span>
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
          <div>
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
    const result = run({ type: 'page.setProperties', id: row.id, values: { [key]: value }, now: Date.now() });
    if (!result.ok) return;
    const after =
      optionsOf(parent, key).find((o) => o.id === value)?.name ?? String(value ?? '');
    if (before !== after) {
      record('edit', `${screenName}: "${displayTitle(row)}" ${key} ${before || '(empty)'} -> ${after || '(empty)'}`);
    }
  };

  return (
    <div className="whoop" style={{ gridTemplateColumns: `${railCollapsed ? 56 : railWidth}px 1fr${rightTab ? ' 320px' : ''}` }}>
      <aside className={`whoop-rail${railCollapsed ? ' collapsed' : ''}`}>
        <div className="whoop-rail-top">
          {!railCollapsed && (
            <div>
              <div className="whoop-vault">Aldermere v. Vostrel</div>
              <div className="whoop-vault-sub">Synthetic demo case · CC BY 4.0</div>
            </div>
          )}
          <button className="whoop-icon-btn" aria-label={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleRail}>
            {railCollapsed ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftClose size={16} aria-hidden />}
          </button>
        </div>
        <button className="whoop-search-btn" aria-label="Search (Cmd+K)" title="Search (Cmd+K)" onClick={() => setSearchOpen(true)}>
          <Search size={15} aria-hidden />
          {!railCollapsed && <span>Search</span>}
          {!railCollapsed && <kbd>⌘K</kbd>}
        </button>
        <nav className="whoop-nav">
          {SCREENS.map((s) => {
            const Icon = NAV_ICONS[s.id] ?? Sparkles;
            return (
              <button key={s.id} className={screen === s.id ? 'on' : ''} aria-label={s.label} title={s.label} onClick={() => goScreen(s.id)}>
                <Icon size={16} aria-hidden />
                {!railCollapsed && <span>{s.label}</span>}
              </button>
            );
          })}
        </nav>
        {!railCollapsed && (
          <div className="whoop-files-head">
            <button
              className="whoop-files-label"
              title="Vault root — click to clear folder selection"
              onClick={() => setSelectedFolder(null)}
            >
              Files
            </button>
            <span className="whoop-files-actions">
              <button
                aria-label={selectedFolder ? `New file in ${displayTitle(state.pages[selectedFolder]!)}` : 'New file at vault root'}
                title={selectedFolder ? `New file in ${displayTitle(state.pages[selectedFolder]!)}` : 'New file'}
                onClick={() => startCreate(selectedFolder, false)}
              >
                <FilePlus2 size={14} aria-hidden />
              </button>
              <button
                aria-label={selectedFolder ? `New folder in ${displayTitle(state.pages[selectedFolder]!)}` : 'New folder at vault root'}
                title={selectedFolder ? `New folder in ${displayTitle(state.pages[selectedFolder]!)}` : 'New folder'}
                onClick={() => startCreate(selectedFolder, true)}
              >
                <FolderPlus size={14} aria-hidden />
              </button>
            </span>
          </div>
        )}
        {!railCollapsed && (
          <div className="whoop-files">
            {creating?.parentId === null && createRow(0)}
            {tree.map((node) => renderNode(node, 0))}
          </div>
        )}
        <button
          className={`whoop-nav-settings${screen === 'settings' ? ' on' : ''}`}
          aria-label="Settings"
          title="Settings"
          onClick={() => goScreen('settings')}
        >
          <Settings size={16} aria-hidden />
          {!railCollapsed && <span>Settings</span>}
        </button>
        {!railCollapsed && <div className="whoop-rail-drag" role="separator" aria-label="Resize sidebar" onPointerDown={dragRail} />}
      </aside>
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
            onClick={() => setRightTab((t) => (t ? null : 'ai'))}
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
        {screen !== 'insight' && screen !== 'doc' && screen !== 'settings' && !dismissedTips.has(screen) && (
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
        {screen === 'insight' && (
          <InsightScreen
            reminders={deriveReminders(state, today)}
            messages={chat}
            busy={asking}
            mode={aiMode}
            onAsk={ask}
            onOpenSource={(id) => {
              const target = state.pages[id];
              if (target) openDoc(target);
            }}
            onReminder={(s) => goScreen(s)}
          />
        )}
        {screen === 'chronology' && <Chronology />}
        {screen === 'canvas' && (
          <CanvasScreen
            state={state}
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
          <SettingsScreen
            mode={aiMode}
            onToggleMode={toggleAiMode}
            demoClock={demoClock}
            onClock={setClock}
          />
        )}
        {screen === 'doc' && open && (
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
        )}
      </main>
      {rightTab && (
        <RightPanel
          tab={rightTab}
          onTab={setRightTab}
          onClose={() => setRightTab(null)}
          chat={chat}
          busy={asking}
          mode={aiMode}
          onAsk={(q) => ask(q)}
          onOpenSource={(id) => {
            const target = state.pages[id];
            if (target) openDoc(target);
          }}
          notesPage={pageByTitle(state, 'Tribunal Notes')}
          notesText={docText(state.docs[pageByTitle(state, 'Tribunal Notes')?.id ?? ''])}
          onSaveNotes={(text) => {
            const existing = pageByTitle(state, 'Tribunal Notes');
            const id = existing?.id ?? newId();
            if (!existing) run({ type: 'page.create', id, parentId: null, now: Date.now(), title: 'Tribunal Notes' });
            const doc = {
              type: 'doc',
              content: text
                .split(/\n{2,}/)
                .filter(Boolean)
                .map((para) => ({ type: 'paragraph', content: [{ type: 'text', text: para }] })),
            };
            const result = run({ type: 'page.setDoc', id, doc: doc as never, now: Date.now() });
            if (result.ok) record('edit', 'Tribunal Notes updated from side panel');
          }}
          entries={entries}
          chainOk={chainOk}
          onOpenDisclosure={() => goScreen('disclosure')}
        />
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
      const ok = await verifyDisclosure(fresh).catch(() => false);
      saveFile('Disclosure Log.md', disclosureMarkdown(fresh, ok), 'text/markdown');
      record('export', 'Disclosure log exported as Disclosure Log.md');
    };
    return (
      <section>
        <h1>Disclosure</h1>
        <div className="whoop-card">
          <p className="whoop-muted">
            Append-only log · {entries.length} entr{entries.length === 1 ? 'y' : 'ies'} · hash chain{' '}
            {chainOk === null ? 'checking…' : chainOk ? 'verified' : 'BROKEN'}{' '}
            <button className="whoop-export-btn" onClick={() => void exportLog()}>
              <Download size={14} aria-hidden /> Export Disclosure Log.md
            </button>
          </p>
          {logError && <p className="whoop-error">{logError}</p>}
          {entries.length === 0 ? (
            <p className="whoop-muted">No entries yet. Edits and AI actions will appear here and cannot be edited or deleted.</p>
          ) : (
            <table className="whoop-table whoop-disclosure-table">
              <tbody>
                {entries.map((e) => (
                  <tr key={e.seq}>
                    <td>{e.seq}</td>
                    <td>{e.ts.slice(0, 16).replace('T', ' ')}</td>
                    <td title={e.actor}>{actorLabel[e.actor] ?? e.actor}</td>
                    <td title={e.kind}>{kindLabel[e.kind] ?? e.kind}</td>
                    <td>{e.summary}</td>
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
