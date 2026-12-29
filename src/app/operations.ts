import { docToDocx } from '../core/docx';
import type { DocxPicture } from '../core/docx';
import { htmlFileToMarkdown } from './htmlImport';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { mathFonts, mathStyles, renderMathHtml, usesMath } from './mathExport';
import {
  dailyInsertIndex,
  dailyTitle,
  dateKey,
  findDailyNote,
  findJournal,
  JOURNAL_TITLE,
} from '../core/daily';
import { fileIdsInDoc, remapFileIds } from '../core/doc';
import { parseCsv, planArchiveImport, takeWithinBudget, unzipAll } from '../core/importer';
import type { ArchiveEntry } from '../core/importer';
import { canvasDoc, emptyCanvas } from '../core/canvas';
import type { Command } from '../core/commands';
import { defaultDatabase, mapPropertyFileIds, tableIntoDatabase } from '../core/database';
import { displayTitle } from '../core/model';
import type {
  FileId,
  FileMeta,
  PageId,
  PageKind,
  PageMeta,
  PropValue,
  Snapshot,
  WorkspaceState,
} from '../core/model';
// wave8: Morrow exports must not carry Whoop revision deletions; the
// revision parser is pure (core/model types only), so app can use it
import { finalDoc } from '../shell/trackchanges';
import { databaseFromSubpages, fieldsForMove, releaseRow } from '../core/properties';
import { buildSite, docToHtml, standalonePage } from '../core/site';
import {
  applyTemplate,
  dailyTemplate,
  fillTemplate,
  findTemplatesPage,
  hasPlaceholder,
  TEMPLATE_FOR,
  TEMPLATES_TITLE,
} from '../core/templates';
import { takeProperties, writeProperty } from '../core/vault/pageFile';
import {
  attachmentNames,
  backupFileIds,
  base64ToBytes,
  bytesToBase64,
  createBackup,
  exportTotalWithinBudget,
  fileIdsOfPages,
  fileUseIndex,
  MAX_EXPORT_TOTAL_BYTES,
  pageMarkdown,
  parseBackup,
  planBackupFiles,
  planMarkdownImport,
  planRestore,
  safeFileName,
  snapshotFileIds,
  unusedFileIds,
  workspaceMarkdownFiles,
} from '../core/portability';
import type { BackupFile } from '../core/portability';
import { childrenOf, descendantsOf, isEffectivelyTrashed, livePages, visibleTitleOf } from '../core/tree';
import { commitEditors } from './editor/commits';
import { storeFiles } from './platform/attachments';
import { desktop } from './platform/desktop';
import { newId, pickFiles, stamp } from './platform/files';
import { scrubPrintPageLinks } from './platform/printScrub';
import { recordedEgress, recordedImport, recordedSaveFile } from './platform/recordedSave';
import type { RecordedSaveDeps } from './platform/recordedSave';
import { getPreferences, setPreferences } from './platform/preferences';
import { navigate, openPage, parseRoute } from './router';
import type { Route } from './router';
import { getTabs } from './tabs';
import type { PaneId } from './tabs';
import { dateLocale, t, tp } from './i18n';
import { confirmAction, setUi, toast } from './ui';
import { getSession, getState, run, runAll } from './workspace';
import { noteFavorite } from './favoriteOrder';

export function expandPage(id: PageId | null): void {
  if (!id) return;
  const expanded = getPreferences().expanded;
  if (!expanded.includes(id)) setPreferences({ expanded: [...expanded, id] });
}

export function createPage(
  options: { parentId?: PageId | null; title?: string; index?: number; open?: boolean; kind?: PageKind } = {},
): PageId | null {
  const id = newId();
  const parentId = options.parentId ?? null;
  const kind = options.kind ?? 'page';
  const result = run({
    type: 'page.create',
    id,
    parentId,
    now: Date.now(),
    title: options.title ?? '',
    kind,
    ...(kind === 'database' ? { database: defaultDatabase(newId) } : {}),
    ...(kind === 'canvas' ? { doc: canvasDoc(emptyCanvas()) } : {}),
    ...(options.index !== undefined ? { index: options.index } : {}),
  });
  if (!result.ok) return null;
  expandPage(parentId);
  if (options.open !== false) {
    setUi({ focusTitle: id, mobileSidebar: false });
    openPage(id);
  }
  return id;
}

// moves a page under a new parent, carrying its values into or out of a database as frontmatter
export function movePage(id: PageId, parentId: PageId | null, index?: number): boolean {
  const now = Date.now();
  // wave43: page.move itself is allowed for an unreadable page (it
  // persists via the registry), but the field conversion rode in the
  // same runAll, so moving a locked page into/out of a database
  // failed whole — and a locked-in-session page's retained
  // frontmatter taught the destination columns/options. Skip the
  // conversion when the page or the destination cannot be read; the
  // frontmatter stays put and is adopted when the page is read
  // again (readFile takeProperties), the wave42 deferral rule
  const unreadable = getSession().unreadable;
  const plan =
    unreadable.has(id) || (parentId !== null && unreadable.has(parentId))
      ? null
      : fieldsForMove(getState().pages, id, parentId, newId);
  const commands: Command[] = [];
  if (plan?.database)
    commands.push({ type: 'database.set', id: plan.database.id, database: plan.database.database, now });
  if (plan)
    commands.push({
      type: 'page.setFields',
      id,
      properties: plan.fields.properties,
      extra: plan.fields.extra,
      now,
    });
  commands.push({ type: 'page.move', id, parentId, ...(index !== undefined ? { index } : {}) });
  return runAll(commands).ok;
}

// a page and its subpages become a database and its rows, their frontmatter turning into columns
export function turnIntoDatabase(id: PageId): void {
  const state = getState();
  const page = state.pages[id];
  if (!page || page.kind !== 'page' || page.encrypted || page.dailyDate) return;
  const now = Date.now();
  // wave43: a subpage that could not be read is left out of the
  // conversion instead of poisoning the batch — locked in-session
  // its retained frontmatter made the whole turn fail (and taught
  // columns/options), while locked at load, with no frontmatter,
  // the same turn succeeded. It keeps its frontmatter and is
  // adopted when it is read again, as in wave42
  const unreadable = getSession().unreadable;
  const pages = Object.fromEntries(
    Object.values(state.pages).map((entry) => [
      entry.id,
      unreadable.has(entry.id) ? { ...entry, properties: {}, extra: {} } : entry,
    ]),
  );
  const adopted = databaseFromSubpages(pages, id, newId, () => defaultDatabase(newId));
  const result = runAll([
    { type: 'page.setKind', id, kind: 'database', now },
    { type: 'database.set', id, database: adopted.database, now },
    ...adopted.rows.map((row): Command => ({
      type: 'page.setFields',
      id: row.id,
      properties: row.properties,
      extra: row.extra,
      now,
    })),
  ]);
  if (!result.ok) return;
  const rows = childrenOf(result.value.pages, id).length;
  const columns = adopted.database.properties.length;
  toast(
    rows
      ? t('toasts.turnedIntoDatabase', {
          rows: rows === 1 ? t('toasts.databaseRowSingle') : t('toasts.databaseRowPlural', { count: rows }),
          columns:
            columns === 1
              ? t('toasts.databasePropertySingle')
              : t('toasts.databasePropertyPlural', { count: columns }),
        })
      : t('toasts.turnedIntoDatabaseEmpty'),
  );
}

// a database becomes an ordinary page again, every row keeping its values as frontmatter
export function turnIntoPage(id: PageId): void {
  const state = getState();
  const page = state.pages[id];
  if (!page || page.kind !== 'database' || !page.database) return;
  const now = Date.now();
  const database = page.database;
  runAll([
    ...childrenOf(state.pages, id).map((row): Command => ({
      type: 'page.setFields',
      id: row.id,
      properties: {},
      extra: releaseRow(row, database),
      now,
    })),
    { type: 'page.setKind', id, kind: 'page', now },
  ]);
}

