// every workspace change goes through here, pure and never throwing
import { validateDoc } from './doc';
import { MANAGED_KEYS, normalizeExtra, normalizeTag } from './vault/frontmatter';
import { normalizeDatabase } from './migrations';
import { emptyDoc, MAX_ICON_LENGTH, MAX_TITLE_LENGTH, newPageMeta, PAGE_KINDS, validCover } from './model';
import type { DatabaseDef, DocNode, PageId, PageKind, PageMeta, PropValue, WorkspaceState } from './model';
import { errorMessage, fail, ok } from './result';
import type { Result } from './result';
import { setTaskChecked } from './tasks';
import { childrenOf, descendantsOf, isDescendantOf, isEffectivelyTrashed, livePages } from './tree';

export type Command =
  | {
      type: 'page.create';
      id: PageId;
      parentId: PageId | null;
      now: number;
      title?: string;
      icon?: string | null;
      kind?: PageKind;
      dailyDate?: string | null;
      doc?: DocNode;
      index?: number;
      tags?: string[];
      properties?: Record<string, PropValue>;
      database?: DatabaseDef | null;
    }
  | { type: 'page.rename'; id: PageId; title: string; now: number }
  | { type: 'page.setIcon'; id: PageId; icon: string | null; now: number }
  | { type: 'page.move'; id: PageId; parentId: PageId | null; index?: number }
  | { type: 'page.duplicate'; id: PageId; newId: PageId; now: number }
  | { type: 'page.setDoc'; id: PageId; doc: DocNode; now: number }
  | { type: 'page.setFavorite'; id: PageId; favorite: boolean }
  // now archives the page, null brings it back to the sidebar
  | { type: 'page.setArchived'; id: PageId; now: number | null }
  | { type: 'page.setHideTasks'; id: PageId; hide: boolean }
  | { type: 'page.markOpened'; id: PageId; now: number }
  | { type: 'page.trash'; id: PageId; now: number }
  | { type: 'page.restore'; id: PageId }
  | { type: 'page.deleteForever'; id: PageId }
  | { type: 'trash.empty' }
  | { type: 'task.setChecked'; pageId: PageId; index: number; checked: boolean; now: number }
  | { type: 'page.setTags'; id: PageId; tags: string[]; now: number }
  | { type: 'page.setCover'; id: PageId; cover: string | null; now: number }
  | { type: 'page.setEncrypted'; id: PageId; encrypted: boolean; now: number }
  | { type: 'page.setKind'; id: PageId; kind: PageKind; now: number }
  // merges values into a database row, null clears a value
  | { type: 'page.setProperties'; id: PageId; values: Record<string, PropValue>; now: number }
  // replaces a page's database values, its other frontmatter, or both
  | {
      type: 'page.setFields';
      id: PageId;
      properties?: Record<string, PropValue>;
      extra?: Record<string, unknown>;
      now: number;
    }
  | { type: 'database.set'; id: PageId; database: DatabaseDef; now: number }
  | { type: 'pages.insert'; pages: PageMeta[]; docs: Record<PageId, DocNode> };

// records touched by a command, storage writes exactly these
export interface Changes {
  pages: Set<PageId>;
  docs: Set<PageId>;
  removed: Set<PageId>;
}

