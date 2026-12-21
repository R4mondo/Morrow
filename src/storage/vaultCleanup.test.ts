// Astra verdict 2026-12-22 item 4 / R4+R5 (kimi26): orphan-attachment
// rollback must reconcile disk vs the `others` index per file. A partial
// rollback failure, a wholesale bridge rejection, or an unknown delete
// outcome must never drop a still-on-disk path from `others`, and the
// cleanup failure must surface with the failed paths while the original
// error stays intact. Attack first: these failed against the old
// swallow-and-unconditionally-delete rollback.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { VaultOp, VaultOpResult } from '../core/vault/plan';
import type { WorkspaceState } from '../core/model';
import { MemoryVault } from './memoryVault';
import { VaultRepository } from './vaultRepository';

let counter = 0;
const newId = () => `id${++counter}`;

class FaultyVault extends MemoryVault {
  failRemove = new Set<string>();
  deleteThenFailRemove = new Set<string>();
  rejectRemove = false;
  rejectRemoveAfterDeleting = false;
  failCreateNames = new Set<string>();
  failExists = new Set<string>();

  override async apply(ops: VaultOp[]): Promise<VaultOpResult[]> {
    if (!ops.every((op) => op.op === 'remove')) return super.apply(ops);
    if (this.rejectRemove) throw new Error('bridge exploded');
    if (this.rejectRemoveAfterDeleting) {
      await super.apply(ops);
      throw new Error('bridge exploded after deleting');
    }
    const results: VaultOpResult[] = [];
    for (const op of ops) {
      if (op.op !== 'remove') continue;
      if (this.deleteThenFailRemove.has(op.path)) {
        await super.apply([op]);
        results.push({ ok: false, code: 'error', message: `cannot remove ${op.path}` });
        break;
      }
      if (this.failRemove.has(op.path)) {
        results.push({ ok: false, code: 'error', message: `cannot remove ${op.path}` });
        break; // the real bridge stops at the first failure
      }
      results.push(...(await super.apply([op])));
    }
    return results;
  }

  override async createFile(path: string, data: ArrayBuffer): Promise<void> {
    if (this.failCreateNames.has(path.split('/').pop() ?? path)) throw new Error(`disk full writing ${path}`);
    return super.createFile(path, data);
  }

  override async exists(path: string): Promise<boolean> {
    if (this.failExists.has(path)) throw new Error(`cannot stat ${path}`);
    return super.exists(path);
  }
}

const png = (name: string) => ({
  meta: { id: 'x', name, type: 'image/png', size: 3, createdAt: 0 },
  data: new TextEncoder().encode('PNG').buffer as ArrayBuffer,
});

const othersOf = (repo: VaultRepository): Set<string> => (repo as unknown as { others: Set<string> }).others;

async function openRepo(vault: FaultyVault): Promise<VaultRepository> {
  const repo = new VaultRepository(vault, newId);
  const loaded = await repo.load();
  if (!loaded.ok) throw new Error(loaded.error);
  return repo;
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the call to throw');
}