// today's daily note, made from the daily template when it does not exist yet
export function ensureToday(date = new Date()): PageId | null {
  const state = getState();
  const key = dateKey(date);
  const existing = findDailyNote(state, key);
  if (existing) {
    // a note still titled with its date as another language writes it takes the app's language
    const title = dailyTitle(date, dateLocale());
    const automatic = [undefined, 'en', 'es', 'pt', 'ru', ...(navigator.languages ?? [])].map((locale) =>
      dailyTitle(date, locale),
    );
    if (existing.title !== title && automatic.includes(existing.title))
      run({ type: 'page.rename', id: existing.id, title, now: Date.now() });
    return existing.id;
  }
  let journal = findJournal(state);
  const now = Date.now();
  if (!journal) {
    const journalId = newId();
    const created = run({
      type: 'page.create',
      id: journalId,
      parentId: null,
      now,
      title: JOURNAL_TITLE,
      kind: 'journal',
    });
    if (!created.ok) return null;
    journal = created.value.pages[journalId]!;
  }
  const id = newId();
  const siblings = childrenOf(getState().pages, journal.id);
  const title = dailyTitle(date, dateLocale());
  // wave44: a daily template that cannot be read contributes
  // nothing — locked in-session its retained fields would leak into
  // every new daily note, locked at load it silently made empty ones
  const found = dailyTemplate(getState());
  const template = found && !templateSourceRefused(found.id) ? found : null;
  const templateDoc = template ? getState().docs[template.id] : undefined;
  const result = run({
    type: 'page.create',
    id,
    parentId: journal.id,
    now,
    title,
    dailyDate: key,
    index: dailyInsertIndex(siblings, key),
    ...(template ? { tags: template.tags, icon: template.icon } : {}),
    ...(templateDoc ? { doc: applyTemplate(templateDoc, { title, date }) } : {}),
  });
  if (!result.ok) return null;
  if (template) carryTemplateFields(id, template.id, { title, date });
  expandPage(journal.id);
  return id;
}

export function openToday(date = new Date()): void {
  const id = ensureToday(date);
  if (!id) return;
  setUi({ mobileSidebar: false });
  openPage(id);
}

// a quick note from anywhere, added to the end of today's note with the time, a line starting [ ] becomes a task
export function captureToToday(text: string, date = new Date()): boolean {
  const clean = text.trim();
  if (!clean) return false;
  commitEditors();
  const id = ensureToday(date);
  if (!id) return false;
  const doc = getState().docs[id] ?? { type: 'doc', content: [] };
  const time = new Date().toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
  const blocks = clean.split(/\n{2,}/).map((part, index) => {
    const task = /^\[( |x)\]\s*/i.exec(part);
    const body = task ? part.slice(task[0].length) : part;
    const lines = body.split('\n').flatMap((line, i) => [
      ...(i > 0 ? [{ type: 'hardBreak' }] : []),
      // a web address on a line of its own, such as a shared link, can be clicked
      ...(line
        ? [
            /^https?:\/\/\S+$/.test(line.trim())
              ? { type: 'text', text: line.trim(), marks: [{ type: 'link', attrs: { href: line.trim() } }] }
              : { type: 'text', text: line },
          ]
        : []),
    ]);
    const content =
      index === 0 && !task
        ? [{ type: 'text', text: `${time} `, marks: [{ type: 'bold' }] }, ...lines]
        : lines;
    return task
      ? {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: task[1] !== ' ' },
              content: [{ type: 'paragraph', content }],
            },
          ],
        }
      : { type: 'paragraph', content };
  });
  const existing = (doc.content ?? []).filter(
    (node, _index, all) => !(all.length === 1 && node.type === 'paragraph' && !node.content?.length),
  );
  const result = run({
    type: 'page.setDoc',
    id,
    now: Date.now(),
    doc: { ...doc, content: [...existing, ...blocks] },
  });
  return result.ok;
}

// files shared from another app, such as a pdf, saved into the vault and added to the end of today's note,
// a picture shown as itself and anything else as an attachment
export async function captureFilesToToday(files: File[]): Promise<number> {
  commitEditors();
  const id = ensureToday();
  if (!id) return 0;
  const stored = await storeFiles(files, id);
  if (!stored.length) return 0;
  const doc = getState().docs[id] ?? { type: 'doc', content: [] };
  const blocks = stored.map((file) =>
    file.type.startsWith('image/')
      ? { type: 'image', attrs: { fileId: file.id, alt: file.name } }
      : { type: 'fileAttachment', attrs: { fileId: file.id, name: file.name, size: file.size } },
  );
  const existing = (doc.content ?? []).filter(
    (node, _index, all) => !(all.length === 1 && node.type === 'paragraph' && !node.content?.length),
  );
  const result = run({
    type: 'page.setDoc',
    id,
    now: Date.now(),
    doc: { ...doc, content: [...existing, ...blocks] },
  });
  if (!result.ok) {
    // NO-GO 4 / Astra R5: never leave the just-stored files orphaned
    // or silent — the original error stays, and a cleanup failure is
    // appended with the paths that remain
    let cleanupNote = '';
    try {
      await getSession().deleteFiles(stored.map((file) => file.id));
    } catch (error) {
      cleanupNote = ` Stored files could not be removed: ${message(error)}`;
    }
    toast(t('toasts.importFailed', { error: `${result.error}${cleanupNote}` }), {
      tone: 'error',
    });
    return 0;
  }
  return stored.length;
}

// S6: a template source that is encrypted — locked or unlocked —
// never copies into a plaintext template, page, row or daily note.
// Wave44 refused the locked (unreadable) source; the unlocked one
// leaked the same fields with its doc attached. Duplicate already
// refuses an encrypted page at the session guard; templates match.
function templateSourceRefused(id: PageId): boolean {
  return getSession().unreadable.has(id) || getState().pages[id]?.encrypted === true;
}

export function createTemplatesPage(): PageId | null {
  // templates have a view of their own, with every template and a search
  const id =
    findTemplatesPage(getState())?.id ??
    createPage({ title: TEMPLATES_TITLE, kind: 'templates', open: false });
  if (!id) return null;
  navigate({ name: 'templates' });
  return id;
}

// a template's other properties, its frontmatter and its cover, go to a page made from it. text in them
// fills in {{date}} and {{title}} like the body does. what the page already has is kept
function carryTemplateFields(
  pageId: PageId,
  templateId: PageId,
  values: { title: string; date: Date },
): void {
  const state = getState();
  const page = state.pages[pageId];
  const template = state.pages[templateId];
  if (!page || !template || templateSourceRefused(templateId)) return;
  const now = Date.now();
  const fill = (value: unknown): unknown =>
    typeof value === 'string' ? fillTemplate(value, values) : Array.isArray(value) ? value.map(fill) : value;
  const extra = {
    ...Object.fromEntries(Object.entries(template.extra).map(([key, value]) => [key, fill(value)])),
    ...page.extra,
  };
  // database values only mean something in the same database, a template kept beside its rows
  const parent = page.parentId ? state.pages[page.parentId] : null;
  const known = new Set(parent?.database?.properties.map((property) => property.id) ?? []);
  const carried = Object.fromEntries(
    Object.entries(template.properties).filter(
      ([key]) => known.has(key) && page.properties[key] === undefined,
    ),
  );
  const properties = { ...carried, ...page.properties };
  const extraChanged = Object.keys(extra).length !== Object.keys(page.extra).length;
  const propertiesChanged = Object.keys(carried).length > 0;
  if (extraChanged || propertiesChanged)
    run({
      type: 'page.setFields',
      id: pageId,
      ...(extraChanged ? { extra } : {}),
      ...(propertiesChanged ? { properties: properties as Record<string, PropValue> } : {}),
      now,
    });
  if (!page.cover && template.cover) run({ type: 'page.setCover', id: pageId, cover: template.cover, now });
}

// a new page that starts as a copy of a template, with its date and title fields filled in
// an empty page takes on a template, its text and its icon and tags where it has none of its own
export function applyTemplateTo(pageId: PageId, templateId: PageId): boolean {
  // wave44: an unreadable template has no doc to apply — the empty
  // fallback would overwrite the target, and its retained fields
  // would leak into it (duplicatePage is guarded the same way)
  if (templateSourceRefused(templateId)) return false;
  commitEditors();
  const state = getState();
  const page = state.pages[pageId];
  const template = state.pages[templateId];
  if (!page || !template) return false;
  const values = { title: displayTitle(page), date: new Date() };
  const doc = applyTemplate(
    state.docs[templateId] ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    values,
  );
  const now = Date.now();
  if (!run({ type: 'page.setDoc', id: pageId, doc, now }).ok) return false;
  if (!page.icon && template.icon) run({ type: 'page.setIcon', id: pageId, icon: template.icon, now });
  if (page.tags.length === 0 && template.tags.length)
    run({ type: 'page.setTags', id: pageId, tags: template.tags, now });
  carryTemplateFields(pageId, templateId, values);
  return true;
}

