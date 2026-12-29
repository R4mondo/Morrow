// wave55 (kimi26): database table UI unreadable rows (wave47①, the
// last un-deep-checked face of the unlocked-encrypted aggregation
// summary), adjudicated by the wave49 definite criterion. Attack
// first, two reds: asserting the table shows plain rows only failed
// (rowsOf returned vault/locked/acme/archived beside open), and
// asserting publish ships no encrypted row failed (SecretStage/999
// from the unlocked encrypted row were in the site files).
//
// The table UI itself is not a definite leak: it encodes no
// exclusion policy. rowsOf is childrenOf (trashed out by derivation,
// archived/encrypted/unreadable-retained in), visibleRows applies
// only the view's own filters/sorts, and every sub-view (table,
// list, gallery, board, calendar, timeline, dashboard aggregates,
// grouped) consumes that same rows prop. Toolbar/ColumnSuggestion
// read allRows for unclaimedKeys, the relation picker offers rowsOf
// titles, and formulaAlerts notifies over rowsOf (trashed/archived
// skipped, encrypted/unreadable not). A row is kind=page, so the
// pageMenu encrypt entry reaches it; lockPage deletes the doc but
// keeps page meta, so a locked row's title/property values stay in
// the table in-session (at load they are empty, title = folder
// name). Markers diverge as elsewhere: RowTitle/Card/List carry
// PageIcon (lock for encrypted, nothing for unreadable), Timeline
// is title-only. Cell edits on an unreadable row are refused by
// the session guard with a toast (run/runAll), not silently. This
// is the owner navigation/edit surface, same family as
// Search/Graph/Journal (wave50/54): whether to hide, dim, or mark
// is the wave47① owner UX call — registered, not fixed.
//
// The publish face is definite: buildSite encodes "encrypted
// pages are never published" (the included set) and wave45 added
// the unreadable row filter to databaseHtml, but an unlocked
// encrypted row is not unreadable, so its title and property
// values were published inside its readable database's table —
// the encoded policy leaking exactly one class. Fixed by filtering
// encrypted rows in databaseHtml too, same口径 as exportIcs
// (wave47/48) and bases runBase (wave49).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dueAlerts } from '../app/formulaAlerts';
import { groupRows, newView, rowsOf, visibleRows, widgetNumber } from '../core/database';
import { newPageMeta } from '../core/model';
import type { DatabaseDef, PageMeta, PropDef, WorkspaceState } from '../core/model';
import { buildSite } from '../core/site';

const status: PropDef = {
  id: 'status',
  name: 'Status',
  type: 'select',
  options: [
    { id: 'o-open', name: 'OpenStage', color: 'gray' },
    { id: 'o-secret', name: 'SecretStage', color: 'red' },
  ],
};
const amount: PropDef = { id: 'amount', name: 'Amount', type: 'number', options: [] };
const database: DatabaseDef = { properties: [status, amount], views: [] };
const row = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: 'clients', title: id, ...fields });
const state: WorkspaceState = {
  pages: Object.fromEntries(
    [
      newPageMeta({ id: 'clients', parentId: null, title: 'clients', kind: 'database', database }),
      row('open', { properties: { status: 'o-open', amount: 1 } }),
      // unlocked encrypted: meta + doc in memory, not unreadable
      row('vault', { encrypted: true, properties: { status: 'o-secret', amount: 999001 } }),
      // locked encrypted in-session: doc forgotten, meta retained
      row('locked', { encrypted: true, properties: { status: 'o-secret', amount: 888002 } }),
      // unreadable in-session: corrupted externally, meta retained
      row('acme', { properties: { status: 'o-secret', amount: 777003 } }),
      row('archived', { archivedAt: 10, properties: { status: 'o-open', amount: 2 } }),
      row('trashed', { trashedAt: 10, properties: { status: 'o-open', amount: 3 } }),
    ].map((p) => [p.id, p]),
  ),
  docs: {},
};
const unreadable = new Set(['locked', 'acme']);
const read = (path: string) => readFileSync(path, 'utf8');

