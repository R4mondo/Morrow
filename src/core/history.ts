import type { Snapshot } from './model';

export const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * patrol 1412 B1: a snapshot's tags carry the classification stamp
 * the carrier scan judges deleted wording by. Bounding the list by
 * slice(0, 512) cut an l3 stamp sitting past position 512 and the
 * version read back as its (lower) extra classification. Over the
 * bound, keep only the l0-l3 stamps (deduped) — the stamp is the
 * safety signal, the filler tags are not.
 */
export function boundedSnapshotTags(tags: string[]): string[] {
  if (tags.length <= 512) return tags;
  const stamps = tags.filter((tag) => /^#?l[0-3]$/i.test(tag.trim()));
  return [...new Set(stamps)];
}
export const MAX_SNAPSHOTS_PER_PAGE = 50;

// a page gets a new version at most every ten minutes while it is being edited
export function snapshotDue(lastAt: number | undefined, now: number): boolean {
  return lastAt === undefined || now - lastAt >= SNAPSHOT_INTERVAL_MS;
}

// ids of the oldest versions beyond the per page limit
export function snapshotsToPrune(snapshots: Array<Pick<Snapshot, 'id' | 'createdAt' | 'name'>>): string[] {
  return [...snapshots]
    .filter((snapshot) => !snapshot.name)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(MAX_SNAPSHOTS_PER_PAGE)
    .map((snapshot) => snapshot.id);
}