export function createFromTemplate(templateId: PageId, parentId: PageId | null): PageId | null {
  if (templateSourceRefused(templateId)) return null;
  const state = getState();
  const template = state.pages[templateId];
  if (!template) return null;
  const id = newId();
  const now = new Date();
  // the new page starts untitled, {{title}} reads as Untitled until the page is named. a template called
  // "Standup {{date}}" names its pages with the date filled in
  const title = hasPlaceholder(template.title)
    ? fillTemplate(template.title, { title: '', date: now }).trim()
    : '';
  const doc = applyTemplate(state.docs[templateId] ?? { type: 'doc', content: [{ type: 'paragraph' }] }, {
    title: displayTitle({ title }),
    date: now,
  });
  const result = run({
    type: 'page.create',
    id,
    parentId,
    now: now.getTime(),
    title,
    icon: template.icon,
    tags: template.tags,
    doc,
    ...(template.kind === 'database' && template.database
      ? { kind: 'database' as const, database: template.database }
      : {}),
  });
  if (!result.ok) return null;
  carryTemplateFields(id, templateId, { title: displayTitle({ title }), date: now });
  expandPage(parentId);
  setUi({ focusTitle: id, mobileSidebar: false });
  openPage(id);
  return id;
}

// a new row of a database made from one of its templates: the template's text, icon and tags, and its values
// read as the database's properties by their names. what the template says it is for is left behind
export function createRowFromTemplate(
  dbId: PageId,
  templateId: PageId,
  values: Record<string, PropValue> = {},
): PageId | null {
  // wave44: neither side may be unreadable — a locked template
  // leaks its retained values into the row, and options taught to
  // an unreadable database dangle when its set is refused
  if (templateSourceRefused(templateId) || getSession().unreadable.has(dbId)) return null;
  const id = newId();
  if (!run({ type: 'page.create', id, parentId: dbId, now: Date.now(), properties: values }).ok) return null;
  applyTemplateTo(id, templateId);
  const state = getState();
  const row = state.pages[id];
  const database = state.pages[dbId]?.database;
  if (!row || !database) return id;
  const extra: Record<string, unknown> = { ...row.extra };
  delete extra[TEMPLATE_FOR];
  const copy = structuredClone(database);
  const properties: Record<string, PropValue> = {};
  takeProperties(copy, extra, properties, newId);
  // options the template's values name that the database has not seen are added to it
  const grown = copy.properties.some(
    (prop, index) => prop.options.length !== database.properties[index]?.options.length,
  );
  if (grown) run({ type: 'database.set', id: dbId, database: copy, now: Date.now() });
  run({
    type: 'page.setFields',
    id,
    extra,
    properties: { ...properties, ...row.properties, ...values },
    now: Date.now(),
  });
  return id;
}