export interface Applied {
  state: WorkspaceState;
  changes: Changes;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED_ID = /^(?:__proto__|constructor|prototype)$/;
const usableId = (id: string) => ID_PATTERN.test(id) && !RESERVED_ID.test(id);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function emptyChanges(): Changes {
  return { pages: new Set(), docs: new Set(), removed: new Set() };
}

export function applyCommand(state: WorkspaceState, command: Command): Result<Applied> {
  try {
    return dispatch(state, command);
  } catch (error) {
    return fail(`Unexpected error in ${describe(command)}: ${errorMessage(error)}`);
  }
}

function describe(command: unknown): string {
  return typeof command === 'object' && command !== null && 'type' in command
    ? String((command as { type: unknown }).type)
    : 'command';
}

function dispatch(state: WorkspaceState, command: Command): Result<Applied> {
  switch (command.type) {
    case 'page.create':
      return createPage(state, command);
    case 'page.rename': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const title = normalizeTitle(command.title);
      if (title === page.value.title) return unchanged(state);
      return updatePage(state, clearSynthetic({ ...page.value, title, updatedAt: command.now }));
    }
    case 'page.setIcon': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const icon = normalizeIcon(command.icon);
      if (!icon.ok) return icon;
      return updatePage(state, { ...clearSynthetic(page.value), icon: icon.value, updatedAt: command.now });
    }
    case 'page.move':
      return movePage(state, command.id, command.parentId, command.index);
    case 'page.duplicate':
      return duplicatePage(state, command);
    case 'page.setDoc': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const doc = validateDoc(command.doc);
      if (!doc.ok) return doc;
      const changed = JSON.stringify(state.docs[command.id] ?? null) !== JSON.stringify(doc.value);
      const edited = changed ? clearSynthetic(page.value) : page.value;
      const next = withChanges(state, { pages: [{ ...edited, updatedAt: command.now }] });
      return setDocs(next, { [command.id]: doc.value });
    }
    case 'page.setFavorite': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (page.value.favorite === command.favorite) return unchanged(state);
      return updatePage(state, { ...page.value, favorite: command.favorite === true });
    }
    case 'page.setArchived': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if ((page.value.archivedAt === null) === (command.now === null)) return unchanged(state);
      return updatePage(state, { ...page.value, archivedAt: command.now });
    }
    case 'page.setHideTasks': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (page.value.hideTasks === command.hide) return unchanged(state);
      return updatePage(state, { ...page.value, hideTasks: command.hide === true });
    }
    case 'page.markOpened': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      return updatePage(state, { ...page.value, lastOpenedAt: command.now });
    }
    case 'page.trash': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (page.value.trashedAt !== null) return unchanged(state);
      return updatePage(state, { ...page.value, trashedAt: command.now });
    }
    case 'page.restore':
      return restorePage(state, command.id);
    case 'page.deleteForever': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (!isEffectivelyTrashed(state.pages, command.id)) {
        return fail('Only pages in the trash can be deleted permanently.');
      }
      return removePages(state, [command.id, ...descendantsOf(state.pages, command.id).map((p) => p.id)]);
    }
    case 'trash.empty': {
      const live = new Set(livePages(state.pages).map((page) => page.id));
      return removePages(
        state,
        Object.keys(state.pages).filter((id) => !live.has(id)),
      );
    }
    case 'task.setChecked': {
      const page = requirePage(state, command.pageId);
      if (!page.ok) return page;
      const doc = state.docs[command.pageId];
      const next = doc ? setTaskChecked(doc, command.index, command.checked === true) : null;
      if (!next) return fail('That checklist item no longer exists.');
      const withPage = withChanges(state, {
        pages: [{ ...clearSynthetic(page.value), updatedAt: command.now }],
      });
      return setDocs(withPage, { [command.pageId]: next });
    }
    case 'pages.insert':
      return insertPages(state, command.pages, command.docs);
    case 'page.setTags': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const tags = normalizeTags(command.tags);
      if (tags.join('\n') === page.value.tags.join('\n')) return unchanged(state);
      return updatePage(state, { ...clearSynthetic(page.value), tags, updatedAt: command.now });
    }
    case 'page.setCover': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const cover = command.cover === null ? null : validCover(command.cover);
      if (command.cover !== null && cover === null) return fail('Invalid cover.');
      if (cover === page.value.cover) return unchanged(state);
      return updatePage(state, { ...clearSynthetic(page.value), cover, updatedAt: command.now });
    }
    case 'page.setEncrypted': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (page.value.kind !== 'page') return fail('Only ordinary pages can be encrypted.');
      if (page.value.encrypted === command.encrypted) return unchanged(state);
      return updatePage(state, {
        ...page.value,
        encrypted: command.encrypted === true,
        updatedAt: command.now,
      });
    }
    case 'page.setKind': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (!PAGE_KINDS.includes(command.kind)) return fail('Unknown page kind.');
      if (page.value.kind === command.kind) return unchanged(state);
      const database =
        command.kind === 'database' ? (page.value.database ?? { properties: [], views: [] }) : null;
      return updatePage(state, {
        ...clearSynthetic(page.value),
        kind: command.kind,
        database,
        updatedAt: command.now,
      });
    }
    case 'page.setProperties': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const properties = { ...page.value.properties };
      for (const [key, value] of Object.entries(command.values ?? {})) {
        if (!usableId(key)) return fail('Invalid property.');
        if (value === null || value === '' || (Array.isArray(value) && value.length === 0))
          delete properties[key];
        else if (validValue(value)) properties[key] = value;
        else return fail('Invalid property value.');
      }
      const changed = JSON.stringify(properties) !== JSON.stringify(page.value.properties);
      const edited = changed ? clearSynthetic({ ...page.value, properties }) : { ...page.value, properties };
      return updatePage(state, { ...edited, updatedAt: command.now });
    }
    case 'page.setFields': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      const next = { ...page.value, updatedAt: command.now };
      if (command.properties !== undefined) {
        const properties: Record<string, PropValue> = {};
        for (const [key, value] of Object.entries(command.properties ?? {})) {
          if (!usableId(key)) return fail('Invalid property.');
          if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
          if (!validValue(value)) return fail('Invalid property value.');
          properties[key] = value;
        }
        next.properties = properties;
      }
      if (command.extra !== undefined) {
        next.extra = normalizeExtra(command.extra);
        // wave17: values the caller passed through unchanged from the
        // page itself ride verbatim — normalize caps (key count, list
        // length, nesting) must not delete frontmatter the vault file
        // already had when an unrelated property is edited. New or
        // changed values still go through normalize, and a key the
        // caller omitted stays deleted.
        for (const [key, value] of Object.entries(command.extra ?? {})) {
          if (MANAGED_KEYS.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype')
            continue;
          if (!Object.hasOwn(page.value.extra, key)) continue;
          if (JSON.stringify(value) !== JSON.stringify(page.value.extra[key])) continue;
          if (JSON.stringify(next.extra[key]) !== JSON.stringify(value)) next.extra[key] = value;
        }
      }
      // properties-only field edit is a content edit (B-13); an explicit
      // extra replacement is the caller stating the frontmatter as-is
      const fieldsChanged =
        (command.properties !== undefined &&
          JSON.stringify(next.properties) !== JSON.stringify(page.value.properties)) ||
        (command.extra !== undefined && JSON.stringify(next.extra) !== JSON.stringify(page.value.extra));
      return updatePage(state, fieldsChanged ? clearSynthetic(next) : next);
    }
    case 'database.set': {
      const page = requirePage(state, command.id);
      if (!page.ok) return page;
      if (page.value.kind !== 'database') return fail('That page is not a database.');
      const database = normalizeDatabase(command.database);
      if (!database) return fail('Invalid database.');
      return updatePage(state, { ...clearSynthetic(page.value), database, updatedAt: command.now });
    }
    default: {
      const unknown: never = command;
      return fail(`Unknown command: ${describe(unknown)}`);
    }
  }
}

