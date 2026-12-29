// RevisionBar: the Word "Review" pane for one document's tracked changes.
//
// Lists every pending revision with its author, time and rationale, and
// lets the arbitrator accept/reject one or all. Also carries the two
// Word controls arbitrators reach for: the Track Changes switch and the
// display mode (All Markup / No Markup / Original).
//
// The component is controlled and stateless about the document: it takes
// the marked text, and every decision calls onChange(newText, event).
// The event is disclosure-ready — the parent appends it to the log:
//   onRevisionEvent={(e) => void log.append(e.actor, e.kind, e.summary)}
// Toggling tracking off also emits an event (that is precisely the act
// the disclosure log exists to record); switching display mode does not
// (it changes nothing but the view).
//
// Styles are scoped under tc- class names and injected with the
// component, so this file can be dropped into DocScreen (or a right-rail
// tab) without touching shell.css.

import { useMemo, useState } from 'react';
import {
  acceptAllRevisions,
  acceptRevision,
  authorLabel,
  colorForAuthor,
  parseRevisions,
  parseSegments,
  rejectAllRevisions,
  rejectRevision,
} from './trackchanges';
import type { Revision, RevisionDisplayMode, RevisionEvent } from './trackchanges';

export interface RevisionBarProps {
  /** Document text carrying revision markup (see trackchanges.ts). */
  text: string;
  /** Called with the new marked text after an accept/reject decision. */
  onChange: (text: string, event: RevisionEvent) => void;
  /** Disclosure hook: every revision event, including tracking toggles. */
  onRevisionEvent?: (event: RevisionEvent) => void;
  /** Track-changes switch. Controlled when provided, else internal. */
  tracking?: boolean;
  onTrackingChange?: (tracking: boolean) => void;
  /** Word display mode. Controlled when provided, else internal. */
  displayMode?: RevisionDisplayMode;
  onDisplayModeChange?: (mode: RevisionDisplayMode) => void;
  /** A decision is being applied (async write-back): every decision
   *  control locks, so Accept-then-Reject cannot double-fire (wave11). */
  disabled?: boolean;
  /** Clicking a revision card (e.g. scroll the editor to it). */
  onSelectRevision?: (revision: Revision) => void;
  /** Show the rendered document preview under the list. Default true;
   *  turn off when the editor itself renders the markup. */
  showPreview?: boolean;
  title?: string;
}

const TC_CSS = `
.tc-bar{font:13px/1.45 -apple-system,"Segoe UI",Inter,sans-serif;color:#202124;background:#fff;border:1px solid #e5e5e2;border-radius:10px;overflow:hidden}
.tc-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid #e5e5e2;background:#fbfbfa}
.tc-title{font-weight:600;font-size:13px}
.tc-count{background:#eaf0f6;color:#25466a;border-radius:999px;padding:0 8px;font-size:12px;font-weight:600}
.tc-spacer{flex:1}
.tc-switch{display:inline-flex;align-items:center;gap:7px;background:none;border:0;cursor:pointer;font:inherit;color:#202124;padding:2px}
.tc-track{width:34px;height:19px;border-radius:999px;background:#d4d4d0;position:relative;transition:background .15s;flex:none}
.tc-track::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .15s}
.tc-switch[aria-checked="true"] .tc-track{background:#25466a}
.tc-switch[aria-checked="true"] .tc-track::after{left:17px}
.tc-switch:focus-visible,.tc-btn:focus-visible,.tc-select:focus-visible{outline:2px solid #25466a;outline-offset:1px}
.tc-select{font:inherit;font-size:12.5px;padding:3px 6px;border:1px solid #d9d9d4;border-radius:6px;background:#fff;color:#202124}
.tc-btn{font:inherit;font-size:12.5px;padding:4px 10px;border:1px solid #d9d9d4;border-radius:6px;background:#fff;color:#202124;cursor:pointer}
.tc-btn:hover:not(:disabled){background:#f5f5f3}
.tc-btn:disabled{opacity:.45;cursor:default}
.tc-btn-accept{border-color:#a6c8a6;color:#14532d}
.tc-btn-reject{border-color:#e3b3ae;color:#7a271a}
.tc-list{list-style:none;margin:0;padding:0;max-height:420px;overflow:auto}
.tc-item{padding:10px 12px;border-bottom:1px solid #f0f0ec}
.tc-item:last-child{border-bottom:0}
.tc-item-clickable{cursor:pointer}
.tc-item-clickable:hover{background:#fbfbfa}
.tc-meta{display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:#65686d;font-size:12px;margin-bottom:5px}
.tc-dot{width:8px;height:8px;border-radius:50%;flex:none}
.tc-author{font-weight:600;color:#202124}
.tc-badge{border:1px solid #e5e5e2;border-radius:999px;padding:0 7px;font-size:11px;color:#65686d;background:#fbfbfa}
.tc-body{font-size:13.5px;white-space:pre-wrap;word-break:break-word}
.tc-del{text-decoration:line-through;text-decoration-thickness:1.5px;border-radius:3px;padding:0 1px}
.tc-ins{text-decoration:underline;text-underline-offset:2px;border-radius:3px;padding:0 1px}
.tc-arrow{color:#65686d;padding:0 5px}
.tc-note{margin-top:5px;color:#65686d;font-style:italic;font-size:12.5px;white-space:pre-wrap}
.tc-actions{display:flex;gap:7px;margin-top:8px}
.tc-empty{padding:14px 12px;color:#65686d}
.tc-preview{border-top:1px solid #e5e5e2;padding:12px}
.tc-preview-label{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#65686d;margin-bottom:7px}
.tc-preview-text{font:15px/1.65 Georgia,"Times New Roman",serif;white-space:pre-wrap;word-break:break-word}
@media (prefers-color-scheme:dark){
.tc-bar{background:#1c1d1f;color:#ececec;border-color:#333}
.tc-head{background:#232426;border-color:#333}
.tc-title,.tc-author,.tc-switch{color:#ececec}
.tc-select,.tc-btn{background:#2a2b2d;color:#ececec;border-color:#444}
.tc-btn:hover:not(:disabled){background:#333}
.tc-item{border-color:#2c2d2f}
.tc-item-clickable:hover{background:#232426}
.tc-meta,.tc-note,.tc-empty,.tc-preview-label,.tc-arrow{color:#a3a6ab}
.tc-badge{background:#232426;border-color:#3a3b3d;color:#a3a6ab}
.tc-preview{border-color:#333}
.tc-count{background:#243447;color:#b9d2ee}
}
`;