// copies a page into the templates page so new pages can start from it
export function saveAsTemplate(id: PageId): void {
  const state = getState();
  const page = state.pages[id];
  // wave44: a page that cannot be read must not be copied into a
  // plaintext template — locked in-session its retained frontmatter
  // and row values would leak, locked at load the copy was empty
  if (!page || templateSourceRefused(id)) return;
  const container = findTemplatesPage(state)?.id ?? createTemplatesPageQuietly();
  if (!container) return;
  const copy = newId();
  const result = run({
    type: 'page.create',
    id: copy,
    parentId: container,
    now: Date.now(),
    title: displayTitle(page),
    icon: page.icon,
    tags: page.tags,
    doc: state.docs[id] ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  // the template keeps the page's other properties and cover as they are, filled in when it's used. a
  // database's row keeps its values by their names too, and which database it is for
  const parent = page.parentId ? state.pages[page.parentId] : undefined;
  const rowValues = parent?.database
    ? Object.fromEntries(
        parent.database.properties.flatMap((prop) => {
          const written = writeProperty(prop, page.properties[prop.id]);
          return written === undefined ? [] : [[prop.name, written]];
        }),
      )
    : {};
  const extra = parent?.database
    ? { ...page.extra, ...rowValues, [TEMPLATE_FOR]: `[[${displayTitle(parent)}]]` }
    : page.extra;
  if (result.ok) {
    const now = Date.now();
    if (Object.keys(extra).length) run({ type: 'page.setFields', id: copy, extra, now });
    if (page.cover) run({ type: 'page.setCover', id: copy, cover: page.cover, now });
  }
  if (result.ok)
    toast(t('toasts.savedAsTemplate', { title: displayTitle(page) }), {
      action: { label: t('toasts.open'), run: () => openPage(copy) },
    });
}

export function createTemplatesPageQuietly(): PageId | null {
  return createPage({ title: TEMPLATES_TITLE, kind: 'templates', open: false });
}

export function revealPage(id: PageId): void {
  const path = getSession().pathOf(id);
  if (path !== null) void desktop?.vault?.reveal(path);
}

// the sides of the open tab that show something, a split tab has two
function panesShowing(match: (route: Route) => boolean): PaneId[] {
  const { tabs, active } = getTabs();
  const side = tabs.find((tab) => tab.id === active)?.side;
  const panes: PaneId[] = [];
  if (match(parseRoute(window.location.hash))) panes.push('main');
  if (side && match(parseRoute(side.hash))) panes.push('side');
  return panes;
}

export function trashPage(id: PageId): void {
  const state = getState();
  const page = state.pages[id];
  if (!page) return;
  const affected = panesShowing(
    (route) =>
      route.name === 'page' &&
      (route.id === id || descendantsOf(state.pages, id).some((child) => child.id === route.id)),
  );
  const result = run({ type: 'page.trash', id, now: Date.now() });
  if (!result.ok) return;
  for (const pane of affected) {
    if (page.parentId && !isEffectivelyTrashed(result.value.pages, page.parentId))
      navigate({ name: 'page', id: page.parentId, find: null }, { pane });
    else navigate({ name: 'home' }, { pane });
  }
  toast(t('toasts.movedToTrash', { title: displayTitle(page) }), {
    action: {
      label: t('toasts.undo'),
      run: () => {
        const restored = run({ type: 'page.restore', id });
        if (restored.ok) for (const pane of affected) navigate({ name: 'page', id, find: null }, { pane });
      },
    },
  });
}

// rows picked in a database moved to the trash together, one undo brings them all back
export function trashRows(ids: PageId[]): boolean {
  const live = ids.filter((id) => getState().pages[id] && !getState().pages[id]!.trashedAt);
  if (!live.length) return false;
  const now = Date.now();
  const result = runAll(live.map((id) => ({ type: 'page.trash' as const, id, now })));
  if (!result.ok) return false;
  toast(tp('toasts.rowsMovedToTrash', live.length), {
    action: {
      label: t('toasts.undo'),
      run: () => void runAll(live.map((id) => ({ type: 'page.restore' as const, id }))),
    },
  });
  return true;
}

export function restorePage(id: PageId): void {
  const page = getState().pages[id];
  if (!page) return;
  const result = run({ type: 'page.restore', id });
  if (result.ok)
    toast(t('toasts.restoredPage', { title: displayTitle(page) }), {
      action: { label: t('toasts.open'), run: () => openPage(id) },
    });
}

export function deleteForever(id: PageId): void {
  const state = getState();
  const page = state.pages[id];
  if (!page) return;
  const count = descendantsOf(state.pages, id).length;
  confirmAction({
    title: t('dialogs.confirmDelete.title', { title: displayTitle(page) }),
    body:
      count > 0
        ? count === 1
          ? t('dialogs.confirmDelete.bodySubpagesSingle')
          : t('dialogs.confirmDelete.bodySubpagesPlural', { count })
        : t('dialogs.confirmDelete.bodyNoSubpages'),
    confirmLabel: t('dialogs.confirmDelete.confirmButton'),
    danger: true,
    onConfirm: () => {
      void (async () => {
        const files = await filesOfWithHistory([
          id,
          ...descendantsOf(getState().pages, id).map((page) => page.id),
        ]);
        const result = run({ type: 'page.deleteForever', id });
        if (result.ok) void removeFilesLeftBehind(files);
        if (result.ok)
          for (const pane of panesShowing((route) => route.name === 'page' && !result.value.pages[route.id]))
            navigate({ name: 'trash' }, { pane });
      })();
    },
  });
}

export function emptyTrash(count: number): void {
  confirmAction({
    title: t('dialogs.emptyTrash.title'),
    body: count === 1 ? t('dialogs.emptyTrash.bodySingle') : t('dialogs.emptyTrash.bodyPlural', { count }),
    confirmLabel: t('dialogs.emptyTrash.confirmButton'),
    danger: true,
    onConfirm: () => {
      void (async () => {
        const live = new Set(livePages(getState().pages).map((page) => page.id));
        const files = await filesOfWithHistory(
          Object.keys(getState().pages).filter((id) => !live.has(id)),
        );
        if (run({ type: 'trash.empty' }).ok) void removeFilesLeftBehind(files);
      })();
    },
  });
}

// the images and files the pages hold, covers included (wave27)
function filesOf(ids: PageId[]): Set<FileId> {
  return fileIdsOfPages(getState(), ids);
}

// wave29: covers and a row's files values ride on the page, not in
// the doc — when stored files land under different ids (a restore
// conflict, a vault import), they remap with the docs or point at
// whatever holds the old id here. The parent database's definition
// says which properties are files; it may be among the incoming
// pages or already in the workspace.
function remapPageFiles(pages: PageMeta[], fileIds: ReadonlyMap<string, string>): PageMeta[] {
  if (fileIds.size === 0) return pages;
  const byId = new Map(
    [...Object.values(getState().pages), ...pages].map((page) => [page.id, page] as const),
  );
  return pages.map((page) => {
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    const database = parent?.kind === 'database' ? parent.database : null;
    const { properties } = mapPropertyFileIds(database, page.properties, (id) => fileIds.get(id));
    const cover = page.cover && fileIds.has(page.cover) ? fileIds.get(page.cover)! : page.cover;
    return properties === page.properties && cover === page.cover
      ? page
      : { ...page, cover, properties };
  });
}

// wave28: the same, plus the files only the pages' versions hold —
// an old cover, a picture edited out of the doc. Gathered before the
// pages go, because their history goes with them and afterwards
// nothing names those files as candidates; removeFilesLeftBehind
// still spares anything another page or version uses.
async function filesOfWithHistory(ids: PageId[]): Promise<Set<FileId>> {
  const files = filesOf(ids);
  const wanted = new Set(ids);
  const snapshots = (await getSession().allSnapshots()).filter((snapshot) =>
    wanted.has(snapshot.pageId),
  );
  for (const id of snapshotFileIds(snapshots, getState())) files.add(id);
  return files;
}

// once pages are deleted for good, the files only they used are deleted from the attachments folder too.
// a file another page, the trash or a page version still uses stays
async function removeFilesLeftBehind(files: Set<FileId>): Promise<void> {
  if (files.size === 0) return;
  try {
    await getSession().flush();
    const index = await currentFileUseIndex();
    // slice3: a locked encrypted or unreadable page's content isn't
    // known, it might use the same files — the same unknown guard
    // cleanup uses (unreadable was missing here)
    if (index.unknown) return;
    const unused = [...files].filter((id) => !index.used.has(getSession().currentFileId(id)));
    if (unused.length) {
      try {
        await getSession().deleteFiles(unused);
      } catch (error) {
        // Astra R5: a cleanup failure names the paths that remain
        toast(`Files of deleted pages could not be removed: ${message(error)}`, {
          tone: 'error',
        });
      }
    }
  } catch (error) {
    console.warn('Morrow could not remove the files of deleted pages:', error);
  }
}

// slice3: the shared file-use index, by where each file is now. a folder renamed with its page takes its
// pictures along while pages still name them by where they were, which would otherwise count them unused
export async function currentFileUseIndex() {
  const session = getSession();
  const index = fileUseIndex(getState(), await session.allSnapshots(), session.unreadable);
  const mapped = (ids: Set<FileId>) => new Set([...ids].map((id) => session.currentFileId(id)));
  return {
    ...index,
    used: mapped(index.used),
    knownOpen: mapped(index.knownOpen),
    usedBy: new Map([...index.usedBy].map(([id, pages]) => [session.currentFileId(id), pages] as const)),
  };
}

// pages left in the trash longer than the days set in Settings are deleted for good, with the files only
// they used. runs when morrow opens and every few hours while it stays open
export function emptyOldTrash(now = Date.now()): void {
  const days = getPreferences().trashDays;
  if (!days) return;
  const { pages } = getState();
  const old = Object.values(pages).filter(
    (page) => page.trashedAt !== null && page.trashedAt < now - days * 86_400_000,
  );
  if (!old.length) return;
  const ids = old.flatMap((page) => [page.id, ...descendantsOf(pages, page.id).map((child) => child.id)]);
  void (async () => {
    const files = await filesOfWithHistory(ids);
    let removed = false;
    for (const page of old)
      if (getState().pages[page.id])
        removed = run({ type: 'page.deleteForever', id: page.id }).ok || removed;
    if (removed) void removeFilesLeftBehind(files);
  })();
}

export function duplicatePage(id: PageId): void {
  const copyId = newId();
  const result = run({ type: 'page.duplicate', id, newId: copyId, now: Date.now() });
  if (result.ok) openPage(copyId);
}

// archived pages leave the sidebar, the page itself stays open where it is
export function setArchived(id: PageId, archived: boolean): void {
  const page = getState().pages[id];
  if (!page) return;
  const result = run({ type: 'page.setArchived', id, now: archived ? Date.now() : null });
  if (!result.ok || !archived) return;
  toast(t('toasts.archived', { title: displayTitle(page) }), {
    action: { label: t('toasts.undo'), run: () => run({ type: 'page.setArchived', id, now: null }) },
  });
}

export function toggleFavorite(id: PageId): void {
  const page = getState().pages[id];
  if (!page) return;
  run({ type: 'page.setFavorite', id, favorite: !page.favorite });
  void noteFavorite(id, !page.favorite);
}

async function fileIndex(): Promise<Record<FileId, FileMeta>> {
  return Object.fromEntries((await getSession().listFiles()).map((file) => [file.id, file]));
}

const EXPORT_TOO_LARGE =
  'Export too large: the total size passes the 500 MB export limit. Nothing was exported.';

// patrol 1012: aggregate export budget. Callers preflight from file
// metadata before loading bytes; this loader re-checks actual bytes
// as they land (metadata can lie), and zipBytes refuses past the cap
// whatever a caller checked. Returns false when the budget ran out —
// the caller discards the partial entries and says so.
async function zipAttachments(
  paths: Map<FileId, string>,
  entries: Record<string, Uint8Array>,
  prefix: string,
): Promise<boolean> {
  let total = Object.values(entries).reduce((n, entry) => n + entry.byteLength, 0);
  for (const [id, path] of paths) {
    const file = await getSession().getFile(id);
    if (!file) continue;
    total += file.data.byteLength;
    if (total > MAX_EXPORT_TOTAL_BYTES) return false;
    entries[`${prefix}${path}`] = new Uint8Array(file.data);
  }
  return true;
}

function zipBytes(entries: Record<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  if (!exportTotalWithinBudget(Object.values(entries).map((entry) => entry.byteLength)))
    throw new Error(EXPORT_TOO_LARGE);
  return zipSync(entries, { level: 6 }) as Uint8Array<ArrayBuffer>;
}

function saveZip(name: string, entries: Record<string, Uint8Array>, type: string): void {
  try {
    recordedSaveFile(name, zipBytes(entries), type);
  } catch (error) {
    toast(message(error), { tone: 'error' });
  }
}

// preflight from metadata sizes (scaled for base64 where the payload
// encodes them), before any attachment bytes are loaded
function attachmentsWithinBudget(
  ids: Iterable<FileId>,
  index: Record<FileId, FileMeta>,
  scale = 1,
  extraBytes = 0,
): boolean {
  const sizes = [...ids].map((id) => Math.ceil((index[id]?.size ?? 0) * scale));
  return exportTotalWithinBudget([...sizes, extraBytes]);
}

// wave8: every text export serialises the No-Markup final view, so
// `{--deleted--}` wording never leaves in md/html/docx/zip/site.
// Backup is the deliberate exception (faithful vault copy).
function finalState(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    docs: Object.fromEntries(Object.entries(state.docs).map(([id, doc]) => [id, finalDoc(doc)])),
  };
}

// a page with attachments exports as a zip so its images travel with it
export async function exportPageMarkdown(id: PageId): Promise<void> {
  commitEditors();
  const state = getState();
  const page = state.pages[id];
  const doc = state.docs[id];
  if (!page || !doc) return;
  if (page.encrypted) {
    toast(t('toasts.encryptedNotExported'), {
      tone: 'error',
    });
    return;
  }
  // wave45: a page that cannot be read exports nothing — corrupted
  // in-session its retained doc is stale plaintext, locked at load
  // there is no doc and the export silently did nothing
  if (getSession().unreadable.has(id)) return;
  // patrol 1012: a trashed page (or one under a trashed parent) does
  // not export single-page — publishSite already refused, the four
  // single-page exports did not. Fail-closed until Raymond decides
  // whether trash export is a deliberate recovery channel; restoring
  // the page first is the way out meanwhile.
  if (isEffectivelyTrashed(state.pages, id)) {
    toast('This page is in the trash, so it was not exported. Restore it first to export it.', {
      tone: 'error',
    });
    return;
  }
  const name = safeFileName(displayTitle(page));
  const ids = fileIdsInDoc(doc);
  if (ids.length === 0) {
    recordedSaveFile(
      `${name}.md`,
      pageMarkdown(finalState(state), id, undefined, getSession().unreadable),
      'text/markdown;charset=utf-8',
    );
    return;
  }
  const index = await fileIndex();
  if (!attachmentsWithinBudget(ids, index)) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  const names = attachmentNames(ids, index);
  const paths = new Map([...names].map(([fileId, file]) => [fileId, `attachments/${file}`]));
  const entries: Record<string, Uint8Array> = {
    [`${name}/${name}.md`]: strToU8(
      pageMarkdown(finalState(state), id, (fileId) => paths.get(fileId) ?? null, getSession().unreadable),
    ),
  };
  if (!(await zipAttachments(paths, entries, `${name}/`))) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  saveZip(`${name}.zip`, entries, 'application/zip');
}

// a page as one html file that opens in any browser, its pictures held inside it so nothing else is needed
export async function exportPageHtml(id: PageId): Promise<void> {
  commitEditors();
  const state = getState();
  const page = state.pages[id];
  const doc = state.docs[id];
  if (!page || !doc) return;
  if (page.encrypted) {
    toast(t('toasts.encryptedNotExported'), { tone: 'error' });
    return;
  }
  if (getSession().unreadable.has(id)) return;
  // patrol 1012: a trashed page (or one under a trashed parent) does
  // not export single-page — publishSite already refused, the four
  // single-page exports did not. Fail-closed until Raymond decides
  // whether trash export is a deliberate recovery channel; restoring
  // the page first is the way out meanwhile.
  if (isEffectivelyTrashed(state.pages, id)) {
    toast('This page is in the trash, so it was not exported. Restore it first to export it.', {
      tone: 'error',
    });
    return;
  }
  const ids = fileIdsInDoc(doc);
  // base64 inflates by 4/3: budget the encoded payload, before loading
  if (!attachmentsWithinBudget(ids, await fileIndex(), 4 / 3)) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  const pictures = new Map<string, string>();
  for (const fileId of ids) {
    const file = await getSession().getFile(fileId);
    if (file) {
      // meta.type is recorded data, not proof: only a plain mime
      // shape may be spliced into the data URI (patrol 1012 P2)
      const mime = /^[a-z]+\/[a-z0-9.+-]+$/i.test(file.meta.type)
        ? file.meta.type
        : 'application/octet-stream';
      pictures.set(fileId, `data:${mime};base64,${bytesToBase64(new Uint8Array(file.data))}`);
    }
  }
  const body = docToHtml(finalDoc(doc), {
    titleOf: (other) => visibleTitleOf(state.pages, other, getSession().unreadable),
    // other pages are not in the file, their links stay as their names
    href: () => null,
    assetPath: (fileId) => pictures.get(fileId) ?? '',
    renderMath: renderMathHtml,
  });
  const title = displayTitle(page);
  let styles = '';
  if (usesMath(body)) {
    const fonts = await mathFonts();
    styles = mathStyles(
      (name) => `data:font/woff2;base64,${bytesToBase64(fonts.get(name) ?? new Uint8Array())}`,
    );
  }
  const html = standalonePage(title, body, { font: getPreferences().font, icon: page.icon, styles });
  recordedSaveFile(`${safeFileName(title)}.html`, html, 'text/html;charset=utf-8');
}

// a page as a word document. pictures go in at their size, those word can't show are turned into pngs
export async function exportPageDocx(id: PageId): Promise<void> {
  commitEditors();
  const state = getState();
  const page = state.pages[id];
  const doc = state.docs[id];
  if (!page || !doc) return;
  if (page.encrypted) {
    toast(t('toasts.encryptedNotExported'), { tone: 'error' });
    return;
  }
  if (getSession().unreadable.has(id)) return;
  // patrol 1012: a trashed page (or one under a trashed parent) does
  // not export single-page — publishSite already refused, the four
  // single-page exports did not. Fail-closed until Raymond decides
  // whether trash export is a deliberate recovery channel; restoring
  // the page first is the way out meanwhile.
  if (isEffectivelyTrashed(state.pages, id)) {
    toast('This page is in the trash, so it was not exported. Restore it first to export it.', {
      tone: 'error',
    });
    return;
  }
  if (!attachmentsWithinBudget(fileIdsInDoc(doc), await fileIndex())) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  const pictures = new Map<string, DocxPicture>();
  let oversizedPictures = 0;
  for (const fileId of fileIdsInDoc(doc)) {
    const file = await getSession().getFile(fileId);
    if (!file || !file.meta.type.startsWith('image/')) continue;
    try {
      const blob = new Blob([file.data], { type: file.meta.type });
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      // patrol 1012: a picture bomb must not be canvas-decoded at
      // full size; past the pixel cap it is left out and said
      if (width * height > 50_000_000) {
        bitmap.close();
        oversizedPictures += 1;
        continue;
      }
      const kind = /png|jpe?g|gif/.exec(file.meta.type)?.[0];
      let data = new Uint8Array(file.data);
      let extension: DocxPicture['extension'] =
        kind === 'jpg' || kind === 'jpeg' ? 'jpeg' : kind === 'gif' ? 'gif' : 'png';
      if (!kind) {
        // webp, svg and the like become a png word can show
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
        const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!png) {
          bitmap.close();
          continue;
        }
        data = new Uint8Array(await png.arrayBuffer());
        extension = 'png';
      }
      bitmap.close();
      pictures.set(fileId, { data, extension, width, height });
    } catch {
      // a picture that can't be read is left out
    }
  }
  const title = displayTitle(page);
  const files = docToDocx(finalDoc(doc), {
    title,
    picture: (fileId) => pictures.get(fileId) ?? null,
    titleOf: (other) => visibleTitleOf(state.pages, other, getSession().unreadable),
  });
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files))
    entries[path] = typeof content === 'string' ? strToU8(content) : content;
  if (oversizedPictures)
    toast(
      `${oversizedPictures} picture${oversizedPictures === 1 ? '' : 's'} left out of the Word file (too large to include).`,
      { tone: 'error' },
    );
  saveZip(
    `${safeFileName(title)}.docx`,
    entries,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
}

