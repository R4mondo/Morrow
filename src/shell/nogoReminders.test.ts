// S12 reminders / flashcards / FindBar (patrol 0752+0722+0922,
// kimi26): a reminder on an encrypted page notified its title and
// the words before the date to the desktop; review.json accumulated
// card progress forever, including for cards long deleted; FindBar
// replace dispatched transactions into read-only/trashed editors
// (ProseMirror dispatch ignores editable=false).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reminderNotice } from '../app/reminders';
import { pruneReviewLog } from '../core/flashcards';
import type { ReviewLog } from '../core/flashcards';
import { newPageMeta } from '../core/model';
import type { DocNode } from '../core/model';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

const docWithDate: DocNode = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Settlement payment due ' },
        { type: 'dateMention', attrs: { date: '2026-12-22' } },
      ],
    },
  ],
};

describe('S12 reminder on a concealed page says nothing about it', () => {
  it('encrypted or unreadable page: generic notice, no title, no body text', () => {
    const locked = newPageMeta({
      id: 'locked',
      parentId: null,
      title: 'Secret Settlement',
      encrypted: true,
    });
    for (const unreadable of [new Set<string>(), new Set(['locked'])]) {
      const notice = reminderNotice(locked, docWithDate, '2026-12-22', unreadable);
      expect(notice.title).not.toContain('Secret');
      expect(notice.body).not.toContain('Settlement');
      expect(notice.body).not.toContain('payment');
    }
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open Page' });
    const notice = reminderNotice(open, docWithDate, '2026-12-22', new Set());
    expect(notice.title).toBe('Open Page');
    expect(notice.body).toContain('Settlement payment due');
  });
});

describe('S12 review log prunes dead cards', () => {
  const entry = (due: string) => ({ due, interval: 1, ease: 2.5, reps: 1, lapses: 0 });
  it('non-live entries long past due are dropped; live and recent kept', () => {
    const log: ReviewLog = {
      live: entry('2020-01-01'),
      deadOld: entry('2020-01-01'),
      deadRecent: entry('2026-12-01'),
      deadFuture: entry('2027-06-01'),
    };
    const pruned = pruneReviewLog(log, new Set(['live']), new Date(2026, 11, 21));
    expect(Object.keys(pruned).sort()).toEqual(['deadFuture', 'deadRecent', 'live']);
  });

  it('grading wires the prune against live cards', () => {
    expect(read('../app/review.ts')).toMatch(/pruneReviewLog/);
    expect(read('../app/review.ts')).toMatch(/collectCards/);
  });
});

describe('S12 FindBar replace respects read-only', () => {
  it('replace controls are gated on editor.isEditable', () => {
    const bar = read('../app/editor/FindBar.tsx');
    expect(bar).toMatch(/editor\.isEditable/);
    expect(bar).toMatch(/disabled=\{!find\.count \|\| !editor\.isEditable\}/);
  });
});
