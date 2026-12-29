// Patrol 1352 P1/P2 residuals (kimi26): pruneReviewLog deleted
// progress for cards on long-locked pages (collectCards cannot see
// encrypted/unreadable pages, so their cards read as dead);
// setFavorite/markOpened rewrote a locked page's registry metadata
// while rename/move/archive already refuse; web openExternal called
// window.open after the async disclosure record, outside the click
// gesture, so popup blockers ate the tab.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pruneReviewLog } from '../core/flashcards';
import type { ReviewLog } from '../core/flashcards';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta } from '../core/model';
import { ok } from '../core/result';
import type { WorkspaceRepository, WriteBatch } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function sessionWith(pages: PageMeta[], unreadable: PageId[]) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((p) => [p.id, doc(p.title)])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: (_batch: WriteBatch) => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
  } as unknown as WorkspaceRepository;
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

describe('1352r prune keeps cards it cannot prove dead', () => {
  const entry = (due: string) => ({ due, interval: 30, ease: 2.5, reps: 5, lapses: 0 });
  const log: ReviewLog = {
    live: entry('2026-01-01'),
    lockedCard: entry('2025-01-01'),
  };
  const today = new Date(2026, 11, 21);

  it('a concealed page in the vault keeps long-due non-live entries', () => {
    const pruned = pruneReviewLog(log, new Set(['live']), today, true);
    expect(Object.keys(pruned).sort()).toEqual(['live', 'lockedCard']);
  });

  it('control: nothing concealed, the long-dead entry still prunes', () => {
    const pruned = pruneReviewLog(log, new Set(['live']), today, false);
    expect(Object.keys(pruned)).toEqual(['live']);
    expect(Object.keys(pruneReviewLog(log, new Set(['live']), today))).toEqual(['live']);
  });

  it('grading passes the concealed signal from encrypted/unreadable pages', () => {
    const review = read('../app/review.ts');
    expect(review).toMatch(/encrypted/);
    expect(review).toMatch(/unreadable/);
    expect(review).toMatch(/pruneReviewLog\([\s\S]*?concealed/);
  });
});

describe('1352r locked page metadata stays sealed', () => {
  it('setFavorite refuses unreadable; markOpened is a silent no-op', async () => {
    const locked = newPageMeta({ id: 'locked', parentId: null, title: 'Locked', encrypted: true });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const session = await sessionWith([locked, open], ['locked']);
    expect(session.execute({ type: 'page.setFavorite', id: 'locked', favorite: true }).ok).toBe(
      false,
    );
    expect(session.getState().pages.locked!.favorite).toBe(false);
    const before = session.getState().pages.locked!.lastOpenedAt;
    expect(session.execute({ type: 'page.markOpened', id: 'locked', now: 999 }).ok).toBe(true);
    expect(session.getState().pages.locked!.lastOpenedAt).toBe(before);
    expect(
      session.executeAll([{ type: 'page.markOpened', id: 'locked', now: 1000 }]).ok,
    ).toBe(true);
    expect(session.getState().pages.locked!.lastOpenedAt).toBe(before);
    // controls: the open page still favourites and stamps opened
    expect(session.execute({ type: 'page.setFavorite', id: 'open', favorite: true }).ok).toBe(true);
    expect(session.execute({ type: 'page.markOpened', id: 'open', now: 999 }).ok).toBe(true);
    expect(session.getState().pages.open!.lastOpenedAt).toBe(999);
  });
});

describe('1352r native pasted/clipboard reads are bounded', () => {
  it('both commands read through a capped reader, not metadata-then-unbounded-read', () => {
    const lib = read('../../src-tauri/src/lib.rs');
    expect(lib).toMatch(/fn read_capped\(/);
    expect(lib).toMatch(/\.take\(cap as u64 \+ 1\)/);
    expect(lib).toMatch(/read_capped\(&path, MAX_PASTED_IMAGE_BYTES\)/);
    expect(lib).toMatch(/read_capped\(\s*Path::new\(&path\),\s*100 \* 1024 \* 1024/);
    // the old TOCTOU shape is gone from both commands
    const pasted = lib.slice(lib.indexOf('fn read_pasted_file'), lib.indexOf('fn show_data_folder'));
    expect(pasted).not.toMatch(/std::fs::read/);
    const clipboard = lib.slice(
      lib.indexOf('fn read_clipboard_file'),
      lib.indexOf('fn read_pasted_picture'),
    );
    expect(clipboard).not.toMatch(/std::fs::read/);
  });
});

describe('1352r web external open survives popup blockers', () => {
  it('claims a blank tab inside the gesture, navigates after the record, closes on refusal', () => {
    const desktop = read('../app/platform/desktop.ts');
    const body = desktop.slice(desktop.indexOf('export function openExternal'));
    // blank tab claimed synchronously, before the async record
    expect(body).toMatch(/window\.open\('', '_blank'\)/);
    expect(body.indexOf("window.open('', '_blank')")).toBeLessThan(body.indexOf('recordedEgress'));
    expect(body.indexOf('window.confirm')).toBeLessThan(body.indexOf("window.open('', '_blank')"));
    // navigation happens inside the recorded egress, opener severed
    expect(body).toMatch(/tab\.opener = null/);
    expect(body).toMatch(/tab\.location\.href = url/);
    // a refused record closes the claimed tab instead of stranding it
    expect(body).toMatch(/tab\?\.close\(\)/);
  });
});