// the open page exactly as it looks, through the system's pdf printer
export async function exportPagePdf(id: PageId): Promise<void> {
  commitEditors();
  const state = getState();
  const page = state.pages[id];
  if (!page) return;
  // slice 1 (2026-12-21 audit P1-6): same encrypted gate as
  // md/html/docx — an unlocked encrypted page must not print to PDF
  // just because its plaintext is in memory.
  if (page.encrypted) {
    toast(t('toasts.encryptedNotExported'), { tone: 'error' });
    return;
  }
  if (!desktop || getSession().unreadable.has(id)) return;
  // patrol 1012: a trashed page (or one under a trashed parent) does
  // not export single-page — publishSite already refused, the four
  // single-page exports did not. Fail-closed until Raymond decides
  // whether trash export is a deliberate recovery channel; restoring
  // the page first is the way out meanwhile.
  if (isEffectivelyTrashed(state.pages, id)) {
    toast('This page is in the trash, so it was not exported. Restore it first to export it.', {
      tone: 'error',
    });
    return;
  }
  const showing = panesShowing((route) => route.name === 'page' && route.id === id);
  if (showing.length === 0) openPage(id);
  // pictures and diagrams get a moment to finish drawing
  await new Promise((resolve) => setTimeout(resolve, 400));
  // a split tab prints only the side with the page on it
  const pane = showing[0] ?? (getTabs().pane === 'side' ? 'side' : 'main');
  const root = document.documentElement;
  root.dataset.printPane = pane;
  root.classList.add('is-printing');
  // paper is white, so a dark theme prints in the light one, with dark text
  const theme = root.dataset.theme;
  const scheme = root.style.colorScheme;
  root.dataset.theme = 'light';
  root.style.colorScheme = 'light';
  // nothing selected or focused shows up on paper
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  window.getSelection()?.removeAllRanges();
  // nor the spellchecker's red underlines, which go once spelling is off and come back after
  const checked = Array.from(
    document.querySelectorAll<HTMLElement>('[spellcheck], [contenteditable="true"], input, textarea'),
  ).map((element) => [element, element.getAttribute('spellcheck')] as const);
  const spelling = root.spellcheck;
  root.spellcheck = false;
  for (const [element] of checked) element.spellcheck = false;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  // patrol 1652: print captures the live DOM — concealed pageLink
  // labels mask for the print exactly as in every other export
  const restorePrintLabels = scrubPrintPageLinks(document, (other) =>
    visibleTitleOf(getState().pages, other, getSession().unreadable),
  );
  try {
    // wave9: PDF print is egress too — intent line before the dialog
    let pdfPath = '';
    let pdfError = '';
    const printPdf = desktop.exportPdf;
    const saved = await recordedEgress('page PDF (.pdf)', async () => {
      const result = await printPdf(displayTitle(page));
      if (result.ok) pdfPath = result.path;
      else if (result.error) pdfError = result.error;
      return result.ok;
    });
    if (saved) toast(t('toasts.pdfSaved', { filename: pdfPath.split(/[\\/]/).pop() ?? 'PDF' }));
    else if (pdfError) toast(t('toasts.pdfExportFailed', { error: pdfError }), { tone: 'error' });
  } finally {
    restorePrintLabels();
    root.classList.remove('is-printing');
    delete root.dataset.printPane;
    root.spellcheck = spelling;
    for (const [element, was] of checked) {
      if (was === null) element.removeAttribute('spellcheck');
      else element.setAttribute('spellcheck', was);
    }
    if (theme) root.dataset.theme = theme;
    root.style.colorScheme = scheme;
  }
}

