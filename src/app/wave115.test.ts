import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocNode, WorkspaceState } from '../core/model';
import type { WriteBatch } from '../storage/repository';
import { SaveQueue } from '../storage/saveQueue';

// wave115: concurrent flush() callers and the retry backoff. flush()'s own
// contract: "a failed attempt of our own stops the loop: the ids are
// re-queued and the retry timer owns the next attempt, so flush resolves
// false instead of spinning". But a flush that merely waited on someone
// else's in-flight write did not count that failure as its own attempt, so
// it looped round and retried immediately, bypassing the backoff. With N
// waiters (blur + visibilitychange + beforeunload + sync all flush) a
// failing disk gets N immediate attempts instead of one attempt plus the
// retry timer. A flush that arrives after the failure has settled is a
// fresh explicit "write now" and may still attempt at once.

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

const label = (batch: WriteBatch) =>
  batch.docs
    .map((record) => record.id)
    .sort()
    .join(',');

describe('wave115 concurrent flush waiters respect the retry backoff', () => {
  it('A1 three concurrent flushes make one attempt, then the retry timer owns the next', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const queue = makeQueue(
      {
        async write() {
          attempts += 1;
          throw new Error('disk full');
        },
      },
      { pages: {}, docs: { a: doc('a') } },
    );
    queue.enqueue(changes(['a']));
    const results = await Promise.all([queue.flush(), queue.flush(), queue.flush()]);
    expect(results).toEqual([false, false, false]);
    expect(attempts).toBe(1);
    expect(queue.hasPending()).toBe(true);
    expect(queue.status.state).toBe('error');
    expect(queue.status.failures).toBe(1);
    // no immediate retry; the armed retry timer fires after the backoff
    await vi.advanceTimersByTimeAsync(999);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
  });

  it('A2 a flush waiting on a timer-started write does not retry at once when it fails', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let reject!: (error: Error) => void;
    const writer = {
      write() {
        attempts += 1;
        if (attempts === 1)
          return new Promise<void>((_resolve, rej) => (reject = rej));
        return Promise.reject(new Error('still failing'));
      },
    };
    const queue = makeQueue(writer, { pages: {}, docs: { a: doc('a') } });
    queue.enqueue(changes(['a']));
    await vi.advanceTimersByTimeAsync(10); // debounce timer starts the write
    expect(attempts).toBe(1);
    const flushed = queue.flush();
    reject(new Error('disk full'));
    await expect(flushed).resolves.toBe(false);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1000); // retry timer, not the waiter
    expect(attempts).toBe(2);
  });

  it('A3 a change arriving during the failed write rides the retry, not an instant waiter retry', async () => {
    vi.useFakeTimers();
    const labels: string[] = [];
    let attempts = 0;
    let reject!: (error: Error) => void;
    const docs: Record<string, DocNode> = { a: doc('a'), b: doc('b') };
    const writer = {
      write(batch: WriteBatch) {
        attempts += 1;
        labels.push(label(batch));
        if (attempts === 1)
          return new Promise<void>((_resolve, rej) => (reject = rej));
        return Promise.resolve();
      },
    };
    const queue = makeQueue(writer, { pages: {}, docs });
    queue.enqueue(changes(['a']));
    const first = queue.flush();
    const waiter = queue.flush();
    queue.enqueue(changes(['b'])); // arrives while the write is in flight
    reject(new Error('disk full'));
    await expect(first).resolves.toBe(false);
    await expect(waiter).resolves.toBe(false);
    expect(attempts).toBe(1);
    expect(queue.hasPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(labels).toEqual(['a', 'a,b']);
    expect(queue.hasPending()).toBe(false);
    expect(queue.status.state).toBe('saved');
  });

  it('B1 a waiter on a successful write still drains arrivals and resolves true', async () => {
    const labels: string[] = [];
    const docs: Record<string, DocNode> = { a: doc('a'), b: doc('b') };
    let release!: () => void;
    let attempts = 0;
    const writer = {
      write(batch: WriteBatch) {
        attempts += 1;
        labels.push(label(batch));
        if (attempts === 1) return new Promise<void>((resolve) => (release = resolve));
        return Promise.resolve();
      },
    };
    const queue = makeQueue(writer, { pages: {}, docs });
    queue.enqueue(changes(['a']));
    const first = queue.flush();
    const waiter = queue.flush();
    queue.enqueue(changes(['b']));
    release();
    await expect(first).resolves.toBe(true);
    await expect(waiter).resolves.toBe(true);
    expect(labels).toEqual(['a', 'b']);
    expect(queue.hasPending()).toBe(false);
  });

  it('B2 an explicit flush after the failure settled still attempts now', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const queue = makeQueue(
      {
        async write() {
          attempts += 1;
          if (attempts === 1) throw new Error('disk full');
        },
      },
      { pages: {}, docs: { a: doc('a') } },
    );
    queue.enqueue(changes(['a']));
    await expect(queue.flush()).resolves.toBe(false);
    expect(attempts).toBe(1);
    // no timer advance: a fresh flush is an explicit write-now
    await expect(queue.flush()).resolves.toBe(true);
    expect(attempts).toBe(2);
    expect(queue.hasPending()).toBe(false);
    expect(queue.status.state).toBe('saved');
  });
});
