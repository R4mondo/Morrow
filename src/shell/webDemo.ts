// Web try-it adapter for the Whoop Whoop shell (Day 5 of the one-week plan).
//
// A judge opens the link, no login, and lands in the five screens over the
// synthetic Aldermere case. First visit seeds IndexedDB from the bundled
// seed-vault.json; later visits reopen the same database, so edits and the
// disclosure log survive a refresh. Reset deletes the database and the
// next open reseeds — a demo affordance only; the desktop vault has no
// reset and its disclosure log cannot be wiped from the app.
//
// The seed is parsed by the engine itself (MemoryVault + VaultRepository),
// then written into the IndexedDB repository as pages/docs, so the web
// demo runs exactly the records the desktop vault would produce. Page ids
// are assigned deterministically (seed order is sorted by path), so a
// reset reproduces the same workspace.
//
// If IndexedDB is unavailable (blocked storage, some private modes), the
// demo still opens over an in-memory vault and says so: edits then last
// only until the tab closes. Opening never depends on storage working.
import { deleteDB } from 'idb';
import type { DocNode, PageMeta } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { openRepository } from '../storage/repository';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { DISCLOSURE_ANCHOR_FILE, DISCLOSURE_FILE, DisclosureLog } from './disclosure';
import seed from './seed-vault.json';

// its own database, never the legacy Morrow web store ('morrow')
export const WEB_DEMO_DB = 'whoop-aldermere-demo';
const SEED_MARKER = 'whoop-seed.json';

export interface WebDemo {
  session: WorkspaceSession;
  /** false when IndexedDB failed and the demo is running in memory only */
  persistent: boolean;
  /** true when this open seeded a fresh workspace */
  seeded: boolean;
}

export interface WebDemoOptions {
  dbName?: string;
  /** injectable for tests (e.g. a storage failure) */
  openRepo?: (name: string) => Promise<WorkspaceRepository>;
}

/** parse the bundled seed through the engine, exactly as a vault load does */
export async function parseSeed(): Promise<{ pages: PageMeta[]; docs: Record<string, DocNode> }> {
  let counter = 0;
  const vault = new MemoryVault(seed.files);
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `seed-${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(`Aldermere seed did not load: ${opened.error}`);
  const state = opened.value.getState();
  const pages = Object.values(state.pages);
  const docs = { ...state.docs };
  await opened.value.close();
  return { pages, docs };
}

export async function seedDisclosure(repo: WorkspaceRepository): Promise<void> {
  // fail closed: a repository without meta storage cannot persist the
  // disclosure log, so seeding must throw rather than resolve as if
  // the genesis line had been recorded (openWebDemo then degrades to
  // the honestly-labelled in-memory demo)
  if (typeof repo.readMeta !== 'function' || typeof repo.writeMeta !== 'function') {
    throw new Error('Repository has no meta storage; the disclosure log cannot be persisted.');
  }
  const log = new DisclosureLog({
    read: () => repo.readMeta(DISCLOSURE_FILE),
    write: (text) => repo.writeMeta(DISCLOSURE_FILE, text),
    readAnchor: () => repo.readMeta(DISCLOSURE_ANCHOR_FILE),
    writeAnchor: (text) => repo.writeMeta(DISCLOSURE_ANCHOR_FILE, text),
  });
  await log.append(
    'system',
    'demo.seed',
    `Web demo seeded with the synthetic Aldermere case (seed v${seed.version}, ${seed.license}). Synthetic data only.`,
  );
}

export async function openWebDemo(options: WebDemoOptions = {}): Promise<WebDemo> {
  const dbName = options.dbName ?? WEB_DEMO_DB;
  try {
    const repo = await (options.openRepo ?? openRepository)(dbName);
    const loaded = await repo.load();
    if (!loaded.ok) throw new Error(loaded.error);
    let seeded = false;
    if (loaded.value.pages.length === 0) {
      const { pages, docs } = await parseSeed();
      await repo.write({
        pages,
        docs: Object.entries(docs).map(([id, doc]) => ({ id, doc })),
        removed: [],
      });
      await repo.markInitialized();
      await repo.writeMeta(
        SEED_MARKER,
        `${JSON.stringify({ version: seed.version, seededAt: new Date().toISOString() })}\n`,
      );
      await seedDisclosure(repo);
      seeded = true;
    }
    const opened = await WorkspaceSession.open(repo);
    if (!opened.ok) throw new Error(opened.error);
    return { session: opened.value, persistent: true, seeded };
  } catch {
    // storage unavailable: still open, in memory, and let the UI say edits
    // will not survive a refresh (persistent: false)
    let counter = 0;
    const vault = new MemoryVault(seed.files);
    const repo = new VaultRepository(vault, () => `seed-${++counter}`);
    await seedDisclosure(repo);
    const opened = await WorkspaceSession.open(repo, { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    return { session: opened.value, persistent: false, seeded: true };
  }
}

/**
 * Delete the demo database; the caller reloads the page and the next open
 * reseeds. This wipes demo edits and the demo disclosure log — stated in
 * the confirm dialog, and impossible from the desktop shell.
 */
export async function resetWebDemo(session: WorkspaceSession, dbName = WEB_DEMO_DB): Promise<void> {
  await session.close();
  await deleteDB(dbName);
}
