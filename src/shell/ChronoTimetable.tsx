// Lane C views: Chronology as a phase-grouped timeline and Timetable as
// a Gantt board (list view one toggle away). Editing still goes through
// the Shell's engine callbacks — these components only present.
import { Clock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { displayTitle } from '../core/model';
import type { PageMeta } from '../core/model';
import {
  daysUntil,
  dueToday,
  fmtDate,
  nextMilestone,
  optionsOf,
  overdue,
  propLabel,
  sourceLinks,
  stripDatePrefix,
  todayKey,
} from './data';
import {
  WORKTIME_KEY,
  chronologyPhases,
  chronologySummary,
  countsAsWork,
  fmtAmount,
  fmtWorkTime,
  ganttModel,
  parseWorkTime,
} from './chronoTimetable';
import type { WorkTime } from './chronoTimetable';
import './polish-chrono-timetable.css';

// ------------------------------------------------------------- work clock

/**
 * How long this case has actually been worked on, counted locally:
 * one second at a time while the tab is visible, the window focused
 * and the arbitrator not idle for 5 minutes. Persisted in
 * localStorage on this device only — labelled as a local count
 * wherever it is shown, never sent anywhere, never in the vault.
 */
export function useCaseWorkTime(): WorkTime {
  const [work, setWork] = useState<WorkTime>(() => {
    try {
      return parseWorkTime(localStorage.getItem(WORKTIME_KEY));
    } catch {
      return { totalSeconds: 0, sessions: 0 };
    }
  });
  // the ref is the running total; state is its throttled display copy
  const ref = useRef(work);
  useEffect(() => {
    const started: WorkTime = { ...ref.current, sessions: ref.current.sessions + 1 };
    ref.current = started;
    setWork(started);
    const persist = () => {
      try {
        localStorage.setItem(WORKTIME_KEY, JSON.stringify(ref.current));
      } catch {
        // storage unavailable: the count lasts for the session
      }
    };
    persist();
    let lastActivity = Date.now();
    const active = () => {
      lastActivity = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, active, { passive: true }));
    let sincePersist = 0;
    const timer = window.setInterval(() => {
      const counts = countsAsWork({
        visible: document.visibilityState === 'visible',
        focused: document.hasFocus(),
        idleSeconds: (Date.now() - lastActivity) / 1000,
      });
      if (!counts) return;
      ref.current = { ...ref.current, totalSeconds: ref.current.totalSeconds + 1 };
      sincePersist += 1;
      // re-render at most every 15s; the chip shows minutes, not a stopwatch
      if (ref.current.totalSeconds < 60 || ref.current.totalSeconds % 15 === 0) setWork(ref.current);
      if (sincePersist >= 5) {
        sincePersist = 0;
        persist();
      }
    }, 1000);
    const onHide = () => {
      if (document.visibilityState === 'hidden') persist();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', persist);
    return () => {
      window.clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, active));
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', persist);
      persist();
    };
    // mount once: a session is one mount of the shell
  }, []);
  return work;
}

export function WorkTimeChip({ work }: { work: WorkTime }) {
  return (
    <span
      className="ct-worktime"
      title="Active time on this case, counted on this device only (visible, focused, not idle). Not recorded in the vault or disclosure log."
    >
      <Clock size={13} aria-hidden /> Worked on this case {fmtWorkTime(work.totalSeconds)}
      <span className="ct-worktime-note">
        local count · {work.sessions} session{work.sessions === 1 ? '' : 's'}
      </span>
    </span>
  );
}

// -------------------------------------------------------------- Chronology

type StatusFilter = 'all' | 'Disputed' | 'To check' | 'Agreed';