function createPage(
  state: WorkspaceState,
  command: Extract<Command, { type: 'page.create' }>,
): Result<Applied> {
  if (!usableId(command.id)) return fail('Invalid page id.');
  if (state.pages[command.id]) return fail('A page with this id already exists.');
  const parent = checkParent(state, command.parentId);
  if (!parent.ok) return parent;
  const icon = normalizeIcon(command.icon ?? null);
  if (!icon.ok) return icon;
  if (command.dailyDate != null && !DATE_PATTERN.test(command.dailyDate)) return fail('Invalid daily date.');
  const doc = validateDoc(command.doc ?? emptyDoc());
  if (!doc.ok) return doc;
  const kind = command.kind && PAGE_KINDS.includes(command.kind) ? command.kind : 'page';
  const page = newPageMeta({
    id: command.id,
    parentId: command.parentId,
    title: normalizeTitle(command.title ?? ''),
    icon: icon.value,
    kind,
    createdAt: command.now,
    dailyDate: command.dailyDate ?? null,
    tags: normalizeTags(command.tags ?? []),
    properties: { ...(command.properties ?? {}) },
    database:
      kind === 'database' ? (normalizeDatabase(command.database) ?? { properties: [], views: [] }) : null,
  });
  const siblings = childrenOf(state.pages, command.parentId);
  const placed = placeAmong(siblings, page, command.index);
  return setDocs(withChanges(state, { pages: placed }), { [page.id]: doc.value });
}

