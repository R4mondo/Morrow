import { useEffect, useMemo, useState } from 'react';
import { displayTitle } from '../core/model';
import type { PageMeta, PropValue } from '../core/model';
import { getSession, run, useWorkspace } from '../app/workspace';
import { newId } from '../app/platform/files';
import {
  SCREENS,
  canvasCards,
  daysUntil,
  docText,
  dueToday,
  livePages,
  nextMilestone,
  optionsOf,
  overdue,
  pageByTitle,
  propLabel,
  rowsOfTitle,
  sourceLinks,
} from './data';
import type { Screen } from './data';
import { DISCLOSURE_FILE, DisclosureLog, verifyDisclosure } from './disclosure';
import type { DisclosureEntry } from './disclosure';
import './shell.css';

// Whoop Whoop shell (1-week demo build): five screens over the Morrow engine.
// Edits go through engine commands (page.setProperties / page.create), so
// they land in the vault files; every edit also appends a disclosure line.
export function Shell() {
  const state = useWorkspace();
  const [screen, setScreen] = useState<Screen>('insight');
  const [openId, setOpenId] = useState<string | null>(null);
  const [entries, setEntries] = useState<DisclosureEntry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [logError, setLogError] = useState('');
  const pages = useMemo(() => livePages(state), [state]);
  const evidence = useMemo(
    () => pages.filter((p) => p.kind === 'page').sort((a, b) => a.title.localeCompare(b.title)),
    [pages],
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

  // one disclosure line per shell action; AI actions (Day 4) use the same path
  const record = (kind: string, summary: string) => {
    void log
      .append('user', kind, summary)
      .then(refreshLog)
      .catch((error: unknown) => setLogError(error instanceof Error ? error.message : String(error)));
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
          <span className="whoop-capsule">AI · Demo</span>
          <span className="whoop-synthetic">Synthetic data only</span>
        </header>
        {screen === 'insight' && <Insight />}
        {screen === 'chronology' && <Chronology />}
        {screen === 'canvas' && <Canvas />}
        {screen === 'timetable' && <Timetable />}
        {screen === 'disclosure' && <Disclosure />}
        {screen === 'doc' && open && (
          <article className="whoop-doc">
            <h1>{displayTitle(open)}</h1>
            <pre>{docText(state.docs[open.id]) || '(empty)'}</pre>
          </article>
        )}
      </main>
    </div>
  );

  function Insight() {
    const chron = rowsOfTitle(state, 'Chronology');
    const parent = pageByTitle(state, 'Chronology');
    const disputed = chron.filter((r) => propLabel(r, parent, 'status') === 'Disputed').length;
    const tt = rowsOfTitle(state, 'Timetable');
    const next = nextMilestone(tt);
    const late = overdue(tt).length;
    return (
      <section>
        <h1>AI Insight</h1>
        <div className="whoop-card">
          <h2>Today</h2>
          <p>{disputed} disputed events in the chronology need attention.</p>
          {next && (
            <p>
              Next milestone: {displayTitle(next)} in {daysUntil(String(next.properties.due))} days.
            </p>
          )}
          {late > 0 && <p>{late} timetable item(s) overdue.</p>}
          <p className="whoop-muted">Derived from the vault. AI chat arrives Day 4 of the one-week plan.</p>
        </div>
      </section>
    );
  }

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

  function Canvas() {
    const boards = canvasCards(state);
    return (
      <section>
        <h1>Canvas</h1>
        {boards.map((b) => (
          <div key={b.title}>
            <h2>{b.title}</h2>
            <div className="whoop-grid">
              {b.cards.map((c, i) => (
                <div key={i} className="whoop-card">
                  <pre>{c}</pre>
                </div>
              ))}
            </div>
          </div>
        ))}
        {boards.length === 0 && <p className="whoop-muted">No canvas in this vault.</p>}
      </section>
    );
  }

  function Timetable() {
    const parent = pageByTitle(state, 'Timetable');
    const rows = rowsOfTitle(state, 'Timetable');
    const next = nextMilestone(rows);
    const today = dueToday(rows);
    const late = overdue(rows);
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
              <strong>{daysUntil(String(next.properties.due))} days</strong> to {displayTitle(next)} (
              {String(next.properties.due)})
            </p>
          ) : (
            <p>No upcoming milestone.</p>
          )}
          <p className="whoop-muted">
            {today.length} due today · {late.length} overdue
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
                    <tr key={r.id} className={daysUntil(String(r.properties.due ?? '')) < 0 && r.properties.status !== 'done' ? 'whoop-late' : ''}>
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
    return (
      <section>
        <h1>Disclosure</h1>
        <div className="whoop-card">
          <p className="whoop-muted">
            Append-only log · {entries.length} entr{entries.length === 1 ? 'y' : 'ies'} · hash chain{' '}
            {chainOk === null ? 'checking…' : chainOk ? 'verified' : 'BROKEN'}
          </p>
          {logError && <p className="whoop-error">{logError}</p>}
          {entries.length === 0 ? (
            <p className="whoop-muted">No entries yet. Edits and AI actions will appear here and cannot be edited or deleted.</p>
          ) : (
            <table className="whoop-table">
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