async function backupFiles(includeAttachments = true): Promise<BackupFile[]> {
  if (!includeAttachments) return [];
  // wave27: only the files of the pages the backup carries — an
  // encrypted page's cover/attachments must not ride along in plaintext
  // B4: no snapshot files — the backup carries no snapshots
  const ids = backupFileIds(getState(), [], getSession().unreadable);
  // patrol 1012: budget the base64 payload (4/3 the bytes) from
  // metadata before loading or encoding anything; a backup past the
  // cap fails declared instead of building a multi-GB string that
  // the desktop side then refuses
  if (!attachmentsWithinBudget(ids, await fileIndex(), 4 / 3)) throw new Error(EXPORT_TOO_LARGE);
  const files: BackupFile[] = [];
  let encoded = 0;
  for (const id of ids) {
    const file = await getSession().getFile(id);
    if (!file) continue;
    encoded += Math.ceil(file.data.byteLength * (4 / 3));
    if (encoded > MAX_EXPORT_TOTAL_BYTES) throw new Error(EXPORT_TOO_LARGE);
    files.push({ ...file.meta, data: bytesToBase64(new Uint8Array(file.data)) });
  }
  return files;
}

async function backupJson(includeAttachments = true): Promise<string> {
  commitEditors();
  await getSession().flush();
  return JSON.stringify(
    createBackup(getState(), new Date(), await backupFiles(includeAttachments), getSession().unreadable),
  );
}

export async function exportBackup(): Promise<void> {
  try {
    const saved = await recordedSaveFile(
      `morrow-backup-${stamp()}.json`,
      await backupJson(),
      'application/json',
      { label: 'backup (.json, faithful vault copy)' },
    );
    if (saved) toast(t('toasts.backupSaved'));
  } catch (error) {
    toast(t('toasts.backupFailed', { error: message(error) }), { tone: 'error' });
  }
}

export async function exportAllMarkdown(): Promise<void> {
  commitEditors();
  const index = await fileIndex();
  const { files, attachments } = workspaceMarkdownFiles(
    finalState(getState()),
    index,
    getSession().unreadable,
  );
  if (files.length === 0) {
    toast(t('toasts.noPagesToExport'));
    return;
  }
  const textBytes = files.reduce((n, file) => n + file.content.length, 0);
  if (!attachmentsWithinBudget(attachments.keys(), index, 1, textBytes)) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) entries[`Morrow/${file.path}`] = strToU8(file.content);
  if (!(await zipAttachments(attachments, entries, 'Morrow/'))) {
    toast(EXPORT_TOO_LARGE, { tone: 'error' });
    return;
  }
  saveZip(`morrow-markdown-${stamp()}.zip`, entries, 'application/zip');
}

// a folder of plain html pages to put on any web host, a free alternative to paid publishing services
export async function publishSite(rootId: PageId | null = null): Promise<void> {
  commitEditors();
  const state = getState();
  const root = rootId ? state.pages[rootId] : undefined;
  // slice 1 (2026-12-21 audit P0-2): publishing is the largest egress
  // surface, so a named root that is missing, encrypted, unreadable
  // or trashed refuses outright — never its children alone, and a
  // missing root never falls through to the whole vault. buildSite
  // enforces the same gate for direct callers.
  if (rootId && !root) return;
  if (root?.encrypted) {
    toast(t('toasts.encryptedNotExported'), { tone: 'error' });
    return;
  }
  if (rootId && getSession().unreadable.has(rootId)) return;
  if (root && isEffectivelyTrashed(state.pages, root.id)) return;
  const location = getSession().location;
  const title = root
    ? displayTitle(root)
    : location
      ? (location.split(/[\\/]/).filter(Boolean).pop() ?? 'Morrow')
      : 'Morrow';
  try {
    const site = buildSite(finalState(state), {
      font: getPreferences().font,
      rootId,
      title,
      renderMath: renderMathHtml,
      unreadable: getSession().unreadable,
    });
    const folder = safeFileName(title);
    const entries: Record<string, Uint8Array> = {};
    // formulas bring katex's stylesheet into the site's, and its fonts beside it
    if (site.files.some((file) => usesMath(file.content))) {
      const style = site.files.find((file) => file.path === 'style.css')!;
      style.content += mathStyles((name) => `katex/${name}`);
      for (const [name, bytes] of await mathFonts()) entries[`${folder}/katex/${name}`] = bytes;
    }
    for (const file of site.files) entries[`${folder}/${file.path}`] = strToU8(file.content);
    const textBytes = Object.values(entries).reduce((n, entry) => n + entry.byteLength, 0);
    if (!attachmentsWithinBudget(site.assets.keys(), await fileIndex(), 1, textBytes)) {
      toast(EXPORT_TOO_LARGE, { tone: 'error' });
      return;
    }
    if (!(await zipAttachments(site.assets, entries, `${folder}/`))) {
      toast(EXPORT_TOO_LARGE, { tone: 'error' });
      return;
    }
    const saved = await recordedSaveFile(
      `${folder}-website-${stamp()}.zip`,
      zipBytes(entries),
      'application/zip',
    );
    if (!saved) return;
    const pages = site.files.filter((file) => file.path.endsWith('.html')).length;
    toast(
      pages === 1 ? t('toasts.websiteCreatedSingle') : t('toasts.websiteCreatedPlural', { count: pages }),
      { durationMs: 10_000 },
    );
  } catch (error) {
    toast(t('toasts.websiteFailed', { error: message(error) }), { tone: 'error' });
  }
}

