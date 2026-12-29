// Patrol 1641 / L2 residual round 2 (kimi26): the parser audit's
// whole-page withheld body told an MCP caller the page exists and
// links to undisclosable material — it now answers in the exact
// not-found shape. gradeCard re-collected every card in the vault
// on each grade just to prune; the live set is cached on the
// workspace state identity (concealed semantics unchanged).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { McpVaultManager } from '../mcp/vault';

// ---- gradeCard harness -------------------------------------------------
const reviewBox: {
  state: WorkspaceState;
  unreadable: Set<string>;
  meta: string | null;
  collectCount: number;
  written: string | null;
} = {
  state: { pages: {}, docs: {} },
  unreadable: new Set(),
  meta: null,
  collectCount: 0,
  written: null,
};
const fakeSession = {
  get unreadable() {
    return reviewBox.unreadable;
  },
  readMeta: async () => reviewBox.meta,
  writeMeta: async (_file: string, text: string) => {
    reviewBox.written = text;
  },
};
vi.mock('../app/workspace', () => ({
  getState: () => reviewBox.state,
  getSession: () => fakeSession,
}));
vi.mock('../core/flashcards', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const collect = actual.collectCards as (...args: never[]) => unknown;
  return {
    ...actual,
    collectCards: (...args: never[]) => {
      reviewBox.collectCount++;
      return collect(...args);
    },
  };
});

const cardDoc = (front: string): DocNode =>
  ({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: `${front} :: answer` }],
      },
    ],
  }) as DocNode;

function bigState(pages: number, encrypted = false): WorkspaceState {
  const pageMap: Record<string, PageMeta> = {};
  const docMap: Record<string, DocNode> = {};
  for (let i = 0; i < pages; i++) {
    const id = `p${i}`;
    pageMap[id] = newPageMeta({
      id,
      parentId: null,
      title: id,
      ...(encrypted && i === 0 ? { encrypted: true } : {}),
    });
    docMap[id] = cardDoc(`question ${i}`);
  }
  return { pages: pageMap, docs: docMap };
}

async function freshReview() {
  vi.resetModules();
  return import('../app/review');
}

afterEach(() => {
  reviewBox.collectCount = 0;
  reviewBox.meta = null;
  reviewBox.written = null;
  reviewBox.unreadable = new Set();
  vi.useRealTimers();
});

describe('1641 gradeCard collect cache', () => {
  it('repeated grades on one state collect once; a state change re-collects', async () => {
    vi.useFakeTimers();
    reviewBox.state = bigState(3000);
    const { gradeCard } = await freshReview();
    const { collectCards } = await import('../core/flashcards');
    const card = collectCards(reviewBox.state)[0]!;
    reviewBox.collectCount = 0;
    const started = performance.now();
    for (let i = 0; i < 20; i++) gradeCard(card, 'good');
    const elapsed = performance.now() - started;
    expect(reviewBox.collectCount).toBe(1);
    expect(elapsed).toBeLessThan(500);
    // new state identity (an edit landed): the cache must not serve stale
    reviewBox.state = { ...reviewBox.state };
    gradeCard(card, 'good');
    expect(reviewBox.collectCount).toBe(2);
  });

  it('prune pin: dead progress pruned without concealed, kept with an encrypted page', async () => {
    vi.useFakeTimers();
    const dead = { due: '2020-01-01', interval: 1, ease: 2.5, reps: 1, lapses: 0 };
    reviewBox.meta = JSON.stringify({ cards: { deadcard: dead } });
    reviewBox.state = bigState(5);
    let review = await freshReview();
    await review.loadReviews();
    const { collectCards } = await import('../core/flashcards');
    review.gradeCard(collectCards(reviewBox.state)[0]!, 'good');
    await vi.advanceTimersByTimeAsync(1000);
    expect(reviewBox.written).not.toContain('deadcard');

    reviewBox.state = bigState(5, true);
    reviewBox.written = null;
    review = await freshReview();
    await review.loadReviews();
    review.gradeCard(collectCards(reviewBox.state)[1]!, 'good');
    await vi.advanceTimersByTimeAsync(1000);
    expect(reviewBox.written).toContain('deadcard');
  });
});

// ---- audit withheld same-shape -----------------------------------------
describe('1641 audit withheld answers as not-found', () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it('whole-page audit withheld is indistinguishable from a missing page', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1641-'));
    await writeFile(path.join(dir, 'Secret.md'), 'hidden settlement wording\n');
    await writeFile(
      path.join(dir, 'Visible.md'),
      '---\nclassification: L1\n---\nvisible body <applet code="Secret.md"></applet>\n',
    );
    await writeFile(path.join(dir, 'Open.md'), '---\nclassification: L1\n---\nopen body\n');
    const vault = await McpVaultManager.open(dir);

    const missing = (() => {
      try {
        vault.readPage('Nope');
      } catch (error) {
        return String(error);
      }
      return '';
    })();
    expect(missing).toContain('Page "Nope" not found in vault.');

    let auditError: string;
    try {
      const read = vault.readPage('Visible');
      auditError = `returned: ${read.markdown}`;
    } catch (error) {
      auditError = String(error);
    }
    expect(auditError).toBe(missing.replace('Nope', 'Visible'));

    // by id the same shape, echoing only the caller's identifier
    const visibleId = Object.values(vault.getState().pages).find((p) => p.title === 'Visible')!.id;
    expect(() => vault.readPage(visibleId)).toThrow(`Page "${visibleId}" not found in vault.`);

    // control: an ordinary visible page still reads
    expect(vault.readPage('Open').markdown).toContain('open body');
    // search never surfaces the withheld marker or the hidden name
    const hits = vault.searchPages('visible');
    expect(JSON.stringify(hits)).not.toContain('withheld:');
    expect(JSON.stringify(hits)).not.toContain('Secret');
  });
});
