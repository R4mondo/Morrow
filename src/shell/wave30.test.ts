// wave30 (kimi26): relation title references on rename. Attack first:
// a relation value is the target row's title, and renaming that row
// rewrote nothing — the chip went missing, rollup() silently dropped
// the row, the two-way back side kept the old name, and exports showed
// a name no page has. Vault rename rewrites [[links]] in files, but a
// relation value is a plain frontmatter title, not a [[link]].
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { relationRenameUpdates } from '../core/backRelations';
import { formulaResult, rowsOf, setRelatedLookup } from '../core/database';
import { displayTitle } from '../core/model';
import { newPageMeta } from '../core/model';
import type { PageMeta, PropDef, PropValue, WorkspaceState } from '../core/model';

const db = (id: string, properties: PropDef[]) =>
  newPageMeta({ id, parentId: null, title: id, kind: 'database', database: { properties, views: [] } });
const projects = db('projects', [
  {
    id: 'clients',
    name: 'Clients',
    type: 'relation',
    options: [],
    relation: 'clients',
    backProp: 'projects',
  },
  { id: 'any', name: 'Any', type: 'relation', options: [] },
  { id: 'note', name: 'Note', type: 'text', options: [] },
]);
const clients = db('clients', [
  {
    id: 'projects',
    name: 'Projects',
    type: 'relation',
    options: [],
    relation: 'projects',
    backProp: 'clients',
  },
]);
const row = (
  id: string,
  parentId: string,
  title: string,
  properties: Record<string, PropValue> = {},
  fields: Partial<PageMeta> = {},
) => newPageMeta({ id, parentId, title, properties, ...fields });
const state = (...rows: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries([projects, clients, ...rows].map((page) => [page.id, page])),
  docs: {},
});
const renamed = (prior: WorkspaceState, id: string, title: string): WorkspaceState => ({
  ...prior,
  pages: { ...prior.pages, [id]: { ...prior.pages[id]!, title } },
});