describe('R4: putFiles rollback reconciles disk and others per file', () => {
  it('partial rollback failure: B stays on disk AND in others, A/C removed from both', async () => {
    const vault = new FaultyVault({ 'Note.md': 'hi\n' });
    const repo = await openRepo(vault);
    vault.failCreateNames.add('d.png');
    vault.failRemove.add('attachments/b.png');
    let notified = 0;
    repo.onFilesChange(() => notified++);
    const error = await captureError(() =>
      repo.putFiles([png('a.png'), png('b.png'), png('c.png'), png('d.png')]),
    );
    // original import error preserved, cleanup failure visible with path
    expect(error.message).toContain('disk full writing attachments/d.png');
    expect(error.message).toContain('attachments/b.png');
    // disk vs index agree for every file in the batch
    expect(await vault.exists('attachments/a.png')).toBe(false);
    expect(othersOf(repo).has('attachments/a.png')).toBe(false);
    expect(await vault.exists('attachments/b.png')).toBe(true);
    expect(othersOf(repo).has('attachments/b.png')).toBe(true);
    // C was never attempted in the stopped batch; it is still cleaned up
    expect(await vault.exists('attachments/c.png')).toBe(false);
    expect(othersOf(repo).has('attachments/c.png')).toBe(false);
    // the retained orphan is locatable through the files listing
    expect((await repo.listFiles()).map((file) => file.id)).toContain('attachments/b.png');
    expect(notified).toBeGreaterThan(0);
  });

  it('wholesale bridge rejection: every written file stays on disk AND in others', async () => {
    const vault = new FaultyVault({ 'Note.md': 'hi\n' });
    const repo = await openRepo(vault);
    vault.failCreateNames.add('c.png');
    vault.rejectRemove = true;
    const error = await captureError(() => repo.putFiles([png('a.png'), png('b.png'), png('c.png')]));
    expect(error.message).toContain('disk full writing attachments/c.png');
    expect(error.message).toContain('attachments/a.png');
    expect(error.message).toContain('attachments/b.png');
    for (const path of ['attachments/a.png', 'attachments/b.png']) {
      expect(await vault.exists(path)).toBe(true);
      expect(othersOf(repo).has(path)).toBe(true);
    }
  });

  it('unknown outcome, files actually deleted: index reconciled, original error untouched', async () => {
    const vault = new FaultyVault({ 'Note.md': 'hi\n' });
    const repo = await openRepo(vault);
    vault.failCreateNames.add('c.png');
    vault.rejectRemoveAfterDeleting = true;
    const error = await captureError(() => repo.putFiles([png('a.png'), png('b.png'), png('c.png')]));
    expect(error.message).toBe('disk full writing attachments/c.png');
    for (const path of ['attachments/a.png', 'attachments/b.png']) {
      expect(await vault.exists(path)).toBe(false);
      expect(othersOf(repo).has(path)).toBe(false);
    }
  });

  it('remove reports failure but the file is gone: treated as removed, no false alarm', async () => {
    const vault = new FaultyVault({ 'Note.md': 'hi\n' });
    const repo = await openRepo(vault);
    vault.failCreateNames.add('c.png');
    vault.deleteThenFailRemove.add('attachments/b.png');
    const error = await captureError(() => repo.putFiles([png('a.png'), png('b.png'), png('c.png')]));
    expect(error.message).toBe('disk full writing attachments/c.png');
    expect(othersOf(repo).has('attachments/b.png')).toBe(false);
  });

  it('clean rollback: original error identity and message preserved', async () => {
    const vault = new FaultyVault({ 'Note.md': 'hi\n' });
    const repo = await openRepo(vault);
    vault.failCreateNames.add('b.png');
    const error = await captureError(() => repo.putFiles([png('a.png'), png('b.png')]));
    expect(error.message).toBe('disk full writing attachments/b.png');
    expect(await vault.exists('attachments/a.png')).toBe(false);
    expect(othersOf(repo).has('attachments/a.png')).toBe(false);
  });
});