const MAX_IMPORT_BYTES = 500 * 1024 * 1024;
// archive expansion itself is budgeted in core/importer unzipAll
// (wave7: decompressed total/entry/count caps, nested zips included)

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

// the rows of a csv added to a database, its columns matched to the database's properties by name
export async function importCsvIntoDatabase(dbId: PageId): Promise<void> {
  const page = getState().pages[dbId];
  if (page?.kind !== 'database' || !page.database) return;
  const database = page.database;
  const [file] = await pickFiles('.csv,text/csv', false);
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    toast(t('toasts.importTooLarge'), { tone: 'error' });
    return;
  }
  try {
    await recordedImport('csv import', async () => {
      const [header, ...body] = parseCsv(await file.text());
      if (!header || body.length === 0) {
        toast(t('toasts.csvEmpty'), { tone: 'error' });
        return null;
      }
      // wave15: rows past the cap used to vanish with a success toast;
      // say so, the way archive import's problems do
      const kept = body.slice(0, 5000);
      const merged = tableIntoDatabase(database, header, kept, newId);
      const now = Date.now();
      const last = childrenOf(getState().pages, dbId).length;
      const result = runAll([
        { type: 'database.set', id: dbId, database: merged.database, now },
        ...merged.rows.map((row, index) => ({
          type: 'page.create' as const,
          id: newId(),
          parentId: dbId,
          now,
          title: row.title,
          properties: row.values,
          index: last + index,
        })),
      ]);
      if (result.ok) {
        const note =
          body.length > kept.length
            ? ` Only the first ${kept.length} of ${body.length} rows were imported.`
            : '';
        toast(
          `${t('toasts.csvImported', { count: merged.rows.length, database: displayTitle(page) })}${note}`,
        );
        return `${merged.rows.length} rows`;
      }
      throw new Error(result.error);
    });
  } catch (error) {
    toast(t('toasts.importFailed', { error: message(error) }), { tone: 'error' });
  }
}

export async function importMarkdown(parentId: PageId | null = null): Promise<void> {
  const picked = await pickFiles(
    '.md,.markdown,.mdown,.txt,.html,.htm,.csv,.pdf,.zip,text/markdown,text/plain,text/html,text/csv,application/pdf,application/zip',
    true,
  );
  if (picked.length === 0) return;
  const tooLarge = picked.filter((file) => file.size > MAX_IMPORT_BYTES);
  // NO-GO 2: one aggregate budget for the whole pick, checked from
  // file sizes before anything is read into memory; files past it are
  // skipped and said, the rest still import
  const aggregate = takeWithinBudget(
    picked.filter((file) => file.size <= MAX_IMPORT_BYTES),
    (file) => file.size,
    MAX_IMPORT_BYTES,
  );
  const files = aggregate.kept;
  try {
    await recordedImport('markdown/archive import', async () => {
      const entries: ArchiveEntry[] = [];
      const texts: Array<{ name: string; text: string }> = [];
      const importNotes: string[] = aggregate.skipped.map(
        (file) => `${file.name} skipped (import total size limit)`,
      );
      // decompressed bytes share the same aggregate budget as loose files
      const budget = {
        total: files.filter((f) => !/\.zip$/i.test(f.name)).reduce((n, f) => n + f.size, 0),
        entries: 0,
      };
      for (const file of files) {
        try {
          if (/\.zip$/i.test(file.name))
            entries.push(...unzipAll(new Uint8Array(await file.arrayBuffer()), {}, 0, budget));
          // a csv becomes a database with a row for each line, the way notion's csv export does
          else if (/\.csv$/i.test(file.name))
            entries.push({ path: file.name, data: new Uint8Array(await file.arrayBuffer()) });
          // a pdf becomes a page of its words, its headings, paragraphs and lists as they look
          else if (/\.pdf$/i.test(file.name)) {
            const { pdfToMarkdown } = await import('./pdfImport');
            const title = file.name.replace(/\.pdf$/i, '');
            const pdf = await pdfToMarkdown(new Uint8Array(await file.arrayBuffer()));
            if (pdf.readPages < pdf.totalPages)
              importNotes.push(
                `only the first ${pdf.readPages} of ${pdf.totalPages} pages of ${file.name} were imported`,
              );
            texts.push({ name: `${title}.md`, text: `# ${title}\n\n${pdf.text}` });
          }
          // html pages come in as the markdown they say, named the same
          else if (/\.html?$/i.test(file.name))
            texts.push({
              name: file.name.replace(/\.html?$/i, '.md'),
              text: htmlFileToMarkdown(await file.text(), file.name.replace(/\.html?$/i, '')),
            });
          else if (/\.(md|markdown|mdown|txt)$/i.test(file.name))
            texts.push({ name: file.name, text: await file.text() });
          // patrol definite 5: unknown types are not garbled into text
          // pages; exhibits of other formats go through the file centre
          else
            importNotes.push(
              `${file.name} not imported (unsupported file type here — add it as an exhibit in Files)`,
            );
        } catch (error) {
          importNotes.push(`${file.name} not imported (${message(error)})`);
        }
      }
      // html pages in a zip, such as notion's html export, are read as markdown beside the files they use
      for (const [index, entry] of entries.entries()) {
        if (!/\.html?$/i.test(entry.path)) continue;
        const name = entry.path
          .split('/')
          .pop()!
          .replace(/\.html?$/i, '');
        entries[index] = {
          path: entry.path.replace(/\.html?$/i, '.md'),
          data: strToU8(htmlFileToMarkdown(strFromU8(entry.data), name)),
        };
      }
      if (entries.length === 0 && texts.length === 0) throw new Error(t('toasts.importTooLarge'));
      const state = getState();
      const now = Date.now();
      const archive = entries.length ? planArchiveImport(state, entries, parentId, newId, now) : null;
      const loose = texts.length ? planMarkdownImport(state, texts, parentId, newId, now) : null;
      // attachments are saved first so no imported page points at a file that is not stored
      const fileIds = new Map<string, string>();
      if (archive && archive.files.length > 0) {
        const stored = await getSession().addFiles(
          archive.files.map((file) => ({ meta: file.meta, data: file.data.slice().buffer as ArrayBuffer })),
        );
        if (!stored.ok) throw new Error(stored.error);
        archive.files.forEach((file, index) => fileIds.set(file.meta.id, stored.value[index]!.id));
      }
      const pages = remapPageFiles([...(archive?.pages ?? []), ...(loose?.pages ?? [])], fileIds);
      if (pages.length === 0) {
        // 4b: stored attachments with no page to reference roll back
        if (fileIds.size) {
          try {
            await getSession().deleteFiles([...fileIds.values()]);
          } catch (error) {
            toast(
              `Import stored attachments that could not be rolled back; they may remain unreferenced: ${message(error)}`,
              { tone: 'error' },
            );
          }
        }
        throw new Error(t('toasts.noMarkdownFound'));
      }
      const docs = Object.fromEntries(
        Object.entries({ ...archive?.docs, ...loose?.docs }).map(([id, doc]) => [
          id,
          remapFileIds(doc, fileIds),
        ]),
      );
      const result = run({ type: 'pages.insert', pages, docs });
      if (!result.ok) {
        // NO-GO 4 + 4a: roll back, and declare a failed rollback
        let rollbackNote = '';
        if (fileIds.size) {
          try {
            await getSession().deleteFiles([...fileIds.values()]);
          } catch (error) {
            rollbackNote = ` Stored attachments could not be rolled back and may remain unreferenced: ${message(error)}`;
          }
        }
        throw new Error(`${result.error}${rollbackNote}`);
      }
      expandPage(parentId);
      const notes = [
        tooLarge.length ? `${plural(tooLarge.length, 'file')} too large` : '',
        archive?.files.length ? plural(archive.files.length, 'attachment') : '',
        ...importNotes,
        ...(archive?.problems ?? []),
      ].filter(Boolean);
      const notesStr = notes.length ? ` (${notes.join(', ')})` : '';
      toast(
        pages.length === 1
          ? t('toasts.importedSingle', { notes: notesStr })
          : t('toasts.importedPlural', { count: pages.length, notes: notesStr }),
      );
      const top = pages.filter((page) => page.parentId === parentId);
      if (top.length === 1) openPage(top[0]!.id);
      return `${pages.length} pages${archive?.files.length ? `, ${archive.files.length} attachments` : ''}`;
    });
  } catch (error) {
    toast(t('toasts.importFailed', { error: message(error) }), { tone: 'error' });
  }
}