function movePage(
  state: WorkspaceState,
  id: PageId,
  parentId: PageId | null,
  index: number | undefined,
): Result<Applied> {
  const page = requirePage(state, id);
  if (!page.ok) return page;
  if (parentId === id) return fail('A page cannot be moved inside itself.');
  const parent = checkParent(state, parentId);
  if (!parent.ok) return parent;
  if (parentId !== null && isDescendantOf(state.pages, parentId, id)) {
    return fail('A page cannot be moved inside one of its own subpages.');
  }
  const siblings = childrenOf(state.pages, parentId).filter((sibling) => sibling.id !== id);
  return ok(withChanges(state, { pages: placeAmong(siblings, { ...page.value, parentId }, index) }));
}

function duplicatePage(
  state: WorkspaceState,
  command: Extract<Command, { type: 'page.duplicate' }>,
): Result<Applied> {
  const page = requirePage(state, command.id);
  if (!page.ok) return page;
  if (!usableId(command.newId) || state.pages[command.newId]) return fail('Invalid id for the copy.');
  const source = page.value;
  const siblings = childrenOf(state.pages, source.parentId);
  const copy: PageMeta = {
    ...source,
    id: command.newId,
    title: normalizeTitle(source.title ? `${source.title} (copy)` : ''),
    // wave33: a canvas copy stays a canvas — as a text page its canvas
    // doc is the shape every other path refuses, and the vault would
    // write it as markdown and drop the cards. Other kinds duplicate
    // as plain pages (journal/templates are singletons, a database's
    // rows are children and do not come along), so no schema rides
    // along on a page either. An archived copy comes back visible,
    // like the cleared favourite and dailyDate.
    kind: source.kind === 'canvas' ? 'canvas' : 'page',
    database: null,
    dailyDate: null,
    favorite: false,
    archivedAt: null,
    createdAt: command.now,
    updatedAt: command.now,
    lastOpenedAt: null,
    trashedAt: null,
  };
  const index = siblings.findIndex((sibling) => sibling.id === source.id) + 1;
  const doc = state.docs[source.id] ?? emptyDoc();
  return setDocs(withChanges(state, { pages: placeAmong(siblings, copy, index) }), {
    [copy.id]: JSON.parse(JSON.stringify(doc)) as DocNode,
  });
}

function restorePage(state: WorkspaceState, id: PageId): Result<Applied> {
  const page = requirePage(state, id);
  if (!page.ok) return page;
  const restored: PageMeta = { ...page.value, trashedAt: null };
  // a parent that is gone or still trashed sends the page to the top level
  if (restored.parentId !== null && isEffectivelyTrashed(state.pages, restored.parentId)) {
    restored.parentId = null;
  }
  const siblings = childrenOf(state.pages, restored.parentId).filter((sibling) => sibling.id !== id);
  return ok(withChanges(state, { pages: placeAmong(siblings, restored, undefined) }));
}

/**
 * Demo-closure policy 1 (2026-12-20): an imported page's self-declared
 * low classification (L0-L2 in extra/properties/tags) is a claim by
 * whoever produced the file, not a verdict. Quarantine it to L3 on
 * insert — the single choke point for single-file/zip/backup imports —
 * keeping the claim in a non-authoritative key so the user can
 * explicitly downgrade later (Shell action + disclosure line).
 * Self-declared L3 / unparseable (already fail-closed L3) untouched.
 *
 * Slice 1 (2026-12-21 audit P0-1/P1-1): the same rule covers the two
 * stronger stamps this function used to pass through. A self-declared
 * `synthetic: true` decided the whole vault's synthetic eligibility,
 * so a forged file in an all-synthetic demo/judge vault read L2 and
 * could leave via the cloud rail; it is stripped on insert (a
 * non-release value like `synthetic: false` is kept). A pre-existing
 * `importedClassificationClaim` is likewise file-authored — it raised
 * the downgrade banner for a page never quarantined — so it is
 * cleared first and only a real quarantine below writes a new one.
 */
