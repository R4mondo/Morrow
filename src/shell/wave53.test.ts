// wave53 (kimi26): template list UI (wave44②, the surface wave52's
// coverage statement left unexamined). Attack first: if the template
// list encoded a "usable templates only" policy, encrypted and
// archived templates would drop out and the list surfaces would
// consult the session unreadable set. Attack run was red:
// listTemplates returned [archived, locked, plain]. Adjudicated by
// the wave49 definite criterion this is not a definite leak:
// listTemplates encodes no usability exclusion at all — it takes
// only WorkspaceState (the unreadable set is session state it never
// receives), childrenOf drops only directly-trashed children, and
// encrypted + archived + any-kind children all pass, not one class
// slipping an encoded policy. The exclusion that does exist is
// encoded at the use layer (wave44: createFromTemplate /
// applyTemplateTo / createRowFromTemplate / daily template refuse an
// unreadable source) and on content-aggregation surfaces (tasks /
// tags skip encrypted and unreadable alike). The list surfaces are
// owner navigation/management (TemplatesView rows open the page,
// where PageView offers unlock/repair, and carry the page menu) plus
// three pickers whose only action is "use" (TemplateDialog,
// TemplateStart, database FromTemplate) — there an unreadable pick
// fails silently, and TemplateDialog even closes first. Whether
// pickers should hide, disable, or explain unusable templates (and
// whether TemplatesView should mark unreadable, which today has no
// marker anywhere while encrypted gets a PageIcon lock on two of
// four surfaces) is the wave44② owner UX call: registered, not
// fixed. An encrypted-but-unlocked template is usable and copies
// into a plaintext page by owner action; a locked one is unreadable
// and refused at the use layer.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import { dailyTemplate, databaseTemplates, listTemplates } from '../core/templates';

const page = (fields: Partial<PageMeta> & Pick<PageMeta, 'id' | 'parentId'>) =>
  newPageMeta(fields);
const state = (...pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((item) => [item.id, item])),
  docs: {},
});
const read = (path: string) => readFileSync(path, 'utf8');

const fixture = () =>
  state(
    page({ id: 't', parentId: null, kind: 'templates', title: 'Templates' }),
    page({ id: 'plain', parentId: 't', title: 'Plain', tags: ['weekly'], order: 1 }),
    page({ id: 'locked', parentId: 't', title: 'Locked', encrypted: true, tags: ['secret'], order: 2 }),
    page({ id: 'archived', parentId: 't', title: 'Archived', archivedAt: 10, order: 3 }),
    page({
      id: 'db-template',
      parentId: 't',
      title: 'Episode',
      kind: 'database',
      database: { properties: [], views: [] },
      extra: { templateFor: '[[Shows]]' },
      order: 4,
    }),
    page({ id: 'daily', parentId: 't', title: 'Daily note', encrypted: true, order: 5 }),
    page({ id: 'trashed', parentId: 't', title: 'Trashed', trashedAt: 10, order: 6 }),
    page({ id: 'shows', parentId: null, kind: 'database', title: 'Shows', database: { properties: [], views: [] } }),
  );