describe('wave55 database table rows: UI unencoded (registered), publish leak fixed', () => {
  it('table derivation: encrypted + unreadable-retained + archived rows in, trashed out; aggregates count them', () => {
    const rows = rowsOf(state, 'clients');
    expect(rows.map((r) => r.id).sort()).toEqual(['acme', 'archived', 'locked', 'open', 'vault']);
    const view = newView('table', database, () => 'v1');
    expect(visibleRows(rows, view, database).map((r) => r.id).sort()).toEqual(
      rows.map((r) => r.id).sort(),
    );
    // dashboard/board aggregates run over the same rows, values included
    expect(widgetNumber({ id: 'w', kind: 'sum', prop: 'amount' }, rows, database)).toBe(
      1 + 999001 + 888002 + 777003 + 2,
    );
    const secret = groupRows(rows, 'status', database).find((g) => g.key === 'o-secret')!;
    expect(secret.rows.map((r) => r.id).sort()).toEqual(['acme', 'locked', 'vault']);
  });

  it('definite: publish ships neither encrypted (unlocked included) nor unreadable row values', () => {
    const site = buildSite(state, { rootId: null, title: 'Site', unreadable });
    const all = site.files.map((f) => f.content).join('\n');
    expect(all).not.toContain('SecretStage');
    expect(all).not.toContain('999001');
    expect(all).not.toContain('888002');
    expect(all).not.toContain('777003');
    // readable rows still publish, archived included (existing shape)
    expect(all).toContain('OpenStage');
    expect(site.files.map((f) => f.path)).not.toContain('vault.html');
    expect(site.files.map((f) => f.path)).not.toContain('acme.html');
  });

  it('S6: locked rows are concealed at the table source; edits guard-refused with feedback', () => {
    const view = read('src/app/components/database/DatabaseView.tsx');
    // S6 superseded the registered unencoded shape: allRows masks
    // locked rows before any sub-view, filter, sort or aggregate
    expect(view).toMatch(/concealLockedRows\(rowsOf\(state, page\.id\), getSession\(\)\.unreadable\)/);
    expect(view).toMatch(/visibleRows\(allRows, view, database\)/);
    // every sub-view consumes the same rows; toolbar/suggestion allRows
    for (const sub of ['DashboardView', 'CalendarView', 'TimelineView', 'Grouped'])
      expect(view).toContain(`<${sub}`);
    expect(view).toMatch(/unclaimedKeys\(database, rows\)/);
    // RowTitle/Card/List carry PageIcon (lock when encrypted);
    // Timeline is title-only; unreadable has no marker anywhere
    expect(view).toMatch(/<PageIcon page=\{row\} \/>/);
    expect(read('src/app/components/database/TimelineView.tsx')).not.toMatch(/PageIcon|Lock/);
    expect(read('src/app/components/Sidebar.tsx')).toMatch(
      /if \(page\.encrypted\) return <Lock/,
    );
    // relation picker offers rowsOf titles unfiltered
    expect(read('src/app/components/database/PropertyValue.tsx')).toMatch(
      /rowsOf\(state, prop\.relation\)/,
    );
    // a row is kind=page: encrypt entry has no parent exemption;
    // lockPage keeps page meta (title/properties), deletes only doc
    expect(read('src/app/components/pageMenu.ts')).toMatch(
      /page\.kind === 'page' && getSession\(\)\.supportsEncryption/,
    );
    expect(read('src/storage/session.ts')).toMatch(/delete docs\[id\];/);
    // cell/bulk edits go through run/runAll: guard refusal toasts
    expect(read('src/app/workspace.ts')).toMatch(/if \(!result\.ok\) toast\(result\.error/);
    // schema adoption is the one encoded skip: unreadable rows only
    expect(read('src/app/components/database/data.ts')).toMatch(
      /rowsOf\(getState\(\), id\)\.filter\(\(row\) => !unreadable\.has\(row\.id\)\)/,
    );
  });

  it('contrast: encoded surfaces skip both classes; formula alerts encode neither', () => {
    const view = read('src/app/components/database/DatabaseView.tsx');
    expect(view).toMatch(
      /\.filter\(\(row\) => !row\.encrypted && !getSession\(\)\.unreadable\.has\(row\.id\)\)/,
    );
    expect(read('src/core/bases.ts')).toMatch(/!page\.encrypted &&\s+!context\.unreadable\?\.has\(page\.id\)/);
    // formulaAlerts: trashed/archived skipped; 1312 P1 closed the
    // locked-row bypass — with the session unreadable set passed
    // (as check() now does) a locked row no longer notifies
    const alertDb: DatabaseDef = {
      properties: [
        {
          id: 'f',
          name: 'Due',
          type: 'formula',
          options: [],
          notify: true,
          notifyWhen: 'Overdue',
          formula: 'prop("Late")',
        },
        { id: 'late', name: 'Late', type: 'text', options: [] },
      ],
      views: [],
    };
    const alertState: WorkspaceState = {
      pages: Object.fromEntries(
        [
          newPageMeta({ id: 'db', parentId: null, title: 'db', kind: 'database', database: alertDb }),
          newPageMeta({ id: 'vault', parentId: 'db', title: 'vault', encrypted: true, properties: { late: 'Overdue' } }),
          newPageMeta({ id: 'acme', parentId: 'db', title: 'acme', properties: { late: 'Overdue' } }),
          newPageMeta({ id: 'archived', parentId: 'db', title: 'archived', archivedAt: 10, properties: { late: 'Overdue' } }),
        ].map((p) => [p.id, p]),
      ),
      docs: {},
    };
    expect(
      dueAlerts(alertState, new Date(2026, 11, 19), new Set(['vault'])).map((a) => a.pageId),
    ).toEqual(['acme']);
  });
});
