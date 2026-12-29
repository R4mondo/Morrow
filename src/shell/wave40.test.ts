// wave40 (kimi26): fillBackRelation merged every pointing row's
// title without deduping among themselves, so two source rows
// carrying the same title (or case variants of it) filled the back
// side with the title twice when a relation was made two-way. A
// direct edit and reconcileBackRelations both dedupe by the same
// folded title, so the same links left a duplicated back value or
// a single one depending on the path taken.
import { describe, expect, it } from 'vitest';
import { fillBackRelation } from '../core/backRelations';
import { newPageMeta } from '../core/model';
import type { PageMeta, PropValue, WorkspaceState } from '../core/model';

const db = (id: string, title: string, props: Array<[string, string]>) =>
  newPageMeta({
    id,
    parentId: null,
    title,
    kind: 'database',
    database: {
      properties: props.map(([propId, relation]) => ({
        id: propId,
        name: propId,
        type: 'relation' as const,
        options: [],
        relation,
        backProp: propId === 'clients' ? 'projects' : 'clients',
      })),
      views: [],
    },
  });
const projects = db('projects', 'Projects', [['clients', 'clients']]);
const clients = db('clients', 'Clients', [['projects', 'projects']]);
const row = (
  id: string,
  parentId: string,
  title: string,
  properties: Record<string, PropValue> = {},
  trashedAt: number | null = null,
) => ({ ...newPageMeta({ id, parentId, title, properties }), trashedAt });
const state = (...rows: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries([projects, clients, ...rows].map((page) => [page.id, page])),
  docs: {},
});
const fill = (current: WorkspaceState) =>
  fillBackRelation(current, 'projects', projects.database!.properties[0]!, 'clients', 'projects');

describe('wave40 making a relation two-way fills each back title once', () => {
  it('twin source rows carrying the same title fill it once', () => {
    const current = state(
      row('film1', 'projects', 'Film', { clients: ['Acme'] }),
      row('film2', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
    );
    expect(fill(current)).toEqual([{ id: 'acme', values: { projects: ['Film'] } }]);
  });

  it('case-variant twin source titles fill once, keeping the first spelling', () => {
    const current = state(
      row('film1', 'projects', 'Film', { clients: ['Acme'] }),
      row('film2', 'projects', 'film', { clients: ['acme'] }),
      row('acme', 'clients', 'Acme', { projects: ['Ad'] }),
    );
    expect(fill(current)).toEqual([{ id: 'acme', values: { projects: ['Ad', 'Film'] } }]);
  });

  it('guard: unique sources, existing values and twin targets keep their behaviour', () => {
    // distinct sources still each land, an existing folded title is
    // kept as-is and not repeated, a trashed source stays out until
    // its restore reconciles it
    const current = state(
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('ad', 'projects', 'Ad', { clients: ['Acme'] }),
      row('gone', 'projects', 'Gone', { clients: ['Acme'] }, 5),
      row('acme', 'clients', 'Acme', { projects: ['film'] }),
    );
    expect(fill(current)).toEqual([{ id: 'acme', values: { projects: ['film', 'Ad'] } }]);

    // twin targets are title-keyed on every path (wave33): both fill
    const twins = state(
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme1', 'clients', 'Acme', { projects: [] }),
      row('acme2', 'clients', 'Acme', { projects: [] }),
    );
    expect(fill(twins)).toEqual([
      { id: 'acme1', values: { projects: ['Film'] } },
      { id: 'acme2', values: { projects: ['Film'] } },
    ]);
  });

  it('re-attack: self-database fill and untitled twin sources', () => {
    const tasks = newPageMeta({
      id: 'tasks',
      parentId: null,
      title: 'Tasks',
      kind: 'database',
      database: {
        properties: [{ id: 'blocks', name: 'blocks', type: 'relation', options: [], relation: 'tasks' }],
        views: [],
      },
    });
    const self: WorkspaceState = {
      pages: Object.fromEntries(
        [
          tasks,
          row('a1', 'tasks', 'A', { blocks: ['B'] }),
          row('a2', 'tasks', 'A', { blocks: ['B'] }),
          row('b', 'tasks', 'B', { blocks: [] }),
        ].map((page) => [page.id, page]),
      ),
      docs: {},
    };
    expect(fillBackRelation(self, 'tasks', tasks.database!.properties[0]!, 'tasks', 'blocks')).toEqual([
      { id: 'b', values: { blocks: ['A'] } },
    ]);

    // untitled rows all display as the same title, so they fold too
    const untitled = state(
      row('u1', 'projects', '', { clients: ['Acme'] }),
      row('u2', 'projects', '  ', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: [] }),
    );
    expect(fill(untitled)).toEqual([{ id: 'acme', values: { projects: ['Untitled'] } }]);
  });
});
