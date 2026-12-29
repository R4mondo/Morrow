import { afterEach, describe, expect, it, vi } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, WorkspaceState } from '../core/model';
import type { WriteBatch } from '../storage/repository';
import { SaveQueue } from '../storage/saveQueue';

// wave112: SaveQueue flush/quiet concurrency. flush() promises to write
// everything outstanding; a quiet (page-opened) change is written later
// without showing as saving. Attacks: changes arriving in a second wave
// while flush is already writing, a quiet follow-up write leaving the
// status stuck at pending, and a quiet change for a page whose write is
// already in flight being dropped entirely.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const queues: SaveQueue[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (queues.length) queues.pop()!.dispose();
});

function gatedWriter(gated: string[]) {
  const labels: string[] = [];
  const batches: WriteBatch[] = [];
  const gates = new Map<string, { promise: Promise<void>; release: () => void }>();
  for (const label of gated) {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    gates.set(label, { promise, release });
  }
  const writer = {
    async write(batch: WriteBatch) {
      const label = [
        ...batch.docs.map((record) => record.id),
        ...batch.pages.map((page) => page.id),
        ...batch.removed,
      ].join(',');
      labels.push(label);
      batches.push(batch);
      const gate = gates.get(label);
      if (gate) await gate.promise;
    },
  };
  return {
    writer,
    labels,
    batches,
    release: (label: string) => gates.get(label)!.release(),
  };
}

function makeQueue(
  writer: { write(batch: WriteBatch): Promise<void> },
  getState: () => WorkspaceState,
) {
  const queue = new SaveQueue(writer, getState, { delayMs: 10_000, quietDelayMs: 1000 });
  queues.push(queue);
  return queue;
}

const changes = (partial: { pages?: string[]; docs?: string[]; removed?: string[] }) => ({
  pages: new Set(partial.pages ?? []),
  docs: new Set(partial.docs ?? []),
  removed: new Set(partial.removed ?? []),
});

