import type { PageId } from '../core/model';

// where each page was left, how far down it was scrolled and where the cursor was, so reopening a page or
// morrow itself carries on from there
export interface ReadingPlace {
  scroll: number;
  from: number;
  to: number;
}

const KEY = 'morrow.readingPlaces';
const MAX_PAGES = 300;
let places: Map<PageId, ReadingPlace> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

// one field of a place, or null when it cannot be used: scroll may be
// fractional, cursor positions are whole
function field(value: unknown, whole: boolean): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return whole ? Math.floor(value) : value;
}

function load(): Map<PageId, ReadingPlace> {
  if (places) return places;
  places = new Map();
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [id, place] of Object.entries(raw)) {
        if (!place || typeof place !== 'object') continue;
        const { scroll, from, to } = place as Partial<ReadingPlace>;
        const clean = { scroll: field(scroll, false), from: field(from, true), to: field(to, true) };
        if (clean.scroll !== null && clean.from !== null && clean.to !== null)
          places.set(id, { scroll: clean.scroll, from: clean.from, to: clean.to });
      }
      while (places.size > MAX_PAGES) places.delete(places.keys().next().value!);
    }
  } catch {
    // a broken entry only means pages open at the top
  }
  return places;
}

function save(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(load())));
  } catch {
    // storage can be unavailable, places are kept for this session
  }
}

export function readingPlace(id: PageId): ReadingPlace | null {
  return load().get(id) ?? null;
}

export function rememberPlace(id: PageId, change: Partial<ReadingPlace>): void {
  const all = load();
  // only usable fields land, the rest keep what was there; a change with no
  // usable field is no visit at all and forgets nobody
  const clean: Partial<ReadingPlace> = {};
  const scroll = field(change.scroll, false);
  const from = field(change.from, true);
  const to = field(change.to, true);
  if (scroll !== null) clean.scroll = scroll;
  if (from !== null) clean.from = from;
  if (to !== null) clean.to = to;
  if (!Object.keys(clean).length) return;
  const next = { scroll: 0, from: 0, to: 0, ...all.get(id), ...clean };
  // the most recent page goes last, the oldest are forgotten first
  all.delete(id);
  all.set(id, next);
  while (all.size > MAX_PAGES) all.delete(all.keys().next().value!);
  timer ??= setTimeout(save, 400);
}

// writes what is still waiting, morrow calls this as it closes
export function flushPlaces(): void {
  if (timer) save();
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushPlaces);
