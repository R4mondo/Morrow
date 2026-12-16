import { canvasFromDoc } from '../core/canvas';
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';

export type Screen = 'insight' | 'chronology' | 'canvas' | 'timetable' | 'disclosure' | 'doc' | 'settings';
export const SCREENS: { id: Screen; label: string }[] = [
  { id: 'insight', label: 'AI Insight' },
  { id: 'chronology', label: 'Chronology' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'timetable', label: 'Timetable' },
  { id: 'disclosure', label: 'Disclosure' },
];

export const livePages = (s: WorkspaceState): PageMeta[] =>
  Object.values(s.pages).filter((p) => p.trashedAt === null && p.archivedAt === null);

export const pageByTitle = (s: WorkspaceState, title: string): PageMeta | undefined =>
  livePages(s).find((p) => displayTitle(p).toLowerCase() === title.toLowerCase());

export const rowsOfTitle = (s: WorkspaceState, title: string): PageMeta[] => {
  const parent = pageByTitle(s, title);
  if (!parent) return [];
  return livePages(s)
    .filter((p) => p.parentId === parent.id)
    .sort((a, b) => String(a.properties.date ?? a.properties.due ?? '').localeCompare(String(b.properties.date ?? b.properties.due ?? '')) || a.order - b.order);
};

/** select property value -> option display name */
export function propLabel(page: PageMeta, parent: PageMeta | undefined, key: string): string {
  const v = page.properties[key];
  if (v === null || v === undefined || v === '') return '';
  const def = parent?.database?.properties.find((d) => d.id === key);
  const one = (x: string) => def?.options.find((o) => o.id === x)?.name ?? x;
  return Array.isArray(v) ? v.map(one).join(', ') : one(String(v));
}

export function docText(node: DocNode | undefined): string {
  if (!node) return '';
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    if (n.text) parts.push(n.text);
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') parts.push('\n');
    n.content?.forEach(walk);
  };
  walk(node);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

export function canvasCards(s: WorkspaceState): { title: string; cards: string[] }[] {
  return livePages(s)
    .filter((p) => p.kind === 'canvas')
    .map((p) => {
      const canvas = canvasFromDoc(s.docs[p.id]);
      const cards = canvas.nodes.map((n) =>
        n.type === 'text' ? n.text : n.type === 'page' ? displayTitle(s.pages[n.pageId]) : n.type,
      );
      return { title: displayTitle(p), cards };
    });
}

export function daysUntil(dateStr: string, today = new Date()): number {
  const d = new Date(`${dateStr}T00:00:00`);
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((d.getTime() - t.getTime()) / 86_400_000);
}

/** select options defined on the parent database, for edit controls */
export function optionsOf(parent: PageMeta | undefined, key: string): { id: string; name: string }[] {
  return parent?.database?.properties.find((d) => d.id === key)?.options ?? [];
}

/** [[wikilink]] titles inside a text property, e.g. a chronology source */
export function sourceLinks(page: PageMeta, key = 'source'): string[] {
  const v = page.properties[key];
  if (typeof v !== 'string') return [];
  return [...v.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]!.trim());
}

const isDone = (r: PageMeta) => r.properties.status === 'done';

/** next open milestone (milestone flag set, not done, due today or later) */
export function nextMilestone(rows: PageMeta[], today = new Date()): PageMeta | undefined {
  return rows.find(
    (r) => r.properties.milestone === true && !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) >= 0,
  );
}

export function dueToday(rows: PageMeta[], today = new Date()): PageMeta[] {
  return rows.filter((r) => !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) === 0);
}

export function overdue(rows: PageMeta[], today = new Date()): PageMeta[] {
  return rows.filter((r) => !isDone(r) && daysUntil(String(r.properties.due ?? ''), today) < 0);
}
