import { useMemo, useState } from 'react';
import { displayTitle } from '../core/model';
import type { PageMeta } from '../core/model';
import { useWorkspace } from '../app/workspace';
import { SCREENS, canvasCards, daysUntil, docText, livePages, pageByTitle, propLabel, rowsOfTitle } from './data';
import type { Screen } from './data';
import './shell.css';

// Whoop Whoop shell (1-week demo build): five screens over the Morrow engine.
// Reads session state only; writes go through commands in later steps.
export function Shell() {
  const state = useWorkspace();
  const [screen, setScreen] = useState<Screen>('insight');
  const [openId, setOpenId] = useState<string | null>(null);
  const pages = useMemo(() => livePages(state), [state]);
  const evidence = useMemo(
    () => pages.filter((p) => p.kind === 'page').sort((a, b) => a.title.localeCompare(b.title)),
    [pages],
  );
  const open = openId ? state.pages[openId] : undefined;

  const openDoc = (p: PageMeta) => { setOpenId(p.id); setScreen('doc'); };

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
        {screen === 'chronology' && <Chronology onOpen={openDoc} />}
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
    const next = tt.find((r) => daysUntil(String(r.properties.due ?? '')) >= 0);
    return (
      <section>
        <h1>AI Insight</h1>
        <div className="whoop-card">
          <h2>Today</h2>
          <p>{disputed} disputed events in the chronology need attention.</p>
          {next && <p>Next milestone: {displayTitle(next)} in {daysUntil(String(next.properties.due))} days.</p>}
          <p className="whoop-muted">Derived from the vault. AI chat arrives Day 4 of the one-week plan.</p>
        </div>
      </section>
    );
  }

  function Chronology({ onOpen }: { onOpen: (p: PageMeta) => void }) {
    const parent = pageByTitle(state, 'Chronology');
    const rows = rowsOfTitle(state, 'Chronology');
    return (
      <section>
        <h1>Chronology</h1>
        <table className="whoop-table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{String(r.properties.date ?? '')}</td>
                <td><button className="whoop-link" onClick={() => onOpen(r)}>{displayTitle(r)}</button></td>
                <td>{propLabel(r, parent, 'party')}</td>
                <td><span className={`whoop-badge ${propLabel(r, parent, 'status').toLowerCase()}`}>{propLabel(r, parent, 'status')}</span></td>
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
              {b.cards.map((c, i) => <div key={i} className="whoop-card"><pre>{c}</pre></div>)}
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
    const next = rows.find((r) => daysUntil(String(r.properties.due ?? '')) >= 0);
    return (
      <section>
        <h1>Timetable</h1>
        {next && <div className="whoop-card"><strong>{daysUntil(String(next.properties.due))} days</strong> to {displayTitle(next)}</div>}
        <table className="whoop-table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{String(r.properties.due ?? '')}</td>
                <td>{displayTitle(r)}</td>
                <td>{propLabel(r, parent, 'stage')}</td>
                <td>{propLabel(r, parent, 'owner')}</td>
                <td>{propLabel(r, parent, 'status')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  function Disclosure() {
    const log = pageByTitle(state, 'Disclosure Log');
    return (
      <section>
        <h1>Disclosure</h1>
        <div className="whoop-card">
          <pre>{log ? docText(state.docs[log.id]) : 'No disclosure log page yet. Append-only log arrives Day 3.'}</pre>
        </div>
      </section>
    );
  }
}