describe('wave30 relation values follow a rename', () => {
  it('rewrites scoped, any-page and two-way back values; text lookalikes stay', () => {
    const prior = state(
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
      row('film', 'projects', 'Film', { clients: ['Acme'], any: ['Acme'], note: 'Acme' }),
    );
    const next = renamed(prior, 'acme', 'Acme Ltd');
    expect(relationRenameUpdates(prior, next, ['acme'])).toEqual([
      { id: 'film', values: { clients: ['Acme Ltd'], any: ['Acme Ltd'] } },
    ]);
    // renaming the project row rewrites the back side on the client
    const nextFilm = renamed(prior, 'film', 'Film II');
    expect(relationRenameUpdates(prior, nextFilm, ['film'])).toEqual([
      { id: 'acme', values: { projects: ['Film II'] } },
    ]);
  });

  it('a relation scoped to another database does not follow a same-titled page elsewhere', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('film', 'projects', 'Film', { clients: ['Acme'], any: ['Acme'] }),
      row('stray', 'projects', 'Acme'),
    );
    // renaming the projects row called Acme: the clients-scoped value
    // names the clients row and stays, and the any-page value could
    // name either Acme, so it stays too
    const next = renamed(prior, 'stray', 'Stray');
    expect(relationRenameUpdates(prior, next, ['stray'])).toEqual([]);
    // renaming the clients row: the scoped value follows (no other
    // clients row keeps the name), the any-page value still cannot
    // tell which Acme it named and stays
    const nextClient = renamed(prior, 'acme', 'Acme Ltd');
    expect(relationRenameUpdates(prior, nextClient, ['acme'])).toEqual([
      { id: 'film', values: { clients: ['Acme Ltd'] } },
    ]);
  });

  it('does not steal links while another live row in scope keeps the old title', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('acme2', 'clients', 'acme'),
      row('film', 'projects', 'Film', { clients: ['Acme'], any: ['Acme'] }),
    );
    const next = renamed(prior, 'acme', 'Acme Ltd');
    expect(relationRenameUpdates(prior, next, ['acme'])).toEqual([]);
  });

  it('a trashed same-titled row does not block; a trashed holder still follows', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('old', 'clients', 'Acme', {}, { trashedAt: 5 }),
      row('film', 'projects', 'Film', { clients: ['Acme'] }, { trashedAt: 6 }),
    );
    const next = renamed(prior, 'acme', 'Acme Ltd');
    expect(relationRenameUpdates(prior, next, ['acme'])).toEqual([
      { id: 'film', values: { clients: ['Acme Ltd'] } },
    ]);
  });

  it('encrypted holders are never rewritten by a plain rename', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('film', 'projects', 'Film', { clients: ['Acme'] }, { encrypted: true }),
    );
    const next = renamed(prior, 'acme', 'Acme Ltd');
    expect(relationRenameUpdates(prior, next, ['acme'])).toEqual([]);
  });

  it('case-only rename, single-string shape, dedupe against the new name, self-relation', () => {
    const prior = state(
      row('acme', 'clients', 'Acme', { projects: 'Acme' }),
      row('film', 'projects', 'Film', { clients: ['acme', 'ACME LTD', 'Globex'] }),
    );
    const next = renamed(prior, 'acme', 'ACME LTD');
    // film already names the new title, so the old entry drops instead
    // of duplicating; acme's own back value is scoped to projects, so
    // its self-named string is not a clients link and stays
    expect(relationRenameUpdates(prior, next, ['acme'])).toEqual([
      { id: 'film', values: { clients: ['ACME LTD', 'Globex'] } },
    ]);
    const upper = state(
      row('acme', 'clients', 'Acme'),
      row('film', 'projects', 'Film', { clients: ['ACME'] }),
    );
    expect(relationRenameUpdates(upper, renamed(upper, 'acme', 'acme'), ['acme'])).toEqual([
      { id: 'film', values: { clients: ['acme'] } },
    ]);
  });

  it('renaming to empty follows to Untitled, and a sole Untitled row renamed away takes its links', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
    );
    expect(relationRenameUpdates(prior, renamed(prior, 'acme', ''), ['acme'])).toEqual([
      { id: 'film', values: { clients: ['Untitled'] } },
    ]);
    const untitled = state(
      row('acme', 'clients', ''),
      row('film', 'projects', 'Film', { clients: ['Untitled'] }),
    );
    expect(relationRenameUpdates(untitled, renamed(untitled, 'acme', 'Acme'), ['acme'])).toEqual([
      { id: 'film', values: { clients: ['Acme'] } },
    ]);
    // two untitled rows: which one the value names is unknowable
    const two = state(
      row('acme', 'clients', ''),
      row('globex', 'clients', ''),
      row('film', 'projects', 'Film', { clients: ['Untitled'] }),
    );
    expect(relationRenameUpdates(two, renamed(two, 'acme', 'Acme'), ['acme'])).toEqual([]);
  });

  it('a title swap in one batch rewrites nothing rather than crossing the links', () => {
    const prior = state(
      row('acme', 'clients', 'Acme'),
      row('globex', 'clients', 'Globex'),
      row('film', 'projects', 'Film', { clients: ['Acme', 'Globex'] }),
    );
    const next = renamed(renamed(prior, 'acme', 'Globex'), 'globex', 'Acme');
    expect(relationRenameUpdates(prior, next, ['acme', 'globex'])).toEqual([]);
  });

  it('second angle: plain page, self-relation, batch renames, whitespace, database rename', () => {
    const plain = newPageMeta({ id: 'plain', parentId: null, title: 'Plain' });
    const prior: WorkspaceState = {
      pages: {
        ...state(
          row('acme', 'clients', 'Acme'),
          row('globex', 'clients', 'Globex'),
          row('film', 'projects', 'Film', {
            clients: [' acme ', 'Globex'],
            any: ['Plain', 'Film'],
          }),
        ).pages,
        plain,
      },
      docs: {},
    };
    // a plain page is only named by any-page relations
    expect(relationRenameUpdates(prior, renamed(prior, 'plain', 'Plain II'), ['plain'])).toEqual([
      { id: 'film', values: { any: ['Plain II', 'Film'] } },
    ]);
    // the row naming itself follows its own rename
    expect(relationRenameUpdates(prior, renamed(prior, 'film', 'Film II'), ['film'])).toEqual([
      { id: 'film', values: { any: ['Plain', 'Film II'] } },
    ]);
    // two renames in one batch both land on the same holder property,
    // and a whitespace variant is recognised as naming the row
    const both = renamed(renamed(prior, 'acme', 'Acme Ltd'), 'globex', 'Globex Ltd');
    expect(relationRenameUpdates(prior, both, ['acme', 'globex'])).toEqual([
      { id: 'film', values: { clients: ['Acme Ltd', 'Globex Ltd'] } },
    ]);
    // renaming a database page does not rewrite values naming its rows
    expect(relationRenameUpdates(prior, renamed(prior, 'clients', 'Customers'), ['clients'])).toEqual([]);
  });

  it('rollup finds the renamed row again once the values follow', () => {
    const prior = state(
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
    );
    const next = renamed(prior, 'acme', 'Acme Ltd');
    const updates = relationRenameUpdates(prior, next, ['acme']);
    const applied: WorkspaceState = {
      ...next,
      pages: Object.fromEntries(
        Object.values(next.pages).map((page) => {
          const update = updates.find((item) => item.id === page.id);
          return [page.id, update ? { ...page, properties: { ...page.properties, ...update.values } } : page];
        }),
      ),
    };
    setRelatedLookup((titles, databaseId) => {
      const wanted = new Set(titles.map((title) => title.trim().toLowerCase()));
      const candidates = databaseId ? rowsOf(applied, databaseId) : Object.values(applied.pages);
      return candidates
        .filter((page) => wanted.has(displayTitle(page).toLowerCase()))
        .map((page) => ({ page, database: applied.pages[page.parentId!]?.database ?? null }));
    });
    try {
      const formula = {
        id: 'f',
        name: 'F',
        type: 'formula' as const,
        options: [],
        formula: 'rollup("Clients", "title", "list")',
      };
      const database = applied.pages['projects']!.database!;
      expect(formulaResult(applied.pages['film']!, formula, database).value).toBe('Acme Ltd');
      // and without the rewrite the rollup silently loses the row
      const stale: WorkspaceState = {
        ...applied,
        pages: {
          ...applied.pages,
          film: { ...applied.pages['film']!, properties: { clients: ['Acme'] } },
        },
      };
      setRelatedLookup((titles, databaseId) => {
        const wanted = new Set(titles.map((title) => title.trim().toLowerCase()));
        return rowsOf(stale, databaseId!)
          .filter((page) => wanted.has(displayTitle(page).toLowerCase()))
          .map((page) => ({ page, database: stale.pages[page.parentId!]?.database ?? null }));
      });
      expect(formulaResult(stale.pages['film']!, formula, database).value).toBe('');
    } finally {
      setRelatedLookup(null);
    }
  });

  it('workspace wires rename commands through the rewrite', () => {
    const workspace = readFileSync('src/app/workspace.ts', 'utf8');
    expect(workspace).toMatch(/relationRenameUpdates\(prior, getState\(\), ids\)/);
    expect(workspace).toMatch(/command\.type === 'page\.rename'/);
  });
});
