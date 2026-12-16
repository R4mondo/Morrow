/**
 * CanvasTabs — multi-canvas tab bar + one-click-to-card pure logic (M1 ⑥).
 *
 * Self-contained: scoped `cv-` styles are injected by the component, no
 * shell.css changes needed. The engine CanvasView is untouched — its drag /
 * debounced page.setDoc save keeps working exactly as before.
 *
 * Integration (Shell.tsx CanvasScreen, replacing the render-all-boards loop):
 *
 *   const boards = canvasPages(state);
 *   const [activeId, setActiveId] = useState<string | null>(null);
 *   const active = boards.find((b) => b.id === activeId) ?? boards[0];
 *   const cardCount = (id: string) => canvasFromDoc(state.docs[id]).nodes.length;
 *
 *   <CanvasTabs
 *     canvases={boards.map((b) => ({ id: b.id, title: displayTitle(b), cardCount: cardCount(b.id) }))}
 *     activeId={active?.id ?? null}
 *     onSelect={setActiveId}
 *     onCreate={(title) => {
 *       const id = newId();
 *       const name = nextCanvasTitle(boards.map((b) => displayTitle(b)), title);
 *       const r = run({ type: 'page.create', id, parentId: null, now: Date.now(),
 *                       title: name, kind: 'canvas', doc: emptyCanvasDoc() });
 *       if (r.ok) setActiveId(id);
 *     }}
 *     onRename={(id, title) => run({ type: 'page.rename', id, title, now: Date.now() })}
 *   />
 *   {active && (
 *     // render ONLY the active board, keyed by id: switching unmounts the old
 *     // CanvasView, whose unmount save flushes any pending drag layout.
 *     <div className="whoop-canvas-frame" key={active.id} style={{ position: 'relative' }}>
 *       <CanvasView pageId={active.id} doc={state.docs[active.id]} editable ... />
 *       {cardCount(active.id) === 0 && <CanvasEmptyGuide overlay onAddNote={...} />}
 *     </div>
 *   )}
 *
 * One-click card from anywhere (selection toolbar, chronology row, AI card):
 *
 *   run({ type: 'page.setDoc', id: target.id, now: Date.now(),
 *         doc: addCardToCanvas(state.docs[target.id],
 *           { kind: 'text', text: selection, sourceLabel: 'C-07 · Email ¶3' }) });
 *   // or { kind: 'page', pageId } / { kind: 'link', url }
 *   // then navigate to the canvas screen, setActiveId(target.id), toast "Added".
 *
 * Caveat: do this while the target CanvasView is unmounted (the usual case —
 * the user is reading a document) or after a tab switch. CanvasView ignores
 * external doc changes while a drag save is pending (400 ms debounce) and the
 * pending save would overwrite the new card.
 */
import { FileText, LayoutDashboard, Pencil, Plus, Sparkles, StickyNote } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { canvasDoc, canvasFromDoc, emptyCanvas, writeCanvas } from '../core/canvas';
import type { CanvasData, CanvasNode } from '../core/canvas';
import type { DocNode } from '../core/model';

/* ------------------------------------------------------------------ titles */

export const DEFAULT_CANVAS_TITLE = 'Untitled canvas';
const MAX_CANVAS_TITLE = 120;

/** trim, collapse whitespace/newlines, cap length — what a tab can show */
export function normalizeCanvasTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_CANVAS_TITLE).trim();
}

/**
 * First free title for a new canvas: the base itself, else "base 2",
 * "base 3", … (smallest free suffix, case-insensitive). Pass the display
 * titles of the existing canvases; pass `base` for a named canvas
 * ("Payment diversion") and it is de-duplicated the same way.
 */