describe('R4: deleteFiles reconciles before it throws', () => {
  const seeded = () =>
    new FaultyVault({
      'Note.md': 'hi\n',
      'attachments/a.png': 'PNG',
      'attachments/b.png': 'PNG',
      'attachments/c.png': 'PNG',
    });

  it('partial failure: only the failed path stays in others, error names it, listeners fire', async () => {
    const vault = seeded();
    const repo = await openRepo(vault);
    vault.failRemove.add('attachments/b.png');
    let notified = 0;
    repo.onFilesChange(() => notified++);
    const error = await captureError(() =>
      repo.deleteFiles(['attachments/a.png', 'attachments/b.png', 'attachments/c.png']),
    );
    expect(error.message).toContain('attachments/b.png');
    expect(error.message).not.toContain('attachments/a.png');
    expect(await vault.exists('attachments/a.png')).toBe(false);
    expect(othersOf(repo).has('attachments/a.png')).toBe(false);
    expect(await vault.exists('attachments/b.png')).toBe(true);
    expect(othersOf(repo).has('attachments/b.png')).toBe(true);
    expect(await vault.exists('attachments/c.png')).toBe(false);
    expect(othersOf(repo).has('attachments/c.png')).toBe(false);
    expect(notified).toBeGreaterThan(0);
  });

  it('wholesale rejection: nothing leaves others, error names every path', async () => {
    const vault = seeded();
    const repo = await openRepo(vault);
    vault.rejectRemove = true;
    const error = await captureError(() => repo.deleteFiles(['attachments/a.png', 'attachments/b.png']));
    expect(error.message).toContain('attachments/a.png');
    expect(error.message).toContain('attachments/b.png');
    for (const path of ['attachments/a.png', 'attachments/b.png']) {
      expect(await vault.exists(path)).toBe(true);
      expect(othersOf(repo).has(path)).toBe(true);
    }
  });

  it('reconciliation probe failure: outcome unknown, path retained and reported', async () => {
    const vault = seeded();
    const repo = await openRepo(vault);
    vault.failRemove.add('attachments/b.png');
    vault.failExists.add('attachments/b.png');
    const error = await captureError(() => repo.deleteFiles(['attachments/b.png']));
    expect(error.message).toContain('attachments/b.png');
    expect(othersOf(repo).has('attachments/b.png')).toBe(true);
  });

  it('duplicate ids delete once and succeed', async () => {
    const vault = seeded();
    const repo = await openRepo(vault);
    await repo.deleteFiles(['attachments/a.png', 'attachments/a.png']);
    expect(await vault.exists('attachments/a.png')).toBe(false);
    expect(othersOf(repo).has('attachments/a.png')).toBe(false);
  });
});

describe('R4: migrated plaintext originals use the same reconciliation', () => {
  it('failed removal keeps the plaintext original indexed and named in the error', async () => {
    const vault = new FaultyVault({
      'Note.md': 'hi\n',
      'attachments/plain.png': 'PNG',
      'attachments/blob.enc': 'ENC',
    });
    const repo = await openRepo(vault);
    vault.failRemove.add('attachments/plain.png');
    const state = { pages: {}, docs: {} } as WorkspaceState;
    const error = await captureError(() =>
      repo.deleteMigratedOriginals({ 'attachments/plain.png': 'attachments/blob.enc' }, state),
    );
    expect(error.message).toContain('plaintext');
    expect(error.message).toContain('attachments/plain.png');
    expect(await vault.exists('attachments/plain.png')).toBe(true);
    expect(othersOf(repo).has('attachments/plain.png')).toBe(true);
  });
});

describe('R5: app-layer cleanup failures are visible, never swallowed', () => {
  it('Media.ts and operations.ts have no silent deleteFiles catch', () => {
    for (const path of ['src/app/editor/Media.ts', 'src/app/operations.ts']) {
      const source = readFileSync(path, 'utf8');
      expect(source, path).not.toMatch(/deleteFiles\([\s\S]{0,120}?\)\.catch\(\(\) => \{\}\)/);
    }
  });

  it('Media.ts reports cleanup failure to the user', () => {
    const source = readFileSync('src/app/editor/Media.ts', 'utf8');
    expect(source).toMatch(/toast\([\s\S]{0,200}?could not be removed/);
  });

  it('captureFilesToToday keeps the original error and adds the cleanup failure', () => {
    const source = readFileSync('src/app/operations.ts', 'utf8');
    const segment = source.slice(
      source.indexOf('export async function captureFilesToToday'),
      source.indexOf('export async function captureFilesToToday') + 1600,
    );
    expect(segment).toContain('result.error');
    expect(segment).toMatch(/could not be removed|cleanup/i);
  });
});
