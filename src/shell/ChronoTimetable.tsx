// Lane C views: Chronology as a phase-grouped timeline and Timetable as
// a Gantt board (list view one toggle away). Editing still goes through
// the Shell's engine callbacks — these components only present.
import { ArrowLeft, ArrowRight, Clock, ExternalLink, Plus, X } from 'lucide-react';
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
} from './chronoTimeMath';
import type { WorkTime } from './chronoTimeMath';
import { getSession } from '../app/workspace';
import { claimLegacyEntry, legacyVaultScope, vaultScope } from './vaultSettings';
import './polish-chrono-timetable.css';

// ------------------------------------------------------------- work clock

/**
 * How long this case has actually been worked on, counted locally:
 * one second at a time while the tab is visible, the window focused
 * and the arbitrator not idle for 5 minutes. Persisted in
 * localStorage on this device only — labelled as a local count
 * wherever it is shown, never sent anywhere, never in the vault.
 */
export function useCaseWorkTime(enabled = true): WorkTime {
  // S10: work time is per case vault, not one global count
  const [worktimeKey] = useState(() => `${WORKTIME_KEY}:${vaultScope(getSession().location)}`);
  const [work, setWork] = useState<WorkTime>(() => {
    try {
      // patrol 1712/1722: claim the pre-widening scope's count into
      // the wide key on read and delete the legacy entry
      const legacyKey = `${WORKTIME_KEY}:${legacyVaultScope(getSession().location)}`;
      return parseWorkTime(claimLegacyEntry(localStorage, worktimeKey, legacyKey));
    } catch {
      return { totalSeconds: 0, sessions: 0 };
    }
  });
  // the ref is the running total; state is its throttled display copy
  const ref = useRef(work);
  useEffect(() => {
    if (!enabled) return; // read-only demo: no local count, nothing persisted
    const started: WorkTime = { ...ref.current, sessions: ref.current.sessions + 1 };
    ref.current = started;
    setWork(started);
    const persist = () => {
      try {
        localStorage.setItem(worktimeKey, JSON.stringify(ref.current));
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
  }, [worktimeKey, enabled]);
  return enabled ? work : { totalSeconds: 0, sessions: 0 };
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

/**
 * Detail body for display only (the vault text is untouched): seed
 * bodies end with "Source: [[…]]", and docText drops the wikilink node,
 * leaving a dangling "Source:" line under the source chips that already
 * show the link (Kimi polish3 P1-1). Drop a bare Source: line; a line
 * that still carries text after the colon is real content and stays.
 */
export function detailBodyText(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*Source:\s*$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type StatusFilter = 'all' | 'Disputed' | 'To check' | 'Agreed';

export function ChronologyView({
  rows,
  parent,
  suggestion,
  work,
  onAdd,
  onOpenRow,
  onOpenSource,
  hasSource,
  detailText,
  renderSelect,
  renderDate,
  readOnly = false,
}: {
  rows: PageMeta[];
  parent: PageMeta | undefined;
  suggestion: ReactNode;
  work: WorkTime;
  readOnly?: boolean;
  onAdd?: (item: {
    title: string;
    date: string;
    party: string;
    status: string;
    source: string;
    amount: number | null;
  }) => void;
  onOpenRow: (row: PageMeta) => void;
  onOpenSource: (title: string) => void;
  /** true when the referenced source exists and is readable in this vault */
  hasSource?: (title: string) => boolean;
  /** body text of a row's own page, for the large detail panel */
  detailText?: (row: PageMeta) => string;
  renderSelect: (row: PageMeta, propKey: string) => ReactNode;
  renderDate: (row: PageMeta, value: string, label: string) => ReactNode;
}) {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDate, setNewDate] = useState('');
  const [newParty, setNewParty] = useState(optionsOf(parent, 'party')[0]?.id ?? '');
  const [newStatus, setNewStatus] = useState(
    optionsOf(parent, 'status').find((o) => o.id === 'to-check')?.id ??
      optionsOf(parent, 'status')[0]?.id ??
      '',
  );
  const [newSource, setNewSource] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const submitAdd = () => {
    const amount = Number(newAmount);
    onAdd?.({
      title: newTitle.trim(),
      date: newDate,
      party: newParty,
      status: newStatus,
      source: newSource.trim(),
      amount: newAmount.trim() && Number.isFinite(amount) ? amount : null,
    });
    setNewTitle('');
    setNewDate('');
    setNewSource('');
    setNewAmount('');
    setFormOpen(false);
  };
  const summary = useMemo(() => chronologySummary(rows, parent), [rows, parent]);
  const phases = useMemo(() => chronologyPhases(rows, parent), [rows, parent]);
  const maxAmount = summary.maxAmount ?? 0;
  const [detailId, setDetailId] = useState<string | null>(null);
  const [activePhase, setActivePhase] = useState<string | null>(null);
  const visiblePhases = phases
    .map((phase) => ({
      phase,
      visible:
        filter === 'all'
          ? phase.rows
          : phase.rows.filter((r) => propLabel(r, parent, 'status') === filter),
    }))
    .filter(({ visible }) => visible.length > 0);
  const flatVisible = visiblePhases.flatMap(({ visible }) => visible);
  const detailIndex = detailId ? flatVisible.findIndex((r) => r.id === detailId) : -1;
  const detail = detailIndex >= 0 ? flatVisible[detailIndex] : undefined;
  // right-hand phase ticks follow the scroll position (brief 72 §15)
  useEffect(() => {
    const heads = visiblePhases
      .map(({ phase }) => document.getElementById(`ct-phase-${phase.id}`))
      .filter((el): el is HTMLElement => !!el);
    if (!heads.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) setActivePhase(e.target.id.replace('ct-phase-', ''));
      },
      { rootMargin: '-25% 0px -65% 0px' },
    );
    heads.forEach((h) => io.observe(h));
    return () => io.disconnect();
    // re-observe when the visible phase set changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visiblePhases.map(({ phase }) => phase.id).join(',')]);
  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetailId(null);
      if (e.key === 'ArrowRight' && detailIndex < flatVisible.length - 1)
        setDetailId(flatVisible[detailIndex + 1]!.id);
      if (e.key === 'ArrowLeft' && detailIndex > 0)
        setDetailId(flatVisible[detailIndex - 1]!.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail, detailIndex, flatVisible]);
  const renderSourceChip = (title: string, extraClass = '') => {
    const resolved = !hasSource || hasSource(title);
    if (!resolved) {
      return (
        <span
          key={title}
          className={`whoop-source is-missing${extraClass}`}
          role="status"
          aria-label={`Missing source: ${title}`}
          title="Source document is not in this case vault"
        >
          {title} · missing
        </span>
      );
    }
    return (
      <button
        key={title}
        className={`whoop-source${extraClass}`}
        onClick={() => onOpenSource(title)}
      >
        {title}
      </button>
    );
  };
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
        {onAdd && (
        <button
          className="whoop-add-entry"
          aria-label="New chronology event"
          aria-expanded={formOpen}
          title="Add an event by hand — no AI involved"
          onClick={() => setFormOpen((o) => !o)}
        >
          <Plus size={14} aria-hidden /> Add event
        </button>
        )}
        {!readOnly && <WorkTimeChip work={work} />}
      </div>
      {suggestion}
      {onAdd && formOpen && (
        <div className="whoop-card ct-add-form">
          <input
            className="whoop-input"
            placeholder="Event"
            aria-label="New chronology event title"
            autoFocus
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <input
            className="whoop-date"
            type="date"
            aria-label="New chronology event date"
            value={newDate}
            onChange={(e) => setNewDate(e.target.value)}
          />
          <select
            className="whoop-select"
            aria-label="New chronology event party"
            value={newParty}
            onChange={(e) => setNewParty(e.target.value)}
          >
            {optionsOf(parent, 'party').map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <select
            className="whoop-select"
            aria-label="New chronology event status"
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value)}
          >
            {optionsOf(parent, 'status').map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <input
            className="whoop-input"
            placeholder="Source (e.g. C-10)"
            aria-label="New chronology event source"
            value={newSource}
            onChange={(e) => setNewSource(e.target.value)}
          />
          <input
            className="whoop-input ct-add-amount"
            placeholder="Amount GBP"
            aria-label="New chronology event amount"
            inputMode="decimal"
            value={newAmount}
            onChange={(e) => setNewAmount(e.target.value)}
          />
          <button
            className="whoop-add-btn"
            aria-label="Add chronology event"
            disabled={!newTitle.trim() || !newDate}
            onClick={submitAdd}
          >
            Add
          </button>
          <button className="whoop-link" onClick={() => setFormOpen(false)}>
            Cancel
          </button>
          <span className="ct-add-note">Manual entry · no AI invoked · recorded in Disclosure as Manual</span>
        </div>
      )}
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
      {visiblePhases.length > 1 && (
        <nav className="ct-phase-dots" aria-label="Chronology sections">
          {visiblePhases.map(({ phase, visible }) => (
            <button
              key={phase.id}
              type="button"
              className={`ct-phase-dot${(activePhase ?? visiblePhases[0]!.phase.id) === phase.id ? ' on' : ''}`}
              aria-label={`${phase.label}: ${visible.length} events`}
              aria-current={
                (activePhase ?? visiblePhases[0]!.phase.id) === phase.id ? 'true' : undefined
              }
              onClick={() =>
                document
                  .getElementById(`ct-phase-${phase.id}`)
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
            >
              <i aria-hidden />
              <span className="ct-phase-tip" aria-hidden>
                <b>{phase.label}</b>
                <span>
                  {visible.length} events
                  {phase.disputed > 0 && ` · ${phase.disputed} disputed`}
                  {phase.toCheck > 0 && ` · ${phase.toCheck} to check`}
                </span>
              </span>
            </button>
          ))}
        </nav>
      )}
      {visiblePhases.map(({ phase, visible }) => {
        return (
          <div key={phase.id} id={`ct-phase-${phase.id}`} className={`ct-phase ct-phase-${phase.id}`}>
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
                      <button
                        className="whoop-link ct-event-title"
                        aria-haspopup="dialog"
                        onClick={() => setDetailId(r.id)}
                      >
                        {stripDatePrefix(displayTitle(r))}
                      </button>
                      {propLabel(r, parent, 'party') === 'Both' && status === 'Agreed' && (
                        <span className="ct-both-agreed">[ Both agreed ]</span>
                      )}
                      <div className="whoop-sources">
                        {sourceLinks(r).length > 0 ? (
                          sourceLinks(r).map((title) => renderSourceChip(title))
                        ) : (
                          <span
                            className="whoop-source is-missing"
                            role="status"
                            title="No source document is linked to this event"
                          >
                            No source linked
                          </span>
                        )}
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
      {rows.length === 0 && (
        <p className="whoop-muted ct-empty">
          No events yet.
          {onAdd && (
            <>
              {' '}
              <button className="whoop-link" onClick={() => setFormOpen(true)}>
                Add the first event
              </button>
            </>
          )}
        </p>
      )}
      {detail && (
        <div className="ct-detail-backdrop" onClick={() => setDetailId(null)}>
          <div
            className="ct-detail"
            role="dialog"
            aria-modal="true"
            aria-label={stripDatePrefix(displayTitle(detail))}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ct-detail-top">
              <span className="ct-detail-count">
                {detailIndex + 1} / {flatVisible.length}
              </span>
              <span className="ct-detail-nav">
                <button
                  className="whoop-icon-btn"
                  aria-label="Previous event"
                  disabled={detailIndex <= 0}
                  onClick={() => setDetailId(flatVisible[detailIndex - 1]!.id)}
                >
                  <ArrowLeft size={16} aria-hidden />
                </button>
                <button
                  className="whoop-icon-btn"
                  aria-label="Next event"
                  disabled={detailIndex >= flatVisible.length - 1}
                  onClick={() => setDetailId(flatVisible[detailIndex + 1]!.id)}
                >
                  <ArrowRight size={16} aria-hidden />
                </button>
                <button
                  className="whoop-icon-btn"
                  aria-label="Close event detail"
                  autoFocus
                  onClick={() => setDetailId(null)}
                >
                  <X size={16} aria-hidden />
                </button>
              </span>
            </div>
            <h2 className="ct-detail-title">{stripDatePrefix(displayTitle(detail))}</h2>
            {propLabel(detail, parent, 'party') === 'Both' &&
              propLabel(detail, parent, 'status') === 'Agreed' && (
                <span className="ct-both-agreed ct-both-agreed-lg">[ Both agreed ]</span>
              )}
            <dl className="ct-detail-fields">
              <div>
                <dt>Date</dt>
                <dd>
                  {renderDate(
                    detail,
                    String(detail.properties.date ?? ''),
                    `${displayTitle(detail)} date`,
                  )}
                </dd>
              </div>
              <div>
                <dt>Party</dt>
                <dd>{renderSelect(detail, 'party')}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{renderSelect(detail, 'status')}</dd>
              </div>
              {typeof detail.properties.amount === 'number' && (
                <div>
                  <dt>Amount</dt>
                  <dd className="ct-detail-amount">{fmtAmount(detail.properties.amount)}</dd>
                </div>
              )}
            </dl>
            <div className="ct-detail-sources">
              <span>Source</span>
              {sourceLinks(detail).length > 0 ? (
                sourceLinks(detail).map((title) => renderSourceChip(title, ' ct-detail-source'))
              ) : (
                <span
                  className="whoop-source is-missing ct-detail-source"
                  role="status"
                  title="No source document is linked to this event"
                >
                  No source linked
                </span>
              )}
            </div>
            {detailText && detailBodyText(detailText(detail)) && (
              <p className="ct-detail-body">{detailBodyText(detailText(detail))}</p>
            )}
            <div className="ct-detail-foot">
              <button className="whoop-add-btn ct-detail-open" onClick={() => onOpenRow(detail)}>
                Open document <ExternalLink size={13} aria-hidden />
              </button>
            </div>
          </div>
        </div>
      )}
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
  readOnly = false,
}: {
  rows: PageMeta[];
  parent: PageMeta | undefined;
  readOnly?: boolean;
  today: Date;
  demoClock: string;
  onClock: (value: string) => void;
  suggestion: ReactNode;
  work: WorkTime;
  onAdd?: (item: { title: string; due: string; stage: string; owner: string }) => void;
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
    if (readOnly) return; // demo: session-only, nothing stored
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // session-only
    }
  };
  const [formOpen, setFormOpen] = useState(false);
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
        {onAdd && (
        <button
          className="whoop-add-entry"
          aria-label="New timetable item"
          aria-expanded={formOpen}
          title="Add a deadline by hand — no AI involved"
          onClick={() => setFormOpen((o) => !o)}
        >
          <Plus size={14} aria-hidden /> Add deadline
        </button>
        )}
        {!readOnly && <WorkTimeChip work={work} />}
      </div>
      {suggestion}
      {onAdd && formOpen && (
      <div className="whoop-card whoop-add ct-add-form">
        <input
          className="whoop-input"
          placeholder="New item"
          autoFocus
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
          aria-label="Add timetable item"
          disabled={!title.trim() || !due}
          onClick={() => {
            onAdd?.({ title: title.trim(), due, stage, owner });
            setTitle('');
            setDue('');
            setFormOpen(false);
          }}
        >
          Add
        </button>
        <button className="whoop-link" onClick={() => setFormOpen(false)}>
          Cancel
        </button>
        <span className="ct-add-note">Manual entry · no AI invoked · recorded in Disclosure as Manual</span>
      </div>
      )}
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
          {readOnly ? (
            <p className="whoop-clock ct-clock">
              <span className="whoop-muted">Today · {fmtDate(todayKey(today))}</span>
            </p>
          ) : (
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
          )}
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
            <p className="whoop-muted">
            No deadlines yet.
            {onAdd && (
              <>
                {' '}
                <button className="whoop-link" onClick={() => setFormOpen(true)}>
                  Add the first deadline
                </button>
              </>
            )}
          </p>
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

    </section>
  );
}