export function nextCanvasTitle(existing: Iterable<string>, base?: string): string {
  const wanted = normalizeCanvasTitle(base ?? '') || DEFAULT_CANVAS_TITLE;
  const taken = new Set([...existing].map((t) => normalizeCanvasTitle(t).toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  for (let n = 2; ; n++) {
    const candidate = `${wanted} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export interface CanvasTabInfo {
  id: string;
  title: string;
  /** shown as a quiet count on the tab when provided */
  cardCount?: number;
}

/**
 * What a rename should commit, or null to cancel: empty / unchanged cancels,
 * a name another canvas already uses gets the next free suffix instead of
 * silently colliding in the vault.
 */
export function resolveCanvasRename(
  canvases: readonly CanvasTabInfo[],
  id: string,
  raw: string,
): string | null {
  const wanted = normalizeCanvasTitle(raw);
  if (!wanted) return null;
  const current = canvases.find((c) => c.id === id);
  if (current && wanted === current.title) return null;
  return nextCanvasTitle(
    canvases.filter((c) => c.id !== id).map((c) => c.title),
    wanted,
  );
}

/* ------------------------------------------------------- empty canvas docs */

/** empty JSON Canvas data ({ nodes: [], edges: [] }) */
export function emptyCanvasData(): CanvasData {
  return emptyCanvas();
}

/** empty canvas as a page doc — the `doc` field of page.create kind:'canvas' */
export function emptyCanvasDoc(): DocNode {
  return canvasDoc(emptyCanvas());
}

/** empty canvas as .canvas file text (JSON Canvas, tab-indented like writeCanvas) */
export function emptyCanvasJson(): string {
  return writeCanvas(emptyCanvas(), () => null);
}

/* ------------------------------------------------------------ adding cards */

export type CanvasCardInput =
  | { kind: 'text'; text: string; sourceLabel?: string }
  | { kind: 'page'; pageId: string; subpath?: string }
  | { kind: 'file'; file: string; subpath?: string }
  | { kind: 'link'; url: string };

export interface AddCardOptions {
  /** explicit node id (tests / callers that need to reference the card) */
  id?: string;
  width?: number;
  height?: number;
  /** JSON Canvas preset colour '1'–'6' or hex */
  color?: string;
}

/** card sizes match CanvasView's own defaults (text 250×60, page 400×240) */
const CARD_SIZE: Record<CanvasCardInput['kind'], { width: number; height: number }> = {
  text: { width: 250, height: 60 },
  page: { width: 400, height: 240 },
  file: { width: 400, height: 240 },
  link: { width: 320, height: 120 },
};

function cardText(input: Extract<CanvasCardInput, { kind: 'text' }>): string {
  const text = input.text.trim();
  const source = input.sourceLabel?.trim();
  return source ? `${text}\n\n— ${source}` : text;
}

/** height a text card needs so the excerpt is not clipped before CanvasView grows it */
export function textCardHeight(text: string, width = CARD_SIZE.text.width): number {
  const charsPerLine = Math.max(10, Math.floor((width - 24) / 7));
  const lines = text
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  return Math.min(360, Math.max(CARD_SIZE.text.height, 24 + lines * 18));
}

function overlapsAny(data: CanvasData, x: number, y: number, width: number, height: number): boolean {
  return data.nodes.some(
    (node) =>
      node.type !== 'group' &&
      x < node.x + node.width &&
      x + width > node.x &&
      y < node.y + node.height &&
      y + height > node.y,
  );
}

/**
 * Where an auto-placed card lands: origin, stepped down-right off any card
 * already there (same rule as CanvasView's freeSpot, without the viewport).
 */
export function nextCardSpot(
  data: CanvasData,
  width = CARD_SIZE.text.width,
  height = CARD_SIZE.text.height,
): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (let step = 0; step < 500 && overlapsAny(data, x, y, width, height); step++) {
    x += 32;
    y += 32;
  }
  return { x, y };
}

let idCounter = 0;
function freshNodeId(data: CanvasData, wanted?: string): string {
  const taken = new Set(data.nodes.map((n) => n.id));
  if (wanted && !taken.has(wanted)) return wanted;
  for (;;) {
    idCounter += 1;
    const base =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : `card${Date.now().toString(36)}${idCounter.toString(36)}`;
    const id = wanted ? `${wanted}-${idCounter}` : base;
    if (!taken.has(id)) return id;
  }
}

function buildNode(
  data: CanvasData,
  input: CanvasCardInput,
  at: { x: number; y: number } | undefined,
  options: AddCardOptions,
): CanvasNode | null {
  const size = CARD_SIZE[input.kind];
  const width = Math.max(20, Math.round(options.width ?? size.width));
  // text height first: auto-placement must clear cards with the real height
  const height = Math.max(
    20,
    Math.round(
      options.height ??
        (input.kind === 'text' ? textCardHeight(cardText(input), width) : size.height),
    ),
  );
  const spot = at ?? nextCardSpot(data, width, height);
  const base = {
    id: freshNodeId(data, options.id),
    x: Math.round(spot.x),
    y: Math.round(spot.y),
    width,
    ...(options.color ? { color: options.color } : {}),
  };
  switch (input.kind) {
    case 'text': {
      const text = cardText(input);
      if (!input.text.trim()) return null;
      return { ...base, height, type: 'text', text };
    }
    case 'page':
      if (!input.pageId) return null;
      return { ...base, height, type: 'page', pageId: input.pageId, ...(input.subpath ? { subpath: input.subpath } : {}) };
    case 'file':
      if (!input.file) return null;
      return { ...base, height, type: 'file', file: input.file, ...(input.subpath ? { subpath: input.subpath } : {}) };
    case 'link':
      if (!/^https?:\/\//i.test(input.url.trim())) return null;
      return { ...base, height, type: 'link', url: input.url.trim() };
  }
}

/**
 * Append any card to canvas data, immutably. Omit `at` to auto-place clear of
 * existing cards. Empty/invalid input is a no-op returning `data` itself, so
 * callers can skip the save when nothing changed.
 */
export function addCardToCanvasData(
  data: CanvasData,
  input: CanvasCardInput,
  at?: { x: number; y: number },
  options: AddCardOptions = {},
): CanvasData {
  const node = buildNode(data, input, at, options);
  if (!node) return data;
  return { nodes: [...data.nodes, node], edges: [...data.edges] };
}

/**
 * One-click-to-card at the page-doc level: doc in, doc out, ready for
 * run({ type: 'page.setDoc', id, doc, now }). Undefined doc = empty canvas.
 */
export function addCardToCanvas(
  doc: DocNode | undefined,
  input: CanvasCardInput,
  at?: { x: number; y: number },
  options: AddCardOptions = {},
): DocNode {
  const data = canvasFromDoc(doc);
  const next = addCardToCanvasData(data, input, at, options);
  return next === data && doc ? doc : canvasDoc(next);
}

/**
 * addTextCard(canvasJson, text, x, y) — a text/excerpt card at an exact spot
 * (omit x/y to auto-place). Accepts CanvasData and returns CanvasData, or
 * .canvas file text and returns file text, preserving every existing
 * node/edge/field verbatim. Invalid JSON text throws rather than risk
 * silently replacing a board; empty text is a no-op.
 */
export function addTextCard(
  canvasJson: CanvasData,
  text: string,
  x?: number,
  y?: number,
  options?: AddCardOptions & { sourceLabel?: string },
): CanvasData;
export function addTextCard(
  canvasJson: string,
  text: string,
  x?: number,
  y?: number,
  options?: AddCardOptions & { sourceLabel?: string },
): string;
export function addTextCard(
  canvasJson: CanvasData | string,
  text: string,
  x?: number,
  y?: number,
  options: AddCardOptions & { sourceLabel?: string } = {},
): CanvasData | string {
  const at = x === undefined && y === undefined ? undefined : { x: x ?? 0, y: y ?? 0 };
  const input: CanvasCardInput = { kind: 'text', text, sourceLabel: options.sourceLabel };
  if (typeof canvasJson !== 'string') return addCardToCanvasData(canvasJson, input, at, options);
  if (!text.trim()) return canvasJson;
  let raw: unknown;
  try {
    raw = JSON.parse(canvasJson);
  } catch {
    throw new Error('addTextCard: canvasJson is not valid JSON Canvas');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('addTextCard: canvasJson is not valid JSON Canvas');
  }
  const record = raw as Record<string, unknown>;
  const nodes = Array.isArray(record.nodes) ? record.nodes : [];
  const edges = Array.isArray(record.edges) ? record.edges : [];
  // placement / id uniqueness only need the existing geometry, not a re-read
  // that would drop node types this build does not know
  const geometry: CanvasData = {
    nodes: nodes.flatMap((n): CanvasNode[] => {
      if (!n || typeof n !== 'object') return [];
      const r = n as Record<string, unknown>;
      const num = (v: unknown, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      return [
        {
          id: typeof r.id === 'string' ? r.id : '',
          type: 'text',
          text: '',
          x: num(r.x, 0),
          y: num(r.y, 0),
          width: num(r.width, CARD_SIZE.text.width),
          height: num(r.height, CARD_SIZE.text.height),
        },
      ];
    }),
    edges: [],
  };
  const node = buildNode(geometry, input, at, options);
  if (!node) return canvasJson;
  return `${JSON.stringify({ ...record, nodes: [...nodes, node], edges }, null, '\t')}\n`;
}

/* ------------------------------------------------------------------- styles */

const CV_CSS = `
.cv-tabs{display:flex;align-items:center;gap:4px;min-width:0;font:inherit}
.cv-scroll{display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:none;min-width:0;padding:2px}
.cv-scroll::-webkit-scrollbar{display:none}
.cv-tab{display:flex;align-items:center;gap:2px;flex:none;max-width:240px;border:1px solid transparent;
  color:#65686d;font-size:13px;padding:2px 4px 2px 2px;border-radius:8px;white-space:nowrap}
.cv-tab-main{display:flex;align-items:center;gap:6px;min-width:0;border:0;background:none;color:inherit;
  font:inherit;padding:4px 6px;border-radius:6px;cursor:pointer}
.cv-tab:hover{background:#f0efe9;color:#202124}
.cv-tab.cv-on{background:#eaf0f6;color:#25466a;font-weight:600;border-color:#d7e2ee}
.cv-tab-main:focus-visible,.cv-new:focus-visible,.cv-rename-btn:focus-visible,.cv-guide button:focus-visible{
  outline:2px solid #25466a;outline-offset:1px}
.cv-tab-title{overflow:hidden;text-overflow:ellipsis}
.cv-count{font-size:11px;color:#9a9a94;font-variant-numeric:tabular-nums}
.cv-tab.cv-on .cv-count{color:#6d87a3}
.cv-rename-btn{display:none;align-items:center;border:0;background:none;color:inherit;cursor:pointer;
  padding:2px;border-radius:5px;opacity:.65}
.cv-tab.cv-on .cv-rename-btn{display:inline-flex}
.cv-rename-btn:hover{opacity:1;background:rgba(37,70,106,.12)}
.cv-rename{font:inherit;font-size:13px;font-weight:600;color:#202124;background:#fff;border:1px solid #25466a;
  border-radius:6px;padding:4px 7px;width:170px;outline:none}
.cv-new{display:inline-flex;align-items:center;gap:5px;flex:none;border:1px dashed #cfcfc8;background:none;
  color:#65686d;font:inherit;font-size:13px;padding:6px 11px;border-radius:8px;cursor:pointer;white-space:nowrap}
.cv-new:hover{border-color:#25466a;color:#25466a;background:#eaf0f6}
.cv-guide{display:grid;place-items:center;padding:36px 20px;text-align:center;color:#65686d}
.cv-guide.cv-overlay{position:absolute;inset:0;pointer-events:none;z-index:2}
.cv-guide-card{max-width:430px;background:rgba(255,255,255,.88);border:1px solid #e5e5e2;border-radius:14px;
  padding:22px 26px;pointer-events:auto}
.cv-guide h2{margin:0 0 6px;font-size:17px;font-weight:650;color:#202124}
.cv-guide p{margin:0 0 14px;font-size:13px;line-height:1.55}
.cv-guide-actions{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
.cv-guide button{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13px;cursor:pointer;
  border:1px solid #d8d8d2;background:#fff;color:#202124;border-radius:999px;padding:7px 14px}
.cv-guide button:hover{border-color:#25466a;color:#25466a}
.cv-guide button.cv-primary{background:#25466a;border-color:#25466a;color:#fff}
.cv-guide button.cv-primary:hover{background:#1d3a58;color:#fff}
.cv-guide-hint{margin:14px 0 0!important;font-size:12px!important;color:#9a9a94}
`;

/* ---------------------------------------------------------------- component */

export interface CanvasTabsProps {
  canvases: readonly CanvasTabInfo[];
  activeId: string | null;
  onSelect: (id: string) => void;
  /** title is set when the user picks a starter name in the empty guide */
  onCreate: (title?: string) => void;
  onRename: (id: string, title: string) => void;
}

const STARTER_CANVASES = ['Payment diversion', 'Witness credibility', 'Questions for hearing'];

export function CanvasTabs({ canvases, activeId, onSelect, onCreate, onRename }: CanvasTabsProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const committed = useRef(false);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (activeId) {
      tabRefs.current.get(activeId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeId, canvases.length]);

  const startRename = (canvas: CanvasTabInfo) => {
    committed.current = false;
    setDraft(canvas.title);
    setRenamingId(canvas.id);
  };

  const commitRename = () => {
    if (!renamingId || committed.current) return;
    committed.current = true;
    const title = resolveCanvasRename(canvases, renamingId, draft);
    setRenamingId(null);
    if (title) onRename(renamingId, title);
  };

  const cancelRename = () => {
    committed.current = true;
    setRenamingId(null);
  };

  const onTabKeyDown = (event: KeyboardEvent, index: number) => {
    const move = (next: number) => {
      const target = canvases[(next + canvases.length) % canvases.length];
      if (!target) return;
      event.preventDefault();
      onSelect(target.id);
      tabRefs.current.get(target.id)?.focus();
    };
    if (event.key === 'ArrowRight') move(index + 1);
    else if (event.key === 'ArrowLeft') move(index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(canvases.length - 1);
    else if (event.key === 'F2') {
      const canvas = canvases[index];
      if (canvas && canvas.id === activeId) {
        event.preventDefault();
        startRename(canvas);
      }
    }
  };

  if (canvases.length === 0) {
    return (
      <div className="cv-tabs">
        <style>{CV_CSS}</style>
        <div className="cv-guide" style={{ flex: 1 }}>
          <div className="cv-guide-card">
            <h2>A blank desk for this case</h2>
            <p>
              Spread the payment path, the witnesses, the questions for the hearing — one canvas
              each, kept apart. Cards drag freely and save themselves.
            </p>
            <div className="cv-guide-actions">
              <button type="button" className="cv-primary" onClick={() => onCreate()}>
                <Plus size={14} aria-hidden /> New canvas
              </button>
              {STARTER_CANVASES.map((title) => (
                <button key={title} type="button" onClick={() => onCreate(title)}>
                  {title}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="cv-tabs">
      <style>{CV_CSS}</style>
      <div className="cv-scroll" role="tablist" aria-label="Canvases">
        {canvases.map((canvas, index) => {
          const active = canvas.id === activeId;
          if (renamingId === canvas.id) {
            return (
              <input
                key={canvas.id}
                className="cv-rename"
                aria-label={`Rename canvas ${canvas.title}`}
                autoFocus
                value={draft}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  else if (e.key === 'Escape') cancelRename();
                  e.stopPropagation();
                }}
              />
            );
          }
          return (
            <div
              key={canvas.id}
              className={`cv-tab${active ? ' cv-on' : ''}`}
              onDoubleClick={() => startRename(canvas)}
            >
              <button
                ref={(el) => {
                  if (el) tabRefs.current.set(canvas.id, el);
                  else tabRefs.current.delete(canvas.id);
                }}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="cv-tab-main"
                title={`${canvas.title} — double-click to rename`}
                onClick={() => onSelect(canvas.id)}
                onKeyDown={(e) => onTabKeyDown(e, index)}
              >
                <LayoutDashboard size={14} aria-hidden />
                <span className="cv-tab-title">{canvas.title}</span>
                {canvas.cardCount !== undefined && <span className="cv-count">{canvas.cardCount}</span>}
              </button>
              {active && (
                <button
                  type="button"
                  className="cv-rename-btn"
                  aria-label={`Rename canvas ${canvas.title}`}
                  title="Rename"
                  onClick={() => startRename(canvas)}
                >
                  <Pencil size={12} aria-hidden />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button type="button" className="cv-new" onClick={() => onCreate()} title="New canvas">
        <Plus size={14} aria-hidden /> New canvas
      </button>
    </div>
  );
}

/**
 * Guidance over an empty active canvas. Only buttons with a handler render,
 * so nothing on screen is a dead switch. `overlay` centres it over the
 * (position:relative) canvas frame without blocking double-click elsewhere.
 */
export function CanvasEmptyGuide({
  overlay = false,
  onAddNote,
  onAddDocuments,
  onAskAi,
}: {
  overlay?: boolean;
  onAddNote?: () => void;
  onAddDocuments?: () => void;
  onAskAi?: () => void;
}) {
  return (
    <div className={`cv-guide${overlay ? ' cv-overlay' : ''}`}>
      <style>{CV_CSS}</style>
      <div className="cv-guide-card">
        <h2>Nothing on this canvas yet</h2>
        <p>
          Put the first card down — an excerpt, a document, a question — then drag, connect and
          rearrange until the case makes sense.
        </p>
        {(onAddNote || onAddDocuments || onAskAi) && (
          <div className="cv-guide-actions">
            {onAddNote && (
              <button type="button" className="cv-primary" onClick={onAddNote}>
                <StickyNote size={14} aria-hidden /> Add a note
              </button>
            )}
            {onAddDocuments && (
              <button type="button" onClick={onAddDocuments}>
                <FileText size={14} aria-hidden /> From documents
              </button>
            )}
            {onAskAi && (
              <button type="button" onClick={onAskAi}>
                <Sparkles size={14} aria-hidden /> Ask AI to organise
              </button>
            )}
          </div>
        )}
        <p className="cv-guide-hint">
          Or double-click the blank canvas to write, and send any excerpt here with “Add to
          canvas”.
        </p>
      </div>
    </div>
  );
}
