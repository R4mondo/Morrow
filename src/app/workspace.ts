import { useSyncExternalStore } from 'react';
import type { Command } from '../core/commands';
import { automationValues } from '../core/automations';
import { backRelationUpdates, reconcileBackRelations, relationRenameUpdates } from '../core/backRelations';
import { wikiMoveUpdates, wikiRenameUpdates } from '../core/renameLinks';
import { dateKey } from '../core/daily';
import { duplicateRow, formulaResult, rowsOf, setRelatedLookup } from '../core/database';
import { effectiveLevel, explicitLevel } from '../shell/ai';
import { isEffectivelyTrashed } from '../core/tree';
import { displayTitle } from '../core/model';
import type { PageId, PageMeta, WorkspaceState } from '../core/model';
import type { Result } from '../core/result';
import type { SaveStatus } from '../storage/saveQueue';
import type { WorkspaceSession } from '../storage/session';
import { toast } from './ui';
import { t } from './i18n';

let session: WorkspaceSession | null = null;

export function setSession(next: WorkspaceSession): void {
  session = next;
  // a formula's rollup() finds a relation's rows in the workspace open now
  setRelatedLookup((titles, databaseId, requester) => {
    const state = next.getState();
    const wanted = new Set(titles.map((title) => title.trim().toLowerCase()).filter(Boolean));
    if (wanted.size === 0) return [];
    const candidates = databaseId
      ? rowsOf(state, databaseId)
      : Object.values(state.pages).filter((page) => page.trashedAt === null);
    // patrol 1152 B4 + 1232 E2: a rollup result lands in the
    // requesting row, so candidates classified above that row are
    // out — an L3 row's value must not materialise into an L1 row.
    // Rank is the row's own level raised by any ancestor's explicit
    // stamp (an explicitly L3 container hides its rows, matching
    // the MCP ancestor gate); unmarked ancestors do not count, or
    // per-row stamps would mean nothing. An encrypted or unreadable
    // ancestor raises to L3 outright.
    const rank = (page: PageMeta): number => {
      let best = Number(effectiveLevel(page, state).slice(1));
      const seen = new Set<string>([page.id]);
      let parentId = page.parentId;
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = state.pages[parentId];
        if (!parent) return 3;
        if (parent.encrypted || next.unreadable.has(parent.id)) return 3;
        const explicit = explicitLevel(parent);
        if (explicit) best = Math.max(best, Number(explicit.slice(1)));
        parentId = parent.parentId;
      }
      return best;
    };
    // patrol 1252 E2 symmetric side: the ceiling is the requester
    // row's OWN level — its container's stamp hides the row, it does
    // not raise what the row may pull in (an L1 row in an L3
    // container pulled L3 values that a later downgrade exposed)
    const ceiling = requester ? Number(effectiveLevel(requester, state).slice(1)) : 3;
    return (
      candidates
        // 0612 P0-2: rollup must not pull values out of concealed rows
        // (encrypted/unreadable/effectively trashed) into live pages or
        // published HTML — same exclusion as site/backup row filters
        .filter(
          (page) =>
            !page.encrypted &&
            !next.unreadable.has(page.id) &&
            !isEffectivelyTrashed(state.pages, page.id) &&
            rank(page) <= ceiling,
        )
        .filter((page) => wanted.has(displayTitle(page).toLowerCase()))
        .map((page) => {
          const parent = page.parentId ? state.pages[page.parentId] : undefined;
          return { page, database: parent?.kind === 'database' ? (parent.database ?? null) : null };
        })
    );
  });
}

export function getSession(): WorkspaceSession {
  if (!session) throw new Error('Workspace is not open yet.');
  return session;
}

export function getState(): WorkspaceState {
  return getSession().getState();
}

// runs a command and tells the user when it is refused
export function run(command: Command): Result<WorkspaceState> {
  return runAll([command]);
}

export function runAll(commands: Command[]): Result<WorkspaceState> {
  const before = propertySnapshots(commands);
  const prior = getState();
  const result =
    commands.length === 1 ? getSession().execute(commands[0]!) : getSession().executeAll(commands);
  if (!result.ok) toast(result.error, { tone: 'error' });
  else {
    if (before) recordProperties(before);
    runAutomations(prior, result.value, commands);
    syncBackRelations(prior, commands);
    syncRelationRenames(prior, commands);
    syncWikiRenames(prior, commands);
    syncWikiMoves(prior, commands);
    syncReconcile(commands);
    checkNames(commands);
  }
  return result;
}

