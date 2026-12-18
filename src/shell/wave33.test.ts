// wave33 (kimi26): page.duplicate guard parity. Attack first: duplicate
// forced kind 'page' on every copy, so a duplicated canvas became a
// text page holding a canvas doc — the exact shape the session guard
// refuses for setDoc/create, and the vault then writes it as .md and
// drops every card. A duplicated database kept its schema on a plain
// page (setKind/create both keep database null off a database), an
// archived page's copy stayed archived and invisible while favourite
// and dailyDate were cleared, and a duplicated row's two-way relation
// never reached the other side (create syncs it, duplicate did not).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backRelationUpdates, relationRenameUpdates } from '../core/backRelations';
import { canvasDoc, canvasFromDoc } from '../core/canvas';
import { applyCommand } from '../core/commands';
import { newPageMeta } from '../core/model';
import type { PageMeta, PropValue, WorkspaceState } from '../core/model';

const page = (id: string, title: string, fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: null, title, ...fields });
const state = (pages: PageMeta[], docs: WorkspaceState['docs'] = {}): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((entry) => [entry.id, entry])),
  docs,
});
const duplicate = (prior: WorkspaceState, id: string, newId = 'copy') => {
  const result = applyCommand(prior, { type: 'page.duplicate', id, newId, now: 1000 });
  if (!result.ok) throw new Error(result.error);
  return result.value.state;
};

describe('wave33 duplicate keeps the invariants every other path keeps', () => {
  it('a duplicated canvas stays a canvas, cards and all', () => {
    const doc = canvasDoc({
      nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 100, text: 'card' }],
      edges: [],
    });
    const prior = state([page('board', 'Board', { kind: 'canvas' })], { board: doc });
    const next = duplicate(prior, 'board');
    expect(next.pages.copy!.kind).toBe('canvas');
    expect(canvasFromDoc(next.docs.copy).nodes).toHaveLength(1);
    // the copy's doc is its own: editing it cannot reach the original
    next.docs.copy!.content![0]!.attrs!.nodes = [];
    expect(canvasFromDoc(prior.docs.board).nodes).toHaveLength(1);
  });

  it('a duplicated database is a plain page with no schema riding along', () => {
    const prior = state([
      page('db', 'Projects', {
        kind: 'database',
        database: {
          properties: [{ id: 'status', name: 'Status', type: 'select', options: [] }],
          views: [],
        },
      }),
      page('row', 'Film', { parentId: 'db' }),
    ]);
    const next = duplicate(prior, 'db');
    expect(next.pages.copy!.kind).toBe('page');
    expect(next.pages.copy!.database).toBeNull();
    // rows are children and are not copied with the page
    expect(Object.keys(next.pages)).toHaveLength(3);
  });

  it('a duplicated archived page comes back visible, like favourite and dailyDate', () => {
    const prior = state([
      page('old', 'Old notes', { archivedAt: 500, favorite: true, dailyDate: '2026-12-01' }),
    ]);
    const next = duplicate(prior, 'old');
    expect(next.pages.copy!.archivedAt).toBeNull();
    expect(next.pages.copy!.favorite).toBe(false);
    expect(next.pages.copy!.dailyDate).toBeNull();
    expect(next.pages.copy!.title).toBe('Old notes (copy)');
  });

  it('a duplicated row reaches the other side of a two-way relation', () => {
    const db = (id: string, title: string, prop: string, target: string, back: string) =>
      page(id, title, {
        kind: 'database',
        database: {
          properties: [
            { id: prop, name: prop, type: 'relation', options: [], relation: target, backProp: back },
          ],
          views: [],
        },
      });
    const row = (id: string, parentId: string, title: string, properties: Record<string, PropValue>) =>
      page(id, title, { parentId, properties });
    const prior = state([
      db('projects', 'Projects', 'clients', 'clients', 'projects'),
      db('clients', 'Clients', 'projects', 'projects', 'clients'),
      row('film', 'projects', 'Film', { clients: ['Acme'] }),
      row('acme', 'clients', 'Acme', { projects: ['Film'] }),
    ]);
    const next = duplicate(prior, 'film');
    expect(next.pages.copy!.properties.clients).toEqual(['Acme']);
    expect(backRelationUpdates(prior, next, ['copy'])).toEqual([
      { id: 'acme', values: { projects: ['Film', 'Film (copy)'] } },
    ]);
    // and the workspace actually asks for it on a duplicate command
    const workspace = readFileSync('src/app/workspace.ts', 'utf8');
    expect(workspace).toMatch(/command\.type === 'page\.duplicate'\s*\?\s*\[command\.newId\]/);
  });

  it('re-attack: self-relation, copy of a copy, batch duplicate+rename, twin titles', () => {
    const tasks = page('tasks', 'Tasks', {
      kind: 'database',
      database: {
        properties: [
          {
            id: 'blocks',
            name: 'Blocks',
            type: 'relation',
            options: [],
            relation: 'tasks',
            backProp: 'blockedBy',
          },
          {
            id: 'blockedBy',
            name: 'Blocked by',
            type: 'relation',
            options: [],
            relation: 'tasks',
            backProp: 'blocks',
          },
        ],
        views: [],
      },
    });
    const prior = state([
      tasks,
      page('a', 'A', { parentId: 'tasks', properties: { blocks: ['B'], blockedBy: [] } }),
      page('b', 'B', { parentId: 'tasks', properties: { blocks: [], blockedBy: ['A'] } }),
      page('b2', 'B', { parentId: 'tasks', properties: { blocks: [], blockedBy: [] } }),
    ]);
    const next = duplicate(prior, 'a');
    // the copy blocks B by title, so both B rows learn its name — the
    // title-keyed twin behaviour a created row already has
    expect(backRelationUpdates(prior, next, ['copy'])).toEqual(
      expect.arrayContaining([
        { id: 'b', values: { blockedBy: ['A', 'A (copy)'] } },
        { id: 'b2', values: { blockedBy: ['A (copy)'] } },
      ]),
    );
    // a batch rename of the target still rewrites the copy's value
    const renamed: WorkspaceState = {
      ...next,
      pages: {
        ...next.pages,
        b: { ...next.pages.b!, title: 'Bee' },
        b2: { ...next.pages.b2!, trashedAt: 1 },
      },
    };
    expect(relationRenameUpdates(next, renamed, ['b'])).toEqual(
      expect.arrayContaining([{ id: 'copy', values: { blocks: ['Bee'] } }]),
    );
    // a copy of a canvas copy is still a canvas, archived or not
    const board = state([page('board', 'Board', { kind: 'canvas', archivedAt: 5 })], {
      board: canvasDoc({ nodes: [], edges: [] }),
    });
    const once = duplicate(board, 'board');
    const twice = duplicate(once, 'copy', 'copy2');
    expect(twice.pages.copy2!.kind).toBe('canvas');
    expect(twice.pages.copy2!.archivedAt).toBeNull();
    expect(twice.pages.copy2!.title).toBe('Board (copy) (copy)');
  });

  it('guard: journal and templates containers duplicate as plain pages', () => {
    const prior = state([
      page('journal', 'Journal', { kind: 'journal' }),
      page('templates', 'Templates', { kind: 'templates' }),
    ]);
    expect(duplicate(prior, 'journal').pages.copy!.kind).toBe('page');
    expect(duplicate(prior, 'templates', 'copy2').pages.copy2!.kind).toBe('page');
  });
});
