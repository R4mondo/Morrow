import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocNode, WorkspaceState } from '../core/model';
import type { WriteBatch } from '../storage/repository';
import { SaveQueue } from '../storage/saveQueue';

// wave114: SaveQueue close path. flush() draining changes that arrive while
// it writes is the wave112 semantics (resolves true only when nothing is
// left), so a bounded stream of arrivals must still drain fully. But
// dispose() is the queue's shutdown: session.close() flushes, disposes, then
// closes the repository. After dispose nothing may write again — a late
// enqueue (e.g. markOpened from an unmounting editor), a late flush, or a
// retry/more timer armed by a write that settles after dispose would write
// into the closed repository and keep retrying. dispose must also stop a
// flush loop that is still draining arrivals, so close can terminate.

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const queues: SaveQueue[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (queues.length) queues.pop()!.dispose();
});

const changes = (docs: string[]) => ({
  pages: new Set<string>(),
  docs: new Set(docs),
  removed: new Set<string>(),
});

function makeQueue(writer: { write(batch: WriteBatch): Promise<void> }, state: WorkspaceState) {
  const queue = new SaveQueue(writer, () => state, { delayMs: 10, quietDelayMs: 1000 });
  queues.push(queue);
  return queue;
}

const label = (batch: WriteBatch) => batch.docs.map((record) => record.id).join(',');

describe('wave114 save queue dispose stops the close path', () => {
  it('A1 dispose during a draining flush stops it instead of writing arrivals forever', async () => {
    const labels: string[] = [];
    const docs: Record<string, DocNode> = {};
    const state: WorkspaceState = { pages: {}, docs };
    const holder: { queue?: SaveQueue } = {};
    let arrivals = 0;
    const writer = {
      async write(batch: WriteBatch) {
        labels.push(label(batch));
        // a change keeps arriving during every write (bounded here so the
        // baseline terminates and the step count proves the loop)
        if (arrivals < 5) {
          arrivals += 1;
          const id = `d${arrivals}`;
          docs[id] = doc(id);
          holder.queue!.enqueue(changes([id]));
        }
      },
    };
    docs.d0 = doc('d0');
    const queue = makeQueue(writer, state);
    holder.queue = queue;
    queue.enqueue(changes(['d0']));
    const flushed = queue.flush();
    queue.dispose();
    await expect(flushed).resolves.toBe(false);
    expect(labels).toEqual(['d0']);
    expect(queue.hasPending()).toBe(true);
  });

  it('A2 an enqueue after dispose never writes', async () => {
    vi.useFakeTimers();
    const labels: string[] = [];
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a') } };
    const queue = makeQueue(
      {
        async write(batch) {
          labels.push(label(batch));
        },
      },
      state,
    );
    queue.dispose();
    queue.enqueue(changes(['a']));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(labels).toEqual([]);
  });

  it('A3 a write failing after dispose does not arm a retry', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let reject!: (error: Error) => void;
    const writer = {
      write() {
        attempts += 1;
        return new Promise<void>((_resolve, rej) => (reject = rej));
      },
    };
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a') } };
    const queue = makeQueue(writer, state);
    queue.enqueue(changes(['a']));
    const flushed = queue.flush();
    queue.dispose();
    reject(new Error('database closed'));
    await expect(flushed).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(attempts).toBe(1);
  });

  it('A4 flush after dispose resolves false without writing pending changes', async () => {
    const labels: string[] = [];
    const state: WorkspaceState = { pages: {}, docs: { a: doc('a') } };
    const queue = makeQueue(
      {
        async write(batch) {
          labels.push(label(batch));
        },
      },
      state,
    );
    queue.enqueue(changes(['a']));
    queue.dispose();
    await expect(queue.flush()).resolves.toBe(false);
    expect(labels).toEqual([]);
    expect(queue.hasPending()).toBe(true);
  });

  it('B1 a bounded stream of arrivals still drains fully before dispose', async () => {
    const labels: string[] = [];
    const docs: Record<string, DocNode> = { d0: doc('d0') };
    const state: WorkspaceState = { pages: {}, docs };
    const holder: { queue?: SaveQueue } = {};
    let arrivals = 0;
    const writer = {
      async write(batch: WriteBatch) {
        labels.push(label(batch));
        if (arrivals < 5) {
          arrivals += 1;
          const id = `d${arrivals}`;
          docs[id] = doc(id);
          holder.queue!.enqueue(changes([id]));
        }
      },
    };
    const queue = makeQueue(writer, state);
    holder.queue = queue;
    queue.enqueue(changes(['d0']));
    await expect(queue.flush()).resolves.toBe(true);
    expect(labels).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5']);
    expect(queue.hasPending()).toBe(false);
    expect(queue.status.state).toBe('saved');
  });

  it('B2 dispose with nothing pending keeps flush resolving true', async () => {
    const docs: Record<string, DocNode> = {};
    const state: WorkspaceState = { pages: {}, docs };
    const queue = makeQueue({ async write() {} }, state);
    queue.dispose();
    await expect(queue.flush()).resolves.toBe(true);
    expect(queue.hasPending()).toBe(false);
  });
});
