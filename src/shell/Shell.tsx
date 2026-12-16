import {
  ArrowUp,
  CalendarClock,
  Download,
  ListOrdered,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  Sparkles,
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
  canvasPages,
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
import type { Screen } from './data';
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
  const [chat, setChat] = useState<ChatMessage[]>([]);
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
  const goScreen = (next: Screen) => {
    void getSession().flush();
    setScreen(next);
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
  const ask = (question: string) => {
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

  const openDoc = (p: PageMeta) => {
    setOpenId(p.id);
    setScreen('doc');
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
    <div className="whoop" style={{ gridTemplateColumns: `${railCollapsed ? 56 : railWidth}px 1fr` }}>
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
        {!railCollapsed && <div className="whoop-files-head">Files</div>}
        {!railCollapsed && (
          <div className="whoop-files">
            {evidence.map((p) => (
              <button key={p.id} title={displayTitle(p)} className={openId === p.id ? 'on' : ''} onClick={() => openDoc(p)}>
                {displayTitle(p)}
              </button>
            ))}
          </div>
        )}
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