function quarantineImportedClassification(page: PageMeta): PageMeta {
  const isReleaseStamp = (key: string, value: unknown): boolean => {
    const name = key.toLowerCase();
    if (name === 'importedclassificationclaim') return true;
    return (
      name === 'synthetic' &&
      (value === true || String(value ?? '').trim().toLowerCase() === 'true')
    );
  };
  const stripStamps = <T extends Record<string, unknown>>(bag: T | undefined): T | undefined => {
    if (!bag || !Object.entries(bag).some(([key, value]) => isReleaseStamp(key, value)))
      return bag;
    return Object.fromEntries(
      Object.entries(bag).filter(([key, value]) => !isReleaseStamp(key, value)),
    ) as T;
  };
  const strippedExtra = stripStamps(page.extra);
  const strippedProperties = stripStamps(page.properties);
  if (strippedExtra !== page.extra || strippedProperties !== page.properties) {
    page = {
      ...page,
      ...(strippedExtra !== undefined ? { extra: strippedExtra } : {}),
      ...(strippedProperties !== undefined ? { properties: strippedProperties } : {}),
    };
  }
  const rank: Record<string, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
  let highest: string | null = null;
  let failClosed = false;
  const consider = (raw: unknown) => {
    const value = String(raw ?? '').trim().toUpperCase();
    if (!value) return;
    if (!(value in rank)) failClosed = true;
    else if (highest === null || rank[value]! > rank[highest]!) highest = value;
  };
  for (const bag of [page.extra, page.properties]) {
    for (const [key, value] of Object.entries(bag ?? {})) {
      if (key.toLowerCase() !== 'classification') continue;
      for (const v of Array.isArray(value) ? value : [value]) consider(v);
    }
  }
  for (const tag of page.tags ?? []) {
    const t = tag.trim().toLowerCase().replace(/^#/, '');
    if (/^l[0-3]$/.test(t)) consider(t.toUpperCase());
  }
  if (failClosed || highest === null || highest === 'L3') return page;
  const rewrite = <T extends Record<string, unknown>>(bag: T | undefined): T => {
    const out: Record<string, unknown> = { ...(bag ?? {}) };
    for (const key of Object.keys(out)) {
      if (key.toLowerCase() === 'classification') out[key] = 'L3';
    }
    return out as T;
  };
  const extra = rewrite(page.extra);
  extra.classification = 'L3';
  extra.importedClassificationClaim = highest;
  return {
    ...page,
    extra,
    properties: rewrite(page.properties),
    tags: (page.tags ?? []).filter((tag) => !/^#?l[0-2]$/i.test(tag.trim())),
  };
}

const LEVEL_RANK: Record<string, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

/** explicit stamp level as a rank; unmarked/unparseable fail closed at L3 */
function stampRank(page: PageMeta): number {
  let best: number | null = null;
  const consider = (raw: unknown) => {
    const value = String(raw ?? '').trim().toUpperCase();
    if (!value) return;
    const rank = value in LEVEL_RANK ? LEVEL_RANK[value]! : 3;
    if (best === null || rank > best) best = rank;
  };
  for (const bag of [page.extra, page.properties])
    for (const [key, value] of Object.entries(bag ?? {})) {
      if (key.toLowerCase() !== 'classification') continue;
      for (const item of Array.isArray(value) ? value : [value]) consider(item);
    }
  for (const tag of page.tags ?? []) {
    const t = tag.trim().toLowerCase().replace(/^#/, '');
    if (/^l[0-3]$/.test(t)) consider(t.toUpperCase());
  }
  return best ?? 3;
}

function syntheticClaimed(page: PageMeta): boolean {
  return [page.extra, page.properties].some((bag) =>
    Object.entries(bag ?? {}).some(
      ([key, value]) =>
        key.toLowerCase() === 'synthetic' &&
        (value === true || String(value ?? '').trim().toLowerCase() === 'true'),
    ),
  );
}

function claimOf(page: PageMeta): string | null {
  for (const [key, value] of Object.entries(page.extra ?? {}))
    if (key.toLowerCase() === 'importedclassificationclaim')
      return typeof value === 'string' ? value : '';
  return null;
}

/**
 * S2 (0212+0152+0222): an external rewrite (sync, another editor) is
 * not a trusted downgrade channel. A page arriving mid-session is
 * quarantined exactly like an import; a known page whose stamps move
 * down (frontmatter-only included — doc/title unchanged), gain a
 * synthetic flag, gain/change a quarantine claim, or come back as
 * plaintext where ciphertext was, is quarantined/stripped the same
 * way. Upgrades and same-level rewrites apply untouched, and the
 * user's explicit banner downgrade remains the only release.
 */
export function guardExternalStamps(before: PageMeta | undefined, page: PageMeta): PageMeta {
  if (!before || (before.encrypted && !page.encrypted))
    return quarantineImportedClassification(page);
  let out = page;
  const stripKeys = (names: string[]) => {
    const drop = <T extends Record<string, unknown>>(bag: T | undefined): T =>
      Object.fromEntries(
        Object.entries(bag ?? {}).filter(([key]) => !names.includes(key.toLowerCase())),
      ) as T;
    out = { ...out, extra: drop(out.extra), properties: drop(out.properties) };
  };
  if (!syntheticClaimed(before) && syntheticClaimed(out)) stripKeys(['synthetic']);
  if (claimOf(out) !== claimOf(before)) stripKeys(['importedclassificationclaim']);
  if (stampRank(out) < stampRank(before)) out = quarantineImportedClassification(out);
  return out;
}

function insertPages(
  state: WorkspaceState,
  pages: PageMeta[],
  docs: Record<PageId, DocNode>,
): Result<Applied> {
  if (!Array.isArray(pages) || pages.length === 0) return fail('Nothing to insert.');
  const incoming = new Map<PageId, PageMeta>();
  for (const page of pages) {
    if (!usableId(page.id)) return fail('Invalid page id in import.');
    if (state.pages[page.id] || incoming.has(page.id)) return fail(`Duplicate page id: ${page.id}`);
    incoming.set(page.id, quarantineImportedClassification({ ...page, title: normalizeTitle(page.title) }));
  }
  const combined = { ...state.pages, ...Object.fromEntries(incoming) };
  for (const page of incoming.values()) {
    if (page.parentId !== null && !combined[page.parentId])
      return fail('Imported page has a missing parent.');
    if (page.parentId !== null && isDescendantOf(combined, page.parentId, page.id)) {
      return fail('Imported pages contain a cycle.');
    }
    // patrol definite 9: importing under a page that already sits in
    // the trash or is encrypted would hide the import or leave
    // plaintext under an encrypted parent. A parent arriving in the
    // same batch (backup restore tree) keeps its own state.
    if (page.parentId !== null && !incoming.has(page.parentId)) {
      const parent = state.pages[page.parentId];
      if (parent?.encrypted) return fail('Pages cannot be imported under an encrypted page.');
      if (parent && isEffectivelyTrashed(state.pages, page.parentId))
        return fail('Pages cannot be imported into the trash.');
    }
  }
  const validDocs: Record<PageId, DocNode> = {};
  for (const id of incoming.keys()) {
    const doc = validateDoc(docs[id] ?? emptyDoc());
    if (!doc.ok) return fail(`Page ${id}: ${doc.error}`);
    validDocs[id] = doc.value;
  }
  return setDocs(withChanges(state, { pages: [...incoming.values()] }), validDocs);
}

function removePages(state: WorkspaceState, ids: PageId[]): Result<Applied> {
  if (ids.length === 0) return unchanged(state);
  const pages = { ...state.pages };
  const docs = { ...state.docs };
  const changes = emptyChanges();
  for (const id of ids) {
    delete pages[id];
    delete docs[id];
    changes.removed.add(id);
  }
  return ok({ state: { pages, docs }, changes });
}

// inserts the page at index and renumbers only the siblings that moved
function placeAmong(siblings: PageMeta[], page: PageMeta, index: number | undefined): PageMeta[] {
  const list = [...siblings];
  const at =
    index === undefined || !Number.isFinite(index) ? list.length : clamp(Math.floor(index), 0, list.length);
  list.splice(at, 0, page);
  const updated: PageMeta[] = [];
  list.forEach((item, position) => {
    if (item === page) updated.push({ ...page, order: position });
    else if (item.order !== position) updated.push({ ...item, order: position });
  });
  return updated;
}

function checkParent(state: WorkspaceState, parentId: PageId | null): Result<null> {
  if (parentId === null) return ok(null);
  if (!state.pages[parentId]) return fail('The parent page does not exist.');
  if (isEffectivelyTrashed(state.pages, parentId))
    return fail('Pages cannot be added inside a page in the trash.');
  return ok(null);
}

function requirePage(state: WorkspaceState, id: PageId): Result<PageMeta> {
  const page = typeof id === 'string' ? state.pages[id] : undefined;
  return page ? ok(page) : fail('That page no longer exists.');
}

/**
 * B-13: a synthetic seed page that gets edited is no longer synthetic
 * material — pasted real text must not ride out under the seed's
 * synthetic + classification stamp. Content edits (doc, title,
 * properties) therefore clear both markings, in extra and in
 * properties, so the page falls back to unmarked L3 and the vault
 * stops being synthetic until reset/reseed. Pages that never claimed
 * synthetic keep an explicit classification untouched. A no-op doc
 * save (editor round-trip) is not an edit and keeps the marking.
 */
export function clearSynthetic(page: PageMeta): PageMeta {
  // wave6: clear the same signal surface explicitLevel reads —
  // case-variant keys in extra/properties and l0-l3 tags — or an
  // edited page keeps an explicit low level under a variant spelling
  const claimed = Object.entries(page.extra).some(
    ([k, v]) =>
      k.toLowerCase() === 'synthetic' &&
      String(v ?? '')
        .trim()
        .toLowerCase() === 'true',
  );
  if (!claimed) return page;
  const drop = (bag: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(bag).filter(([k]) => !['synthetic', 'classification'].includes(k.toLowerCase())),
    );
  return {
    ...page,
    extra: drop(page.extra),
    properties: drop(page.properties) as PageMeta['properties'],
    tags: page.tags.filter((t) => !/^l[0-3]$/i.test(t.trim())),
  };
}

function updatePage(state: WorkspaceState, page: PageMeta): Result<Applied> {
  return ok(withChanges(state, { pages: [page] }));
}

function unchanged(state: WorkspaceState): Result<Applied> {
  return ok({ state, changes: emptyChanges() });
}

function withChanges(state: WorkspaceState, update: { pages: PageMeta[] }): Applied {
  const pages = { ...state.pages };
  const changes = emptyChanges();
  for (const page of update.pages) {
    pages[page.id] = page;
    changes.pages.add(page.id);
  }
  return { state: { pages, docs: state.docs }, changes };
}

function setDocs(applied: Applied, docs: Record<PageId, DocNode>): Result<Applied> {
  const next = { ...applied.state.docs, ...docs };
  for (const id of Object.keys(docs)) applied.changes.docs.add(id);
  return ok({ state: { pages: applied.state.pages, docs: next }, changes: applied.changes });
}

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const result = tags
    .map((tag) => (typeof tag === 'string' ? normalizeTag(tag) : null))
    .filter((tag): tag is string => tag !== null);
  // wave19: no count cap — readTags and migrations keep every tag a
  // file has, so slicing here silently dropped the overflow on the
  // first tag edit and the next save persisted the loss
  return [...new Set(result)];
}

function validValue(value: unknown): value is PropValue {
  // wave19: no length caps — the read side (normalizeValue,
  // readProperty) keeps long text and wide arrays from a file, so
  // rejecting them here froze those values: editing one, or undo
  // replaying whole properties, failed outright
  if (typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function normalizeTitle(title: unknown): string {
  if (typeof title !== 'string') return '';
  return title.replace(/[\r\n\t]+/g, ' ').slice(0, MAX_TITLE_LENGTH);
}

function normalizeIcon(icon: unknown): Result<string | null> {
  if (icon === null || icon === undefined || icon === '') return ok(null);
  if (typeof icon !== 'string' || [...icon].length > MAX_ICON_LENGTH) return fail('Invalid page icon.');
  return ok(icon);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
