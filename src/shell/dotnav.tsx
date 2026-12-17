/**
 * DotNav — the dotted guide rail between the sidebar and the page
 * (ChatGPT / Antigravity style). One dot per part of the case; hovering
 * or focusing a dot grows it and shows a tooltip summarising that part
 * with live counts, clicking switches to it. The current part is an
 * elongated pill. Self-contained dn- styles, like canvasTabs.
 */
const DN_CSS = `
/* z-index above the sidebar resize handle (z 6, overlaps this gutter by
   ~4px) so every dot — Files included — actually receives its click */
.dn-rail{position:relative;z-index:7;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;
  min-height:0;padding:12px 0;background:var(--w-dot,#f0f0ee)}
.dn-dot{position:relative;display:flex;align-items:center;justify-content:center;width:24px;height:28px;
  border:0;background:none;padding:0;cursor:pointer;border-radius:999px}
.dn-dot i{display:block;width:6px;height:6px;border-radius:999px;background:var(--w-faint,#707780);opacity:.55;
  transition:width .15s ease,height .15s ease,background .15s ease}
.dn-dot:hover i,.dn-dot:focus-visible i{width:11px;height:11px;background:var(--w-accent,#25466a);opacity:1}
.dn-dot.dn-on i{width:6px;height:18px;background:var(--w-accent,#25466a);opacity:1}
.dn-dot.dn-on:hover i,.dn-dot.dn-on:focus-visible i{width:9px;height:20px}
.dn-dot:focus-visible{outline:2px solid var(--w-accent,#25466a);outline-offset:1px}
.dn-tip{position:absolute;left:calc(100% + 8px);top:50%;transform:translateY(-50%) translateX(-3px);
  width:max-content;max-width:260px;text-align:left;background:var(--w-surface,#fff);border:1px solid var(--w-line,#dededb);
  border-radius:10px;box-shadow:0 8px 24px rgba(28,28,30,.13),0 2px 6px rgba(28,28,30,.07);
  padding:8px 11px;opacity:0;pointer-events:none;transition:opacity .13s ease,transform .13s ease;z-index:60}
.dn-dot:hover .dn-tip,.dn-dot:focus-visible .dn-tip{opacity:1;transform:translateY(-50%) translateX(0)}
.dn-tip b{display:block;font-size:13px;font-weight:650;color:var(--w-ink,#202124);line-height:1.3}
.dn-tip span{display:block;font-size:12px;color:var(--w-muted,#54585f);line-height:1.45;margin-top:1px}
/* Files dot feedback: the sidebar tree pulses once so the click is
   visibly answered even when Files was already open (brief 72 §14) */
@keyframes dn-flash{0%{box-shadow:inset 0 0 0 2px var(--w-accent,#25466a)}100%{box-shadow:inset 0 0 0 2px transparent}}
.whoop-files.dn-flash{animation:dn-flash 1.1s ease-out}
@media (prefers-reduced-motion:reduce){.dn-dot i,.dn-tip{transition:none}.whoop-files.dn-flash{animation:none}}
`;

export interface DotItem {
  id: string;
  label: string;
  /** one-line live summary shown in the tooltip, e.g. "19 events · 1 disputed" */
  summary: string;
  active: boolean;
  onSelect: () => void;
}

export function DotNav({ items }: { items: DotItem[] }) {
  return (
    <nav className="dn-rail" aria-label="Case sections">
      <style>{DN_CSS}</style>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`dn-dot${item.active ? ' dn-on' : ''}`}
          aria-label={`${item.label}: ${item.summary}`}
          aria-current={item.active ? 'page' : undefined}
          onClick={item.onSelect}
          onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.blur(); }}
        >
          <i aria-hidden />
          <span className="dn-tip" aria-hidden>
            <b>{item.label}</b>
            <span>{item.summary}</span>
          </span>
        </button>
      ))}
    </nav>
  );
}

/* ------------------------------------------------------- summary wording */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function chronologySummary(total: number, disputed: number, toCheck: number): string {
  const parts = [plural(total, 'event')];
  if (disputed) parts.push(`${disputed} disputed`);
  if (toCheck) parts.push(`${toCheck} to check`);
  return parts.join(' · ');
}

export function canvasSummary(boards: number, cards: number): string {
  if (!boards) return 'No canvas yet — create one';
  return `${plural(boards, 'canvas', 'canvases')} · ${plural(cards, 'card')}`;
}

export function timetableSummary(nextLabel: string | null, days: number | null, overdueCount: number): string {
  const parts: string[] = [];
  if (nextLabel && days !== null)
    parts.push(days === 0 ? `Next: ${nextLabel} today` : `Next: ${nextLabel} in ${plural(days, 'day')}`);
  else parts.push('No upcoming milestone');
  if (overdueCount) parts.push(`${overdueCount} overdue`);
  return parts.join(' · ');
}

export function disclosureSummary(entries: number, chainOk: boolean | null): string {
  const chain = chainOk === null ? 'hash chain checking…' : chainOk ? 'hash chain verified' : 'hash chain BROKEN';
  return `${plural(entries, 'entry', 'entries')} · ${chain}`;
}

export function filesSummary(files: number, folders: number): string {
  return folders ? `${plural(files, 'file')} in ${plural(folders, 'folder')}` : plural(files, 'file');
}