export function ChronologyView({
  rows,
  parent,
  suggestion,
  work,
  onOpenRow,
  onOpenSource,
  renderSelect,
  renderDate,
}: {
  rows: PageMeta[];
  parent: PageMeta | undefined;
  suggestion: ReactNode;
  work: WorkTime;
  onOpenRow: (row: PageMeta) => void;
  onOpenSource: (title: string) => void;
  renderSelect: (row: PageMeta, propKey: string) => ReactNode;
  renderDate: (row: PageMeta, value: string, label: string) => ReactNode;
}) {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const summary = useMemo(() => chronologySummary(rows, parent), [rows, parent]);
  const phases = useMemo(() => chronologyPhases(rows, parent), [rows, parent]);
  const maxAmount = summary.maxAmount ?? 0;
  const chips: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All events', count: summary.total },
    { id: 'Disputed', label: 'Disputed', count: summary.disputed },
    { id: 'To check', label: 'To check', count: summary.toCheck },
    { id: 'Agreed', label: 'Agreed', count: summary.agreed },
  ];
  return (
    <section className="ct-screen">
      <div className="ct-head">
        <h1>Chronology</h1>
        <WorkTimeChip work={work} />
      </div>
      {suggestion}
      <div className="ct-chrono-meta">
        <span>
          {summary.total} events · {summary.span}
        </span>
        {summary.maxAmount !== null && (
          <span title="Largest single amount on the record; amounts repeat across events, so they are not summed">
            amounts up to {fmtAmount(summary.maxAmount)}
          </span>
        )}
        <span className="ct-filters" role="group" aria-label="Filter by status">
          {chips.map((c) => (
            <button
              key={c.id}
              className={`ct-filter${filter === c.id ? ' on' : ''} ct-filter-${c.id.toLowerCase().replace(' ', '-')}`}
              aria-pressed={filter === c.id}
              onClick={() => setFilter(c.id)}
            >
              {c.label} {c.count}
            </button>
          ))}
        </span>
      </div>
      {phases.map((phase) => {
        const visible =
          filter === 'all'
            ? phase.rows
            : phase.rows.filter((r) => propLabel(r, parent, 'status') === filter);
        if (!visible.length) return null;
        return (
          <div key={phase.id} className={`ct-phase ct-phase-${phase.id}`}>
            <div className="ct-phase-head">
              <h2>{phase.label}</h2>
              <span className="ct-phase-range">
                {phase.from && fmtDate(phase.from)}
                {phase.to && phase.to !== phase.from && ` – ${fmtDate(phase.to)}`}
              </span>
              <span className="ct-phase-counts">
                {phase.rows.length} events
                {phase.disputed > 0 && (
                  <span className="ct-count-disputed"> · {phase.disputed} disputed</span>
                )}
                {phase.toCheck > 0 && <span> · {phase.toCheck} to check</span>}
                {phase.maxAmount !== null && <span> · up to {fmtAmount(phase.maxAmount)}</span>}
              </span>
            </div>
            <ol className="ct-timeline">
              {visible.map((r) => {
                const status = propLabel(r, parent, 'status');
                const amount = typeof r.properties.amount === 'number' ? r.properties.amount : null;
                return (
                  <li
                    key={r.id}
                    className={`ct-event ct-event-${status.toLowerCase().replace(' ', '-')}`}
                  >
                    <span className="ct-dot" aria-hidden />
                    <div className="ct-event-date">
                      {renderDate(r, String(r.properties.date ?? ''), `${displayTitle(r)} date`)}
                    </div>
                    <div className="ct-event-main">
                      <button className="whoop-link ct-event-title" onClick={() => onOpenRow(r)}>
                        {stripDatePrefix(displayTitle(r))}
                      </button>
                      <div className="whoop-sources">
                        {sourceLinks(r).map((title) => (
                          <button
                            key={title}
                            className="whoop-source"
                            onClick={() => onOpenSource(title)}
                          >
                            {title}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="ct-event-party">{renderSelect(r, 'party')}</div>
                    <div className="ct-event-status">
                      <span
                        className={`whoop-badge ${status.toLowerCase().replace(' ', '-')}`}
                      >
                        {renderSelect(r, 'status')}
                      </span>
                    </div>
                    <div className="ct-event-amount">
                      {amount !== null && (
                        <>
                          <span>{fmtAmount(amount)}</span>
                          <span
                            className="ct-amount-bar"
                            aria-hidden
                            style={{
                              width: `${maxAmount ? Math.max(8, (amount / maxAmount) * 100) : 0}%`,
                            }}
                          />
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
      {rows.length === 0 && <p className="whoop-muted">No chronology events in this vault yet.</p>}
    </section>
  );
}

// --------------------------------------------------------------- Timetable

const VIEW_KEY = 'whoop-timetable-view';

export function TimetableView({
  rows,
  parent,
  today,
  demoClock,
  onClock,
  suggestion,
  work,
  onAdd,
  renderSelect,
  renderDate,
}: {
  rows: PageMeta[];
  parent: PageMeta | undefined;
  today: Date;
  demoClock: string;
  onClock: (value: string) => void;
  suggestion: ReactNode;
  work: WorkTime;
  onAdd: (item: { title: string; due: string; stage: string; owner: string }) => void;
  renderSelect: (row: PageMeta, propKey: string) => ReactNode;
  renderDate: (row: PageMeta, value: string, label: string) => ReactNode;
}) {
  const next = nextMilestone(rows, today);
  const dueNow = dueToday(rows, today);
  const late = overdue(rows, today);
  const stages = optionsOf(parent, 'stage');
  const [view, setView] = useState<'gantt' | 'list'>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'gantt';
    } catch {
      return 'gantt';
    }
  });
  const chooseView = (v: 'gantt' | 'list') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // session-only
    }
  };
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [stage, setStage] = useState(stages[0]?.id ?? '');
  const [owner, setOwner] = useState(optionsOf(parent, 'owner')[0]?.id ?? '');
  const gantt = useMemo(() => ganttModel(rows, today), [rows, today]);

  const dueLabel = (daysLeft: number, done: boolean) => {
    if (done) return 'done';
    if (daysLeft < 0) return `${-daysLeft}d overdue`;
    if (daysLeft === 0) return 'due today';
    return `in ${daysLeft}d`;
  };

  return (
    <section className="ct-screen">
      <div className="ct-head">
        <h1>Timetable</h1>
        <WorkTimeChip work={work} />
      </div>
      {suggestion}
      <div className="whoop-card ct-board">
        <div className="ct-board-main">
          {next ? (
            <p className="ct-next">
              <strong>{daysUntil(String(next.properties.due), today)} days</strong> to{' '}
              {stripDatePrefix(displayTitle(next))} ({fmtDate(String(next.properties.due))})
            </p>
          ) : (
            <p className="ct-next">No upcoming milestone.</p>
          )}
          <p className="whoop-muted ct-board-counts">
            {dueNow.length} due today ·{' '}
            <span className={late.length ? 'ct-overdue-text' : undefined}>
              {late.length} overdue
            </span>
          </p>
        </div>
        <div className="ct-board-side">
          <div className="ct-view-toggle" role="group" aria-label="Timetable view">
            <button
              className={view === 'gantt' ? 'on' : ''}
              aria-pressed={view === 'gantt'}
              onClick={() => chooseView('gantt')}
            >
              Gantt
            </button>
            <button
              className={view === 'list' ? 'on' : ''}
              aria-pressed={view === 'list'}
              onClick={() => chooseView('list')}
            >
              List
            </button>
          </div>
          <p className="whoop-clock ct-clock">
            <label>
              Today{' '}
              <input
                className="whoop-date"
                type="date"
                aria-label="Demo clock today"
                value={demoClock || todayKey(today)}
                onChange={(e) => onClock(e.target.value)}
              />
            </label>{' '}
            {demoClock ? (
              <>
                <span className="whoop-muted">Demo today · {demoClock}</span>{' '}
                <button className="whoop-link whoop-clock-reset" onClick={() => onClock('')}>
                  Use real today
                </button>
              </>
            ) : (
              <span className="whoop-muted">real today</span>
            )}
          </p>
        </div>
      </div>

      {view === 'gantt' ? (
        <div className="ct-gantt" role="img" aria-label="Timetable Gantt chart">
          <div className="ct-gantt-axis" aria-hidden>
            <span className="ct-gantt-label-spacer" />
            <span className="ct-gantt-track ct-gantt-ticks">
              {gantt.ticks.map((t) => (
                <span key={t.label} className="ct-tick" style={{ left: `${t.left}%` }}>
                  {t.label}
                </span>
              ))}
              {gantt.todayLeft !== null && (
                <span className="ct-today-tag" style={{ left: `${gantt.todayLeft}%` }}>
                  Today
                </span>
              )}
            </span>
            <span className="ct-gantt-due-spacer" />
          </div>
          {gantt.bars.map((bar) => {
            const stageName = propLabel(bar.row, parent, 'stage');
            const ownerName = propLabel(bar.row, parent, 'owner');
            const statusName = propLabel(bar.row, parent, 'status');
            return (
              <div
                key={bar.row.id}
                className={`ct-gantt-row${bar.overdueDays > 0 ? ' overdue' : ''}${bar.done ? ' done' : ''}`}
              >
                <div className="ct-gantt-label">
                  <span className="ct-gantt-title">
                    {bar.milestone && <span className="ct-diamond" aria-hidden />}
                    {bar.title}
                  </span>
                  <span className="ct-gantt-sub">
                    {[stageName, ownerName, statusName].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="ct-gantt-track">
                  {gantt.ticks.map((t) => (
                    <span
                      key={t.label}
                      className="ct-gridline"
                      style={{ left: `${t.left}%` }}
                      aria-hidden
                    />
                  ))}
                  {gantt.todayLeft !== null && (
                    <span
                      className="ct-today-line"
                      style={{ left: `${gantt.todayLeft}%` }}
                      aria-hidden
                    />
                  )}
                  <span
                    className={`ct-bar${bar.milestone ? ' milestone' : ''}`}
                    style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                    title={`${bar.title}: ${fmtDate(bar.start)} → ${fmtDate(bar.due)} (${dueLabel(bar.daysLeft, bar.done)})`}
                  />
                </div>
                <div className="ct-gantt-due">
                  {renderDate(bar.row, bar.due, `${displayTitle(bar.row)} due`)}
                  <span
                    className={`ct-due-label${bar.overdueDays > 0 ? ' overdue' : ''}`}
                  >
                    {dueLabel(bar.daysLeft, bar.done)}
                  </span>
                </div>
              </div>
            );
          })}
          {gantt.bars.length === 0 && (
            <p className="whoop-muted">No dated timetable items yet.</p>
          )}
          <p className="ct-gantt-note">
            Bars run from the previous deadline to each due date; ◆ marks a milestone.
          </p>
        </div>
      ) : (
        stages.map((s) => {
          const inStage = rows.filter((r) => r.properties.stage === s.id);
          if (!inStage.length) return null;
          return (
            <div key={s.id} className="ct-stage">
              <h2>{s.name}</h2>
              <table className="whoop-table">
                <tbody>
                  {inStage.map((r) => {
                    const days = daysUntil(String(r.properties.due ?? ''), today);
                    const isLate = days < 0 && r.properties.status !== 'done';
                    return (
                      <tr key={r.id} className={isLate ? 'whoop-late' : ''}>
                        <td className="whoop-nowrap">
                          {renderDate(r, String(r.properties.due ?? ''), `${displayTitle(r)} due`)}
                          <div className={`ct-due-label${isLate ? ' overdue' : ''}`}>
                            {dueLabel(days, r.properties.status === 'done')}
                          </div>
                        </td>
                        <td>
                          {stripDatePrefix(displayTitle(r))}
                          {r.properties.milestone === true && (
                            <span className="whoop-badge milestone">Milestone</span>
                          )}
                        </td>
                        <td>{renderSelect(r, 'owner')}</td>
                        <td>{renderSelect(r, 'status')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })
      )}

      <div className="whoop-card whoop-add">
        <input
          className="whoop-input"
          placeholder="New item"
          aria-label="New timetable item title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          className="whoop-date"
          type="date"
          aria-label="New item due date"
          value={due}
          onChange={(e) => setDue(e.target.value)}
        />
        <select
          className="whoop-select"
          aria-label="New item stage"
          value={stage}
          onChange={(e) => setStage(e.target.value)}
        >
          {stages.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <select
          className="whoop-select"
          aria-label="New item owner"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          {optionsOf(parent, 'owner').map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <button
          className="whoop-add-btn"
          disabled={!title.trim() || !due}
          onClick={() => {
            onAdd({ title: title.trim(), due, stage, owner });
            setTitle('');
            setDue('');
          }}
        >
          Add
        </button>
      </div>
    </section>
  );
}