function formatTs(ts: string | undefined): string | null {
  if (!ts) return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const KIND_LABEL: Record<Revision['kind'], string> = {
  insert: 'Inserted',
  delete: 'Deleted',
  replace: 'Replaced',
};

/**
 * Render marked text the way Word does: deletions struck through,
 * insertions underlined, each in its author's colour. In 'final' mode
 * deletions vanish and insertions read as plain text; in 'original'
 * mode the reverse.
 */
export function TrackedText({
  text,
  mode = 'markup',
  className,
}: {
  text: string;
  mode?: RevisionDisplayMode;
  className?: string;
}) {
  const segments = useMemo(() => parseSegments(text), [text]);
  return (
    <span className={className ?? 'tc-preview-text'}>
      {segments.map((seg, i) => {
        if (seg.type === 'plain') return <span key={i}>{seg.text}</span>;
        const color = colorForAuthor(seg.author);
        const style = { color: color.fg, background: color.bg };
        const label = `${seg.type === 'del' ? 'Deleted' : 'Inserted'}${seg.author ? ` by ${authorLabel(seg.author)}` : ''}`;
        if (seg.type === 'del') {
          if (mode === 'final') return null;
          if (mode === 'original') return <span key={i}>{seg.text}</span>;
          return (
            <del key={i} className="tc-del" style={style} title={label} aria-label={label}>
              {seg.text}
            </del>
          );
        }
        if (mode === 'original') return null;
        if (mode === 'final') return <span key={i}>{seg.text}</span>;
        return (
          <ins key={i} className="tc-ins" style={style} title={label} aria-label={label}>
            {seg.text}
          </ins>
        );
      })}
    </span>
  );
}

export function RevisionBar({
  text,
  disabled = false,
  onChange,
  onRevisionEvent,
  tracking,
  onTrackingChange,
  displayMode,
  onDisplayModeChange,
  onSelectRevision,
  showPreview = true,
  title = 'Revisions',
}: RevisionBarProps) {
  const [innerTracking, setInnerTracking] = useState(true);
  const [innerMode, setInnerMode] = useState<RevisionDisplayMode>('markup');
  const trackingOn = tracking ?? innerTracking;
  const mode = displayMode ?? innerMode;
  const revisions = useMemo(() => parseRevisions(text), [text]);

  const emit = (nextText: string, event: RevisionEvent | null) => {
    if (!event || disabled) return;
    onChange(nextText, event);
    onRevisionEvent?.(event);
  };

  const toggleTracking = () => {
    if (disabled) return;
    const next = !trackingOn;
    if (tracking === undefined) setInnerTracking(next);
    onTrackingChange?.(next);
    onRevisionEvent?.({
      kind: next ? 'revision.tracking-on' : 'revision.tracking-off',
      actor: 'user',
      summary: next
        ? 'Track changes turned on'
        : 'Track changes turned OFF — subsequent edits will not be shown as revisions',
      revisionIds: [],
      ts: new Date().toISOString(),
    });
  };

  const changeMode = (next: RevisionDisplayMode) => {
    if (displayMode === undefined) setInnerMode(next);
    onDisplayModeChange?.(next);
  };

  return (
    <section className="tc-bar" aria-label={title}>
      <style>{TC_CSS}</style>
      <div className="tc-head">
        <span className="tc-title">{title}</span>
        <span className="tc-count" aria-label={`${revisions.length} pending`}>
          {revisions.length}
        </span>
        <span className="tc-spacer" />
        <button
          type="button"
          className="tc-switch"
          role="switch"
          aria-checked={trackingOn}
          aria-label="Track changes"
          disabled={disabled}
          onClick={toggleTracking}
        >
          <span className="tc-track" aria-hidden />
          Track changes
        </button>
        <select
          className="tc-select"
          aria-label="Display for review"
          value={mode}
          onChange={(e) => changeMode(e.target.value as RevisionDisplayMode)}
        >
          <option value="markup">All Markup</option>
          <option value="final">No Markup</option>
          <option value="original">Original</option>
        </select>
        <button
          type="button"
          className="tc-btn tc-btn-accept"
          disabled={disabled || revisions.length === 0}
          onClick={() => {
            const r = acceptAllRevisions(text);
            emit(r.text, r.event);
          }}
        >
          Accept all
        </button>
        <button
          type="button"
          className="tc-btn tc-btn-reject"
          disabled={disabled || revisions.length === 0}
          onClick={() => {
            const r = rejectAllRevisions(text);
            emit(r.text, r.event);
          }}
        >
          Reject all
        </button>
      </div>

      {revisions.length === 0 ? (
        <p className="tc-empty">
          No pending revisions.
          {!trackingOn && ' Track changes is off — new edits land directly, without markup.'}
        </p>
      ) : (
        <ul className="tc-list">
          {revisions.map((rev) => {
            const color = colorForAuthor(rev.author);
            const when = formatTs(rev.ts);
            return (
              <li
                key={rev.id}
                className={`tc-item${onSelectRevision ? ' tc-item-clickable' : ''}`}
                onClick={onSelectRevision ? () => onSelectRevision(rev) : undefined}
              >
                <div className="tc-meta">
                  <span className="tc-dot" style={{ background: color.fg }} aria-hidden />
                  <span className="tc-author">{authorLabel(rev.author)}</span>
                  {rev.source === 'ai' && <span className="tc-badge">AI suggestion (unverified)</span>}
                  <span>{KIND_LABEL[rev.kind]}</span>
                  {when && <span>· {when}</span>}
                </div>
                <div className="tc-body">
                  {rev.deleted !== undefined && (
                    <del className="tc-del" style={{ color: color.fg, background: color.bg }}>
                      {rev.deleted}
                    </del>
                  )}
                  {rev.kind === 'replace' && (
                    <span className="tc-arrow" aria-hidden>
                      →
                    </span>
                  )}
                  {rev.inserted !== undefined && (
                    <ins className="tc-ins" style={{ color: color.fg, background: color.bg }}>
                      {rev.inserted}
                    </ins>
                  )}
                </div>
                {rev.note && <p className="tc-note">{rev.note}</p>}
                <div className="tc-actions">
                  <button
                    type="button"
                    className="tc-btn tc-btn-accept"
                    disabled={disabled}
                    aria-label={`Accept revision by ${authorLabel(rev.author)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = acceptRevision(text, rev.id);
                      emit(r.text, r.event);
                    }}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className="tc-btn tc-btn-reject"
                    disabled={disabled}
                    aria-label={`Reject revision by ${authorLabel(rev.author)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = rejectRevision(text, rev.id);
                      emit(r.text, r.event);
                    }}
                  >
                    Reject
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {showPreview && (
        <div className="tc-preview">
          <div className="tc-preview-label">Document preview</div>
          <TrackedText text={text} mode={mode} />
        </div>
      )}
    </section>
  );
}