describe('wave112 save queue flush and quiet changes', () => {
  it('A1 flush writes a change that arrives during its second write', async () => {
    const { writer, labels, release } = gatedWriter(['a', 'b']);
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a'), b: doc('b'), c: doc('c') } };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ docs: ['a'] }));
    const flushed = queue.flush();
    queue.enqueue(changes({ docs: ['b'] }));
    release('a');
    await vi.waitFor(() => expect(labels).toContain('b'));
    queue.enqueue(changes({ docs: ['c'] }));
    release('b');
    await expect(flushed).resolves.toBe(true);
    expect(labels).toEqual(['a', 'b', 'c']);
    expect(queue.hasPending()).toBe(false);
    expect(queue.status.state).toBe('saved');
  });

  it('A2 a quiet follow-up write does not leave the status pending', async () => {
    vi.useFakeTimers();
    const { writer, labels, release } = gatedWriter(['a']);
    const state: WorkspaceState = {
      pages: { p: newPageMeta({ id: 'p', parentId: null }) },
      docs: { a: doc('a') },
    };
    const queue = new SaveQueue(writer, () => state, { delayMs: 10, quietDelayMs: 1000 });
    queues.push(queue);
    queue.enqueue(changes({ docs: ['a'] }));
    await vi.advanceTimersByTimeAsync(10);
    expect(labels).toEqual(['a']);
    queue.enqueue(changes({ pages: ['p'] }), true);
    release('a');
    await vi.advanceTimersByTimeAsync(20);
    expect(labels).toEqual(['a', 'p']);
    expect(queue.hasPending()).toBe(false);
    expect(queue.status.state).toBe('saved');
  });

  it('A3 a quiet change during the same page write is not dropped', async () => {
    const { writer, labels, batches, release } = gatedWriter(['a']);
    let state: WorkspaceState = {
      pages: { a: newPageMeta({ id: 'a', parentId: null, title: 'before' }) },
      docs: {},
    };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ pages: ['a'] }));
    const flushed = queue.flush();
    // page.markOpened lands while the earlier write of the same page runs
    state = { pages: { a: newPageMeta({ id: 'a', parentId: null, title: 'opened' }) }, docs: {} };
    queue.enqueue(changes({ pages: ['a'] }), true);
    release('a');
    await expect(flushed).resolves.toBe(true);
    expect(labels).toEqual(['a', 'a']);
    expect(batches[1]!.pages[0]!.title).toBe('opened');
    expect(queue.status.state).toBe('saved');
  });

  it('C1 a real change arriving during a quiet follow-up is flushed too', async () => {
    const { writer, labels, release } = gatedWriter(['a', 'p']);
    const state: WorkspaceState = {
      pages: { p: newPageMeta({ id: 'p', parentId: null }) },
      docs: { a: doc('a'), b: doc('b') },
    };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ docs: ['a'] }));
    const flushed = queue.flush();
    queue.enqueue(changes({ pages: ['p'] }), true);
    release('a');
    await vi.waitFor(() => expect(labels).toContain('p'));
    queue.enqueue(changes({ docs: ['b'] }));
    release('p');
    await expect(flushed).resolves.toBe(true);
    expect(labels).toEqual(['a', 'p', 'b']);
    expect(queue.status.state).toBe('saved');
  });

  it('C2 a second quiet change during a quiet write of the same page is kept', async () => {
    const { writer, labels, batches, release } = gatedWriter(['p']);
    let state: WorkspaceState = {
      pages: { p: newPageMeta({ id: 'p', parentId: null, title: 'first' }) },
      docs: {},
    };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ pages: ['p'] }), true);
    const flushed = queue.flush();
    state = { pages: { p: newPageMeta({ id: 'p', parentId: null, title: 'second' }) }, docs: {} };
    queue.enqueue(changes({ pages: ['p'] }), true);
    release('p');
    await expect(flushed).resolves.toBe(true);
    expect(labels).toEqual(['p', 'p']);
    expect(batches[1]!.pages[0]!.title).toBe('second');
    expect(queue.status.state).toBe('saved');
  });

  it('A4 flush writes a single-wave arrival during its own write', async () => {
    const { writer, labels, release } = gatedWriter(['a']);
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a'), b: doc('b') } };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ docs: ['a'] }));
    const flushed = queue.flush();
    queue.enqueue(changes({ docs: ['b'] }));
    release('a');
    await expect(flushed).resolves.toBe(true);
    expect(labels).toEqual(['a', 'b']);
    expect(queue.status.state).toBe('saved');
  });

  it('B2 a quiet change alone writes later without showing as saving', async () => {
    vi.useFakeTimers();
    const { writer, labels } = gatedWriter([]);
    const state: WorkspaceState = {
      pages: { p: newPageMeta({ id: 'p', parentId: null }) },
      docs: {},
    };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ pages: ['p'] }), true);
    expect(queue.status.state).toBe('saved');
    expect(queue.isDirty('p')).toBe(false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(labels).toEqual(['p']);
    expect(queue.status.state).toBe('saved');
  });

  it('B3 a failed flush resolves false once and a later flush retries', async () => {
    let attempts = 0;
    const writer = {
      async write() {
        attempts += 1;
        if (attempts === 1) throw new Error('disk full');
      },
    };
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a') } };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ docs: ['a'] }));
    await expect(queue.flush()).resolves.toBe(false);
    expect(attempts).toBe(1);
    expect(queue.status.state).toBe('error');
    expect(queue.hasPending()).toBe(true);
    await expect(queue.flush()).resolves.toBe(true);
    expect(attempts).toBe(2);
    expect(queue.status.state).toBe('saved');
  });

  it('B4 a quiet change for a page already pending a real write stays one write', async () => {
    const { writer, labels } = gatedWriter([]);
    const state: WorkspaceState = {
      pages: { p: newPageMeta({ id: 'p', parentId: null }) },
      docs: {},
    };
    const queue = makeQueue(writer, () => state);
    queue.enqueue(changes({ pages: ['p'] }));
    queue.enqueue(changes({ pages: ['p'] }), true);
    expect(queue.status.state).toBe('pending');
    await expect(queue.flush()).resolves.toBe(true);
    expect(labels).toEqual(['p']);
    expect(queue.status.state).toBe('saved');
  });
});