export async function restoreBackup(): Promise<void> {
  const [file] = await pickFiles('.json,application/json', false);
  if (!file) return;
  // wave7: backup restore had no size gate at all before file.text()
  if (file.size > MAX_IMPORT_BYTES) {
    toast(t('toasts.importTooLarge'), { tone: 'error' });
    return;
  }
  try {
    await recordedImport('backup restore', async () => {
      const parsed = parseBackup(await file.text());
      if (!parsed.ok) {
        toast(parsed.error, { tone: 'error' });
        return null;
      }
      // wave15: attachment identity is content, not id — compare bytes
      // before deciding a backup file is already present, and let a page
      // pointing at differing bytes restore as a copy (planRestore)
      const existing = new Set((await getSession().listFiles()).map((meta) => meta.id));
      const existingBytes = new Map<string, Uint8Array>();
      for (const backupFile of parsed.value.files) {
        if (!existing.has(backupFile.id)) continue;
        const here = await getSession()
          .getFile(backupFile.id)
          .catch(() => null);
        if (here) existingBytes.set(backupFile.id, new Uint8Array(here.data));
      }
      const filePlan = planBackupFiles(parsed.value.files, existing, existingBytes);
      const plan = planRestore(
        getState(),
        parsed.value,
        newId,
        filePlan.differingIds,
        new Set(parsed.value.files.map((f) => f.id)),
      );
      if (plan.pages.length === 0 && filePlan.store.length === 0) {
        toast(t('toasts.backupAlreadyPresent'));
        return null;
      }
      // files go first, so no restored page ever points at something that is not saved yet;
      // a conflicting id is stored under a fresh id, never over the file here
      const fileIds = new Map<string, string>();
      if (filePlan.store.length > 0 && plan.pages.length > 0) {
        const stored = await getSession().addFiles(
          filePlan.store.map(({ file: { data, ...meta }, freshId }) => ({
            meta: freshId ? { ...meta, id: newId() } : meta,
            data: base64ToBytes(data).buffer as ArrayBuffer,
          })),
        );
        if (!stored.ok) throw new Error(stored.error);
        filePlan.store.forEach(({ file }, index) => fileIds.set(file.id, stored.value[index]!.id));
      }
      if (plan.pages.length > 0) {
        const docs = Object.fromEntries(
          Object.entries(plan.docs).map(([id, doc]) => [id, remapFileIds(doc, fileIds)]),
        );
        // covers and files values ride on the page, not in the doc:
        // remap them with the docs (wave29)
        const pages = remapPageFiles(plan.pages, fileIds);
        const result = run({ type: 'pages.insert', pages, docs });
        if (!result.ok) {
          let rollbackNote = '';
          if (fileIds.size) {
            try {
              await getSession().deleteFiles([...fileIds.values()]);
            } catch (error) {
              rollbackNote = ` Stored attachments could not be rolled back and may remain unreferenced: ${message(error)}`;
            }
          }
          throw new Error(`${result.error}${rollbackNote}`);
        }
      }
      const notes = [
        plan.skipped ? t('toasts.alreadyPresent', { count: plan.skipped }) : '',
        plan.problems.length ? t('toasts.couldNotRead', { count: plan.problems.length }) : '',
      ].filter(Boolean);
      const notesStr = notes.length ? ` (${notes.join(', ')})` : '';
      toast(
        plan.pages.length === 1
          ? t('toasts.restoredBackupSingle', { notes: notesStr })
          : t('toasts.restoredBackupPlural', { count: plan.pages.length, notes: notesStr }),
      );
      return `${plan.pages.length} pages, ${fileIds.size} attachments`;
    });
  } catch (error) {
    toast(t('toasts.restoreFailed', { error: message(error) }), { tone: 'error' });
  }
}

// files nothing points at any more, not pages, not the trash, not page history.
// slice3: while an encrypted page is locked or a page is unreadable
// this is empty — its body attachments are named by no doc in memory
// and cleanup used to delete them for good
export async function unusedFiles(): Promise<FileMeta[]> {
  const index = await currentFileUseIndex();
  const files = await getSession().listFiles();
  const unused = new Set(
    unusedFileIds(
      index,
      files.map((file) => file.id),
    ),
  );
  return files.filter((file) => unused.has(file.id));
}

export async function deleteUnusedFiles(): Promise<void> {
  const index = await currentFileUseIndex();
  if (index.unknown) {
    toast(t('toasts.cleanupPausedLocked'));
    return;
  }
  const unused = await unusedFiles();
  if (unused.length === 0) {
    toast(t('toasts.noUnusedFiles'));
    return;
  }
  try {
    await getSession().deleteFiles(unused.map((file) => file.id));
  } catch (error) {
    // Astra R5: partial cleanup is reported with the paths that remain,
    // never as a silent unhandled rejection or a false success toast
    toast(`Unused files could not all be removed: ${message(error)}`, { tone: 'error' });
    return;
  }
  toast(
    unused.length === 1
      ? t('toasts.removedUnusedFilesSingle')
      : t('toasts.removedUnusedFilesPlural', { count: unused.length }),
  );
}

export async function restoreVersion(snapshot: Snapshot): Promise<boolean> {
  commitEditors();
  const result = await getSession().restoreSnapshot(snapshot);
  if (!result.ok) {
    toast(result.error, { tone: 'error' });
    return false;
  }
  toast(t('toasts.versionRestored'));
  return true;
}

let lastAutoBackup = 0;

export interface AutoBackupDeps {
  /** desktop bridge write; defaults to the real bridge (absent off-desktop) */
  write?: (json: string) => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  log?: RecordedSaveDeps['log'];
  notify?: (message: string) => void;
  /** backup payload; defaults to backupJson(...) */
  json?: () => Promise<string>;
  /** latest page updatedAt; defaults to scanning the state */
  latest?: number;
}

// desktop only, keeps rolling json copies next to the app data.
// 口径5 (kimi26): this used to write a faithful vault copy with no
// disclosure record, while the manual backup is two-phase recorded
// (wave9). It now goes through the same recordedEgress: the intent
// line is appended and awaited before the payload is even built, so
// an unwritable log means no backup is written (fail-closed), and
// the outcome records saved vs failed — there is no cancel path.
// The summary names only the kind, never a filename/path/title.
// No change since the last backup returns before any of that: zero
// writes, zero log lines.
export async function writeAutoBackup(force = false, deps: AutoBackupDeps = {}): Promise<void> {
  const bridge = desktop;
  const write = deps.write ?? (bridge ? (json: string) => bridge.writeAutoBackup(json) : null);
  if (!write) return;
  const latest = deps.latest ?? Math.max(0, ...Object.values(getState().pages).map((page) => page.updatedAt));
  if (!force && latest <= lastAutoBackup) return;
  const notify = deps.notify ?? ((text: string) => toast(text, { tone: 'error' }));
  // set only when the backup itself failed; an intent failure is
  // already reported by recordedEgress's blocked notice
  let failure: string | null = null;
  const saved = await recordedEgress(
    'automatic backup (.json, faithful vault copy)',
    async () => {
      try {
        // files in a vault are already on disk as they are, automatic backups only need the pages
        const json = deps.json ? await deps.json() : await backupJson(getSession().location === null);
        const result = await write(json);
        if (!result.ok) failure = result.error;
        return result.ok;
      } catch (error) {
        failure = message(error);
        return false;
      }
    },
    {
      log: deps.log,
      notify,
      failureWord: 'failed',
      notices: {
        blocked: (error) =>
          `Automatic backup blocked: the disclosure intent line could not be recorded (${message(error)}). No backup was written.`,
        outcomeUnrecorded:
          'The automatic backup finished, but its outcome could not be recorded — the intent line is in the disclosure log.',
      },
    },
  );
  if (saved) lastAutoBackup = latest;
  else if (failure !== null) notify(t('toasts.autoBackupFailed', { error: failure }));
}
