// Web read-only demo adapter for the Whoop Whoop shell.
//
// A judge opens the link, no login, and lands in the five screens over the
// synthetic Aldermere case. The seed lives in memory only: nothing is
// written to IndexedDB or any browser storage, there is no Reset, and a
// refresh reseeds the identical synthetic case. Editing is disabled in
// the shell (webDemo prop); the disclosure log records this session's AI
// calls in memory and is gone when the tab closes. The desktop vault is
// unaffected — it remains the editable, local-first product.
import type { DocNode, PageMeta } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { DISCLOSURE_ANCHOR_FILE, DISCLOSURE_FILE, DisclosureLog } from './disclosure';
import seed from './seed-vault.json';

export interface WebDemo {
  session: WorkspaceSession;
  /** always false: the read-only demo persists nothing in the browser */
  persistent: false;
  /** true when this open seeded a fresh workspace (every open does) */
  seeded: true;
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
  if (typeof repo.readMeta !== 'function' || typeof repo.writeMeta !== 'function') {
    throw new Error('Repository has no meta storage; the disclosure log cannot be recorded.');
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
    `Read-only web demo opened with the synthetic Aldermere case (seed v${seed.version}, ${seed.license}). Synthetic data only; nothing is stored in the browser.`,
  );
}

export async function openWebDemo(): Promise<WebDemo> {
  let counter = 0;
  const vault = new MemoryVault(seed.files);
  const repo = new VaultRepository(vault, () => `seed-${++counter}`);
  await seedDisclosure(repo);
  const opened = await WorkspaceSession.open(repo, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return { session: opened.value, persistent: false, seeded: true };
}