// a database that wants each name once warns when a row is given one another row has. a title is renamed on
// every key typed, so the warning waits until the typing stops
const nameChecks = new Map<PageId, ReturnType<typeof setTimeout>>();
function checkNames(commands: Command[]): void {
  for (const command of commands) {
    if (command.type !== 'page.rename' && command.type !== 'page.create' && command.type !== 'page.move')
      continue;
    const id = command.id;
    clearTimeout(nameChecks.get(id));
    nameChecks.set(
      id,
      setTimeout(() => {
        nameChecks.delete(id);
        const state = getState();
        const other = duplicateRow(state, id);
        const database = state.pages[id]?.parentId ? state.pages[state.pages[id]!.parentId!] : undefined;
        if (other && database)
          toast(
            t('toasts.duplicateRowName', { name: displayTitle(other), database: displayTitle(database) }),
            {
              tone: 'error',
            },
          );
      }, 1200),
    );
  }
}

// sync writes go straight to the session, so they don't set off the same
// again. wave34: a holder that could not be read is dropped from the
// batch instead of poisoning it — the session guard refuses the whole
// executeAll, so one locked target used to skip every readable one too
function applySync(commands: Command[]): void {
  const readable = commands.filter(
    (command) => !('id' in command) || !getSession().unreadable.has(command.id),
  );
  if (readable.length) getSession().executeAll(readable);
}

// a row linked or unlinked through a two-way relation is linked or unlinked on the other side too
function syncBackRelations(prior: WorkspaceState, commands: Command[]): void {
  const ids = commands.flatMap((command) =>
    command.type === 'page.setProperties' ||
    command.type === 'page.setFields' ||
    command.type === 'page.create'
      ? [command.id]
      : // wave33: a duplicated row carries its relation values with it,
        // so the other side learns the copy's name the way a created
        // row's links already reach it
        command.type === 'page.duplicate'
        ? [command.newId]
        : [],
  );
  // wave34: an inserted row (import, backup restore) arrives with its
  // relation values the same way — except a trashed one, which stays
  // unlinked until restored (wave35 reconciles it then). A property
  // write on a trashed row is the opposite: it is a deliberate edit,
  // so the other side follows it into the trash and back out
  const inserted = commands.flatMap((command) =>
    command.type === 'pages.insert' ? command.pages.map((page) => page.id) : [],
  );
  if (!ids.length && !inserted.length) return;
  const updates = backRelationUpdates(prior, getState(), [...ids, ...inserted], {
    trashedRows: new Set(ids),
  });
  if (!updates.length) return;
  const now = Date.now();
  applySync(updates.map(({ id, values }) => ({ type: 'page.setProperties', id, values, now })));
}

// wave35: a row arriving under a title relation values already name
// dangling — restored, created, renamed to it, moved into the
// database, inserted, duplicated — gets the back entries those
// values imply, add-only; runs last so it sees the final titles
function syncReconcile(commands: Command[]): void {
  const ids = commands.flatMap((command) =>
    command.type === 'page.restore' ||
    command.type === 'page.create' ||
    command.type === 'page.rename' ||
    command.type === 'page.move'
      ? [command.id]
      : command.type === 'page.duplicate'
        ? [command.newId]
        : command.type === 'pages.insert'
          ? command.pages.map((page) => page.id)
          : [],
  );
  if (!ids.length) return;
  const updates = reconcileBackRelations(getState(), ids);
  if (!updates.length) return;
  const now = Date.now();
  applySync(updates.map(({ id, values }) => ({ type: 'page.setProperties', id, values, now })));
}

// wave30: relation values name their target row by title, so a rename
// rewrites the values naming it or they dangle. these changes go
// straight to the session, so they don't set off the same again
function syncRelationRenames(prior: WorkspaceState, commands: Command[]): void {
  const ids = commands.flatMap((command) => (command.type === 'page.rename' ? [command.id] : []));
  if (!ids.length) return;
  const updates = relationRenameUpdates(prior, getState(), ids);
  if (!updates.length) return;
  const now = Date.now();
  applySync(updates.map(({ id, values }) => ({ type: 'page.setProperties', id, values, now })));
}

// wave31: unresolved [[links]] and the templateFor/repeat-into extra
// values name their page by title, so a rename rewrites them or they
// dangle. these changes go straight to the session, so they don't set
// off the same again
function syncWikiRenames(prior: WorkspaceState, commands: Command[]): void {
  const ids = commands.flatMap((command) => (command.type === 'page.rename' ? [command.id] : []));
  if (!ids.length) return;
  const updates = wikiRenameUpdates(prior, getState(), ids);
  if (!updates.docs.length && !updates.extras.length) return;
  const now = Date.now();
  applySync([
    ...updates.docs.map(({ id, doc }) => ({ type: 'page.setDoc' as const, id, doc, now })),
    ...updates.extras.map(({ id, extra }) => ({ type: 'page.setFields' as const, id, extra, now })),
  ]);
}

