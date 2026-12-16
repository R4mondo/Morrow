import { ArrowUp, Sparkles } from 'lucide-react';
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
      <h1>Canvas</h1>
      {boards.map((b) => (
        <div key={b.id}>
          <h2>{displayTitle(b)}</h2>
          <div className="whoop-canvas-frame">
            <Suspense fallback={<div className="whoop-muted">Loading canvas…</div>}>
              <CanvasView
                pageId={b.id}
                doc={state.docs[b.id]}
                editable
                onSave={() => onSave(displayTitle(b))}
                onOpenPage={onOpenPage}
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
  return (
    <article className="whoop-doc">
      <h1>{displayTitle(page)}</h1>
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
        .sort((a, b) => a.title.localeCompare(b.title)),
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
    <div className="whoop">
      <aside className="whoop-rail">
        <div className="whoop-vault">Aldermere v. Vostrel</div>
        <div className="whoop-vault-sub">Synthetic demo case · CC BY 4.0</div>
        <nav className="whoop-nav">
          {SCREENS.map((s) => (
            <button key={s.id} className={screen === s.id ? 'on' : ''} onClick={() => setScreen(s.id)}>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="whoop-files-head">Files</div>
        <div className="whoop-files">
          {evidence.map((p) => (
            <button key={p.id} title={displayTitle(p)} className={openId === p.id ? 'on' : ''} onClick={() => openDoc(p)}>
              {displayTitle(p)}
            </button>
          ))}
        </div>
      </aside>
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
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <input
                    className="whoop-date"
                    type="date"
                    aria-label={`${displayTitle(r)} date`}
                    value={String(r.properties.date ?? '')}
                    onChange={(e) => editProp('Chronology', r, parent, 'date', e.target.value)}
                  />
                </td>
                <td>
                  <button className="whoop-link" onClick={() => openDoc(r)}>
                    {displayTitle(r)}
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
              <strong>{daysUntil(String(next.properties.due), today)} days</strong> to {displayTitle(next)} (
              {String(next.properties.due)})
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
                      <td>
                        <input
                          className="whoop-date"
                          type="date"
                          aria-label={`${displayTitle(r)} due`}
                          value={String(r.properties.due ?? '')}
                          onChange={(e) => editProp('Timetable', r, parent, 'due', e.target.value)}
                        />
                      </td>
                      <td>
                        {displayTitle(r)}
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
    const logPage = pageByTitle(state, 'Disclosure Log');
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
            <button className="whoop-add-btn whoop-export-btn" onClick={() => void exportLog()}>
              Export Disclosure Log.md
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
                    <td>{e.actor}</td>
                    <td>{e.kind}</td>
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
        {logPage && (
          <div className="whoop-card">
            <pre>{docText(state.docs[logPage.id])}</pre>
          </div>
        )}
      </section>
    );
  }
}
