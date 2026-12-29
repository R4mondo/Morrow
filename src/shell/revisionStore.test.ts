import { describe, expect, it } from 'vitest';
import {
  RevisionStore,
  hashText,
  parseRevisionStore,
  serializeRevisionStore,
} from './revisionStore';
import type { DocRevisionState } from './revisionStore';

const pendingState: DocRevisionState = {
  marked: 'Vostrel {--[id=r1]requested--}{++[id=r1]purportedly requested++} payment',
  pending: {
    revisionIds: ['r1'],
    baseVersion: 42,
    baseHash: hashText('Vostrel requested payment'),
    from: 'requested',
    to: 'purportedly requested',
    suggestedAt: '2026-12-18T00:00:00.000Z',
  },
  tracking: true,
};

function memoryAdapter() {
  let text: string | null = null;
  return {
    read: async () => text,
    write: async (next: string) => {
      text = next;
    },
    dump: () => text,
  };
}

describe('revisionStore', () => {
  it('round-trips a pending revision through the sidecar', async () => {
    const adapter = memoryAdapter();
    const store = new RevisionStore(adapter);
    await store.save('doc-a', pendingState);
    // a fresh store over the same sidecar = refresh / reopen
    const reopened = new RevisionStore(adapter);
    expect(await reopened.load('doc-a')).toEqual(pendingState);
  });

  it('keys state by document: A pending never surfaces on B', async () => {
    const adapter = memoryAdapter();
    const store = new RevisionStore(adapter);
    await store.save('doc-a', pendingState);
    const b = await store.load('doc-b');
    expect(b.marked).toBeNull();
    expect(b.pending).toBeNull();
    expect(b.tracking).toBe(true);
  });

  it('persists the tracking switch per document', async () => {
    const adapter = memoryAdapter();
    const store = new RevisionStore(adapter);
    await store.save('doc-a', { marked: null, pending: null, tracking: false });
    expect((await new RevisionStore(adapter).load('doc-a')).tracking).toBe(false);
    expect((await store.load('doc-b')).tracking).toBe(true);
  });

  it('prunes a fully-default entry instead of storing it', async () => {
    const adapter = memoryAdapter();
    const store = new RevisionStore(adapter);
    await store.save('doc-a', pendingState);
    await store.save('doc-a', { marked: null, pending: null, tracking: true });
    expect(parseRevisionStore(adapter.dump())).toEqual({});
  });

  it('serialises concurrent saves for different documents', async () => {
    const adapter = memoryAdapter();
    const store = new RevisionStore(adapter);
    await Promise.all([
      store.save('doc-a', pendingState),
      store.save('doc-b', { marked: null, pending: null, tracking: false }),
    ]);
    const docs = parseRevisionStore(adapter.dump());
    expect(docs['doc-a']).toEqual(pendingState);
    expect(docs['doc-b']?.tracking).toBe(false);
  });

  it('rejects malformed, incoherent and future-version sidecars', () => {
    expect(parseRevisionStore(null)).toEqual({});
    expect(parseRevisionStore('not json')).toEqual({});
    expect(
      parseRevisionStore(JSON.stringify({ version: 2, docs: { a: pendingState } })),
    ).toEqual({});
    // pending without markup is incoherent: pair dropped, switch kept
    const incoherent = parseRevisionStore(
      serializeRevisionStore({
        a: { marked: null, pending: pendingState.pending, tracking: false },
      }),
    );
    expect(incoherent.a).toEqual({ marked: null, pending: null, tracking: false });
  });

  it('concurrent saves from DIFFERENT store instances do not clobber (doc switch remount)', async () => {
    // Shell mounts a fresh RevisionStore per document (key={open.id});
    // the queue must be shared or A/B saves read one snapshot and the
    // later write erases the other document's pending revision
    let text: string | null = null;
    const slowAdapter = {
      read: async () => { await new Promise((r) => setTimeout(r, 5)); return text; },
      write: async (next: string) => { await new Promise((r) => setTimeout(r, 5)); text = next; },
    };
    const storeA = new RevisionStore(slowAdapter);
    const storeB = new RevisionStore(slowAdapter);
    await Promise.all([storeA.save('doc-a', pendingState), storeB.save('doc-b', pendingState)]);
    const docs = parseRevisionStore(text);
    expect(docs['doc-a']?.pending?.revisionIds).toEqual(['r1']);
    expect(docs['doc-b']?.pending?.revisionIds).toEqual(['r1']);
  });

  it('corrupt or future-version sidecar: load/save refuse, file untouched', async () => {
    for (const bad of ['', 'not json', JSON.stringify({ version: 2, docs: { a: pendingState } }), JSON.stringify({ version: 1, docs: [] }), JSON.stringify([])]) {
      let text: string | null = bad;
      const adapter = {
        read: async () => text,
        write: async (next: string) => { text = next; },
      };
      const store = new RevisionStore(adapter);
      await expect(store.load('doc-a')).rejects.toThrow(/left untouched/);
      await expect(store.save('doc-a', pendingState)).rejects.toThrow(/left untouched/);
      expect(text).toBe(bad);
    }
  });

  it('clean text paired with pending is incoherent: pair dropped', () => {
    const docs = parseRevisionStore(
      serializeRevisionStore({
        a: { marked: 'Vostrel purportedly requested payment', pending: pendingState.pending, tracking: true },
      }),
    );
    expect(docs.a).toEqual({ marked: null, pending: null, tracking: true });
  });

  it('hashText distinguishes base texts', () => {
    expect(hashText('Vostrel requested')).not.toBe(hashText('Vostrel purportedly requested'));
    expect(hashText('same')).toBe(hashText('same'));
  });
});

describe('wave4 sidecar tamper coherence', () => {
  it('pending from/to that do not match the marked revisions is dropped', () => {
    const tampered = {
      ...pendingState,
      pending: { ...pendingState.pending!, from: 'the claim is dismissed', to: 'the claim succeeds' },
    };
    const parsed = parseRevisionStore(JSON.stringify({ version: 1, docs: { a: tampered } }));
    expect(parsed.a).toEqual({ marked: null, pending: null, tracking: true });
  });

  it('pending baseHash that does not match the marked original is dropped', () => {
    const tampered = {
      ...pendingState,
      pending: { ...pendingState.pending!, baseHash: hashText('Vostrel purportedly requested payment') },
    };
    const parsed = parseRevisionStore(JSON.stringify({ version: 1, docs: { a: tampered } }));
    expect(parsed.a?.pending).toBeNull();
  });

  it('pending revisionIds that do not match marked ids is dropped', () => {
    const tampered = {
      ...pendingState,
      pending: { ...pendingState.pending!, revisionIds: ['other'] },
    };
    const parsed = parseRevisionStore(JSON.stringify({ version: 1, docs: { a: tampered } }));
    expect(parsed.a?.pending).toBeNull();
  });
});