// wave32: repeat-into names its page by title path, so a move rewrites
// it or the basename fallback can land on a same-named page. runs after
// the rename sync so a batch rename+move builds on the rename rewrite;
// straight to the session, so it doesn't set off the same again
function syncWikiMoves(prior: WorkspaceState, commands: Command[]): void {
  const ids = commands.flatMap((command) => (command.type === 'page.move' ? [command.id] : []));
  if (!ids.length) return;
  const updates = wikiMoveUpdates(prior, getState(), ids);
  if (!updates.extras.length) return;
  const now = Date.now();
  applySync(updates.extras.map(({ id, extra }) => ({ type: 'page.setFields' as const, id, extra, now })));
}

// rows whose properties a command changed set off their database's automations, which set others
function runAutomations(prior: WorkspaceState, next: WorkspaceState, commands: Command[]): void {
  const ids = new Set<PageId>();
  for (const command of commands)
    if (
      command.type === 'page.setProperties' ||
      command.type === 'page.setFields' ||
      command.type === 'page.create'
    )
      ids.add(command.id);
  const today = dateKey(new Date());
  for (const id of ids) {
    const row = next.pages[id];
    const database = row?.parentId ? next.pages[row.parentId]?.database : undefined;
    if (!row || !database?.automations?.length) continue;
    const compute = (formula: string) =>
      formulaResult(row, { id: '__automation', name: '', type: 'formula', options: [], formula }, database)
        .value;
    const values = automationValues(
      database,
      prior.pages[id]?.properties ?? {},
      row.properties,
      today,
      compute,
    );
    if (Object.keys(values).length)
      getSession().execute({ type: 'page.setProperties', id, values, now: Date.now() });
  }
}

// property values and types live outside a page's text, so the editor's undo never sees them. ctrl+z away
// from the text steps back through them here, a type change and the values it converted as one step
const PROPERTY_COMMANDS = new Set<Command['type']>(['database.set', 'page.setProperties', 'page.setFields']);
const MAX_PROPERTY_STEPS = 100;
type Snapshot = Array<{
  id: PageId;
  database: PageMeta['database'];
  properties: PageMeta['properties'];
  extra: PageMeta['extra'];
}>;
let undoStack: Array<{ before: Snapshot; after: Snapshot }> = [];
let redoStack: Array<{ before: Snapshot; after: Snapshot }> = [];
let replaying = false;
let recorded = 0;

function snapshot(ids: PageId[]): Snapshot {
  const pages = getState().pages;
  return ids.flatMap((id) => {
    const page = pages[id];
    return page ? [{ id, database: page.database, properties: page.properties, extra: page.extra }] : [];
  });
}

function propertySnapshots(commands: Command[]): Snapshot | null {
  if (replaying || !session) return null;
  const ids = commands
    .filter((command) => PROPERTY_COMMANDS.has(command.type))
    .map((command) => ('id' in command ? command.id : null));
  return ids.length > 0 ? snapshot([...new Set(ids.filter((id): id is PageId => id !== null))]) : null;
}

function recordProperties(before: Snapshot): void {
  const after = snapshot(before.map((page) => page.id));
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  undoStack = [...undoStack, { before, after }].slice(-MAX_PROPERTY_STEPS);
  redoStack = [];
  recorded += 1;
}

// how many property changes have been recorded, so a field can tell whether its own change was one
export function propertyChangeCount(): number {
  return recorded;
}

export function clearPropertyHistory(): void {
  undoStack = [];
  redoStack = [];
}

// puts the properties back as they were before the last change, false when there is nothing to undo
export function stepProperties(direction: 'undo' | 'redo'): boolean {
  const [from, to] = direction === 'undo' ? [undoStack, redoStack] : [redoStack, undoStack];
  const step = from.pop();
  if (!step) return false;
  const target = direction === 'undo' ? step.before : step.after;
  const pages = getState().pages;
  const commands: Command[] = target.flatMap(({ id, database, properties, extra }): Command[] => {
    const page = pages[id];
    if (!page) return [];
    const now = Date.now();
    return [
      ...(page.kind === 'database' && database ? [{ type: 'database.set' as const, id, database, now }] : []),
      { type: 'page.setFields' as const, id, properties, extra, now },
    ];
  });
  const prior = getState();
  replaying = true;
  try {
    const result = getSession().executeAll(commands);
    if (!result.ok) {
      toast(result.error, { tone: 'error' });
      return true;
    }
  } finally {
    replaying = false;
  }
  // wave34: replaying property values is a property write like any
  // other, so a relation link it restores or removes reaches the
  // other side instead of leaving it stale
  syncBackRelations(prior, commands);
  to.push(step);
  return true;
}

export function useWorkspace(): WorkspaceState {
  const current = getSession();
  return useSyncExternalStore(current.subscribe, current.getState);
}

export function useSaveStatus(): SaveStatus {
  const queue = getSession().queue;
  return useSyncExternalStore(
    (listener) => queue.subscribe(listener),
    () => queue.status,
  );
}