describe('wave53 template list UI (registered, not fixed)', () => {
  it('listTemplates keeps encrypted/archived/any-kind children; only trashed drops', () => {
    const s = fixture();
    expect(listTemplates(s).map((p) => p.id)).toEqual([
      'plain',
      'locked',
      'archived',
      'db-template',
      'daily',
    ]);
    // retained meta is what the list renders/searches: title + tags
    const locked = listTemplates(s).find((p) => p.id === 'locked')!;
    expect(locked.title).toBe('Locked');
    expect(locked.tags).toEqual(['secret']);
    // the pickers derive from the same unfiltered list
    expect(databaseTemplates(s, 'shows').map((p) => p.id)).toEqual(['db-template']);
    expect(dailyTemplate(s)?.id).toBe('daily');
    // a trashed or nested container hides the whole list; there is no
    // archived/encrypted/kind filter anywhere in the derivation
    const trashedContainer = state(
      page({ id: 't', parentId: null, kind: 'templates', title: 'Templates', trashedAt: 1 }),
      page({ id: 'plain', parentId: 't', title: 'Plain' }),
    );
    expect(listTemplates(trashedContainer)).toEqual([]);
    const nestedContainer = state(
      page({ id: 'outer', parentId: null, title: 'Outer' }),
      page({ id: 't', parentId: 'outer', kind: 'templates', title: 'Templates' }),
      page({ id: 'plain', parentId: 't', title: 'Plain' }),
    );
    expect(listTemplates(nestedContainer)).toEqual([]);
    const templates = read('src/core/templates.ts');
    expect(templates).not.toMatch(/encrypted|unreadable|archived/);
    expect(templates).toMatch(/childrenOf\(state\.pages, container\.id\)/);
  });

  it('four list surfaces render title (TemplatesView also tags); none consults unreadable', () => {
    const view = read('src/app/components/TemplatesView.tsx');
    expect(view).not.toMatch(/unreadable|encrypted/);
    expect(view).toMatch(/<PageIcon page=\{page\} \/>/);
    expect(view).toMatch(/page\.tags\.map/);
    // search matches retained title/tags, Enter opens, Use is the
    // wave44-guarded createFromTemplate (silent null when unreadable)
    expect(view).toMatch(/foldText\(displayTitle\(page\)\)/);
    expect(view).toMatch(/onClick=\{\(\) => openPage\(page\.id\)\}/);
    expect(view).toMatch(/onClick=\{\(\) => createFromTemplate\(page\.id, null\)\}/);

    const dialog = read('src/app/components/TemplateDialog.tsx');
    expect(dialog).not.toMatch(/unreadable|encrypted/);
    expect(dialog).toMatch(/<PageIcon page=\{template\} \/>/);
    // the dialog closes before the guarded call, so an unreadable
    // pick closes the dialog and then silently does nothing
    expect(dialog.indexOf('closeDialog();')).toBeLessThan(
      dialog.indexOf('createFromTemplate(template.id, parentId)'),
    );

    // TemplateStart / FromTemplate entries are label-only: no lock
    // marker (fixed FileText / no icon), silent guarded apply/create
    const pageView = read('src/app/components/PageView.tsx');
    const start = pageView.slice(pageView.indexOf('function TemplateStart'));
    expect(start).toMatch(/label: displayTitle\(template\)/);
    expect(start).toMatch(/icon: FileText/);
    expect(start).toMatch(/onSelect: \(\) => applyTemplateTo\(pageId, template\.id\)/);
    const database = read('src/app/components/database/DatabaseView.tsx');
    const from = database.slice(database.indexOf('function FromTemplate'));
    expect(from.slice(0, from.indexOf('function newRowAndOpen'))).toMatch(
      /label: displayTitle\(template\)/,
    );
    expect(from).toMatch(/createRowFromTemplate\(dbId, template\.id\)/);
    // the sidebar count is the same unfiltered length
    expect(read('src/app/components/Sidebar.tsx')).toMatch(
      /listTemplates\(state\)\.length/,
    );
    // encrypted marking exists only via PageIcon; unreadable has no
    // marker component on any of the four surfaces
    expect(read('src/app/components/Sidebar.tsx')).toMatch(
      /if \(page\.encrypted\) return <Lock/,
    );
  });

  it('exclusion is encoded at the use layer and on aggregation, not on the list', () => {
    const operations = read('src/app/operations.ts');
    // wave44 use-layer guards: every template entrance refuses an
    // unreadable source, daily falls back to a plain note
    expect(operations).toMatch(
      /found && !templateSourceRefused\(found\.id\) \? found : null/,
    );
    expect(operations).toMatch(
      /export function applyTemplateTo[\s\S]*?templateSourceRefused\(templateId\)\) return false/,
    );
    expect(operations).toMatch(
      /export function createFromTemplate[\s\S]*?templateSourceRefused\(templateId\)\) return null/,
    );
    expect(operations).toMatch(
      /templateSourceRefused\(templateId\) \|\| getSession\(\)\.unreadable\.has\(dbId\)/,
    );
    // content aggregation encodes the both-classes exclusion the
    // list never encoded (wave47/48): tasks and tags skip encrypted
    // and unreadable alike, so there is no list policy to leak from
    expect(read('src/core/tasks.ts')).toMatch(
      /if \(page\.encrypted \|\| unreadable\.has\(page\.id\)\) continue;/,
    );
    expect(read('src/core/tags.ts')).toMatch(
      /if \(page\.encrypted \|\| unreadable\.has\(page\.id\)\) continue;/,
    );
    // the recurring consumer of the same list cannot leak either:
    // its batch rewrites the template's own extra, which the session
    // guard refuses for an unreadable page, rejecting the whole batch
    const recurring = read('src/app/recurring.ts');
    expect(recurring).toMatch(/dueRecurrences\(state, now\)/);
    expect(recurring).toMatch(/type: 'page\.setFields',\s+id: template\.id,/);
    expect(read('src/storage/session.ts')).toMatch(
      /case 'page\.setFields':[\s\S]*?return unreadable\(command\.id\) \? protectedFromChanges/,
    );
  });

  it('an encrypted template is reachable by owner action; locked means unreadable-refused', () => {
    // template children are kind 'page', and the page menu offers
    // encryption to every kind-'page' page with no template carve-out
    const menu = read('src/app/components/pageMenu.ts');
    expect(menu).toMatch(
      /page\.kind === 'page' && getSession\(\)\.supportsEncryption/,
    );
    expect(menu).toMatch(/label: t\('pageMenu\.encryptWithPassword'\)/);
    // locking an encrypted page puts it in the unreadable set, which
    // is exactly what the wave44 use-layer guards refuse; unlocked,
    // no template entrance checks the encrypted flag itself
    const session = read('src/storage/session.ts');
    expect(session).toMatch(/this\.unreadable\.add\(id\)/);
    const operations = read('src/app/operations.ts');
    const entrances = operations.slice(
      operations.indexOf('export function applyTemplateTo'),
      operations.indexOf('export function saveAsTemplate'),
    );
    expect(entrances).not.toMatch(/\.encrypted/);
  });
});
