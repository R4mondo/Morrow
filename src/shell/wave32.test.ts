// wave32 (kimi26): repeat-into path references follow a move.
// Attack first: RepeatBar writes repeat-into as the full title path
// [[Work/Meetings]] and pageAtPath resolves exact-path first, then by
// basename. Moving the page or an ancestor breaks the exact path, so
// the basename fallback lands on a same-named page elsewhere and the
// recurrence silently creates its pages in the wrong place — the move
// twin of the wave31 ancestor rename. A batch swap of two same-named
// pages steals it the other way: the written path now names the other
// page exactly. Doc path-form targets are different: resolveLinkTarget
// never resolves by path (title, then basename), so a move cannot
// change where they land; templateFor names a title only. Both pinned.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { PageMeta, WorkspaceState } from '../core/model';
import { pageAtPath, recurrenceOf } from '../core/recurring';
import { resolveLinkTarget } from '../core/search';
import { wikiMoveUpdates } from '../core/renameLinks';

const page = (id: string, title: string, fields: Partial<PageMeta> = {}) =>
  newPageMeta({ id, parentId: null, title, ...fields });
const state = (pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((entry) => [entry.id, entry])),
  docs: {},
});
const moved = (prior: WorkspaceState, ...pairs: Array<[string, string | null]>): WorkspaceState => ({
  ...prior,
  pages: {
    ...prior.pages,
    ...Object.fromEntries(pairs.map(([id, parentId]) => [id, { ...prior.pages[id]!, parentId }])),
  },
});
const holder = (into: string, fields: Partial<PageMeta> = {}) =>
  page('review', 'Weekly review', { extra: { repeat: 'weekly', 'repeat-into': into }, ...fields });
const applied = (next: WorkspaceState, updates: ReturnType<typeof wikiMoveUpdates>): WorkspaceState => ({
  ...next,
  pages: {
    ...next.pages,
    ...Object.fromEntries(updates.extras.map(({ id, extra }) => [id, { ...next.pages[id]!, extra }])),
  },
});

describe('wave32 repeat-into follows a move', () => {
  it('moving the page itself: the stale path is stolen by a same-named twin', () => {
    const prior = state([
      holder('[[Work/Meetings]]'),
      page('other', 'Meetings'),
      page('work', 'Work'),
      page('home', 'Home'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    expect(pageAtPath(prior, '[[Work/Meetings]]')).toBe('meetings');
    const next = moved(prior, ['meetings', 'home']);
    // exact path gone, basename fallback takes the first Meetings: the twin
    expect(pageAtPath(next, '[[Work/Meetings]]')).toBe('other');
    const updates = wikiMoveUpdates(prior, next, ['meetings']);
    expect(updates.extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Home/Meetings]]' } },
    ]);
    expect(recurrenceOf(applied(next, updates), applied(next, updates).pages.review!)?.into).toBe('meetings');
  });

  it('moving an ancestor, and moving the page to the root, rewrite the path whole', () => {
    const prior = state([
      holder('[[Work/Meetings]]'),
      page('other', 'Meetings'),
      page('archive', 'Archive'),
      page('work', 'Work'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    let next = moved(prior, ['work', 'archive']);
    expect(pageAtPath(next, '[[Work/Meetings]]')).toBe('other');
    expect(wikiMoveUpdates(prior, next, ['work']).extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Archive/Work/Meetings]]' } },
    ]);
    next = moved(prior, ['meetings', null]);
    expect(wikiMoveUpdates(prior, next, ['meetings']).extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Meetings]]' } },
    ]);
  });

  it('plain form: moving the page under a parent lets a twin steal the exact name', () => {
    const prior = state([
      holder('[[Meetings]]'),
      page('twin', 'Meetings', { parentId: 'home' }),
      page('home', 'Home'),
      page('work', 'Work'),
      page('meetings', 'Meetings'),
    ]);
    expect(pageAtPath(prior, '[[Meetings]]')).toBe('meetings');
    const next = moved(prior, ['meetings', 'work']);
    expect(pageAtPath(next, '[[Meetings]]')).toBe('twin');
    expect(wikiMoveUpdates(prior, next, ['meetings']).extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Work/Meetings]]' } },
    ]);
  });

  it('a batch swap of two same-named pages crosses both references', () => {
    const prior = state([
      holder('[[Work/Meetings]]'),
      page('review2', 'Monthly review', { extra: { 'repeat-into': '[[Home/Meetings]]' } }),
      page('work', 'Work'),
      page('home', 'Home'),
      page('a', 'Meetings', { parentId: 'work' }),
      page('b', 'Meetings', { parentId: 'home' }),
    ]);
    const next = moved(prior, ['a', 'home'], ['b', 'work']);
    // the written paths now name the other page exactly
    expect(pageAtPath(next, '[[Work/Meetings]]')).toBe('b');
    expect(pageAtPath(next, '[[Home/Meetings]]')).toBe('a');
    const updates = wikiMoveUpdates(prior, next, ['a', 'b']);
    expect(Object.fromEntries(updates.extras.map((entry) => [entry.id, entry.extra]))).toEqual({
      review: { repeat: 'weekly', 'repeat-into': '[[Home/Meetings]]' },
      review2: { 'repeat-into': '[[Work/Meetings]]' },
    });
  });

  it('batch ancestor+page moves land on the final path in one rewrite', () => {
    const prior = state([
      holder('[[Work/Meetings]]'),
      page('archive', 'Archive'),
      page('home', 'Home'),
      page('work', 'Work'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    const next = moved(prior, ['work', 'archive'], ['meetings', 'home']);
    expect(wikiMoveUpdates(prior, next, ['work', 'meetings']).extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Home/Meetings]]' } },
    ]);
  });

  it('alias, bare shape and key spelling are kept; trashed holders follow', () => {
    const prior = state([
      page('review', 'Weekly review', { extra: { 'Repeat-Into': '[[Work/Meetings|the sync]]' } }),
      page('bare', 'Bare review', { extra: { 'repeat-into': 'Work/Meetings' } }),
      page('bin', 'Bin review', { trashedAt: 5, extra: { 'repeat-into': '[[Work/Meetings]]' } }),
      page('vault', 'Vault review', { encrypted: true, extra: { 'repeat-into': '[[Work/Meetings]]' } }),
      page('work', 'Work'),
      page('home', 'Home'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    const next = moved(prior, ['meetings', 'home']);
    const byId = Object.fromEntries(
      wikiMoveUpdates(prior, next, ['meetings']).extras.map((entry) => [entry.id, entry.extra]),
    );
    expect(byId.review).toEqual({ 'Repeat-Into': '[[Home/Meetings|the sync]]' });
    expect(byId.bare).toEqual({ 'repeat-into': 'Home/Meetings' });
    expect(byId.bin).toEqual({ 'repeat-into': '[[Home/Meetings]]' });
    expect(byId.vault).toBeUndefined();
  });

  it('excluded: plain form still resolving, reorder, unrelated move, unresolved, trashed target', () => {
    const prior = state([
      holder('[[Meetings]]'),
      page('work', 'Work'),
      page('home', 'Home'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    // ancestor moves but the plain name still lands on the same page
    expect(wikiMoveUpdates(prior, moved(prior, ['work', 'home']), ['work']).extras).toEqual([]);
    // a move that changes no parent (reorder) changes no path
    expect(wikiMoveUpdates(prior, prior, ['meetings']).extras).toEqual([]);
    // an unrelated page moving does not touch the reference
    expect(wikiMoveUpdates(prior, moved(prior, ['home', 'work']), ['home']).extras).toEqual([]);
    // never resolved before the move: becoming valid is the writer's intent
    const dangling = state([holder('[[Home/Meetings]]'), page('home', 'Home'), page('meetings', 'Meetings')]);
    expect(pageAtPath(dangling, '[[Home/Meetings]]')).toBe('meetings');
    const nowhere = state([holder('[[Nowhere/Meetings]]'), page('home', 'Home')]);
    expect(wikiMoveUpdates(nowhere, moved(nowhere, ['home', null]), ['home']).extras).toEqual([]);
    // the target itself leaves the live tree in the same batch: no rewrite
    const trashed: WorkspaceState = {
      ...moved(prior, ['meetings', 'home']),
      pages: {
        ...moved(prior, ['meetings', 'home']).pages,
        meetings: { ...prior.pages.meetings!, parentId: 'home', trashedAt: 9 },
      },
    };
    expect(wikiMoveUpdates(prior, trashed, ['meetings']).extras).toEqual([]);
  });

  it('excluded: doc path-form targets and templateFor are move-invariant', () => {
    const prior = state([
      page('tpl', 'Row template', { extra: { templateFor: '[[Shows]]' } }),
      page('shows', 'Shows', { kind: 'database', database: { properties: [], views: [] } }),
      page('other', 'Meetings'),
      page('work', 'Work'),
      page('home', 'Home'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    // the prefix never took part: basename resolution, before and after
    expect(resolveLinkTarget(prior, 'Work/Meetings')).toBe('other');
    const next = moved(prior, ['meetings', 'home'], ['shows', 'home']);
    expect(resolveLinkTarget(next, 'Work/Meetings')).toBe('other');
    expect(resolveLinkTarget(next, 'Meetings')).toBe(resolveLinkTarget(prior, 'Meetings'));
    expect(wikiMoveUpdates(prior, next, ['meetings', 'shows']).extras).toEqual([]);
  });

  it('duplicate identical paths cannot be told apart by any rewrite: left alone', () => {
    const prior = state([
      holder('[[Work/Meetings]]'),
      page('twin', 'Meetings', { parentId: 'home' }),
      page('home', 'Home'),
      page('work', 'Work'),
      page('work2', 'Work'),
      page('meetings', 'Meetings', { parentId: 'work' }),
    ]);
    expect(pageAtPath(prior, '[[Work/Meetings]]')).toBe('meetings');
    const next = moved(prior, ['twin', 'work2']);
    // both are Work/Meetings now and the twin comes first: no path
    // string names the original page, so nothing is rewritten
    expect(pageAtPath(next, '[[Work/Meetings]]')).toBe('twin');
    expect(wikiMoveUpdates(prior, next, ['twin']).extras).toEqual([]);
  });

  it('re-attack: rename+move in one batch builds on the rename rewrite, not over it', () => {
    const prior = state([
      holder('[[Meetings]]'),
      page('twin', 'Syncs', { parentId: 'home' }),
      page('home', 'Home'),
      page('work', 'Work'),
      page('meetings', 'Meetings'),
    ]);
    // rename sync already ran: the holder now says [[Syncs]], the page
    // is Syncs under Work, and the plain name is stolen by the twin
    const next: WorkspaceState = {
      pages: {
        ...prior.pages,
        review: { ...prior.pages.review!, extra: { repeat: 'weekly', 'repeat-into': '[[Syncs]]' } },
        meetings: { ...prior.pages.meetings!, title: 'Syncs', parentId: 'work' },
      },
      docs: {},
    };
    expect(pageAtPath(next, '[[Syncs]]')).toBe('twin');
    expect(wikiMoveUpdates(prior, next, ['meetings']).extras).toEqual([
      { id: 'review', extra: { repeat: 'weekly', 'repeat-into': '[[Work/Syncs]]' } },
    ]);
    // but a value retargeted elsewhere in the batch is the writer's
    const retargeted: WorkspaceState = {
      ...next,
      pages: {
        ...next.pages,
        review: { ...next.pages.review!, extra: { repeat: 'weekly', 'repeat-into': '[[Home/Syncs]]' } },
      },
    };
    expect(wikiMoveUpdates(prior, retargeted, ['meetings']).extras).toEqual([]);
  });

  it('re-attack: deep nesting, self reference, encrypted target, Untitled, folded path', () => {
    const prior = state([
      holder('[[a/b/Gärden]]'),
      page('self', 'Loop', { extra: { 'repeat-into': '[[Loop]]' } }),
      page('a', 'A'),
      page('b', 'B', { parentId: 'a' }),
      page('garden', 'Gärden', { parentId: 'b', encrypted: true }),
      page('blank', '', { parentId: 'a' }),
      page('into-blank', 'Into blank', { extra: { 'repeat-into': '[[A/Untitled]]' } }),
      page('home', 'Home'),
    ]);
    const next = moved(prior, ['a', 'home'], ['self', 'home']);
    const byId = Object.fromEntries(
      wikiMoveUpdates(prior, next, ['a', 'self']).extras.map((entry) => [entry.id, entry.extra]),
    );
    expect(byId.review).toEqual({ repeat: 'weekly', 'repeat-into': '[[Home/A/B/Gärden]]' });
    // plain self reference still lands on itself after the move: shape kept
    expect(byId.self).toBeUndefined();
    expect(byId['into-blank']).toEqual({ 'repeat-into': '[[Home/A/Untitled]]' });
  });

  it('workspace wires move commands through the rewrite', () => {
    const workspace = readFileSync('src/app/workspace.ts', 'utf8');
    expect(workspace).toMatch(/wikiMoveUpdates\(prior, getState\(\), ids\)/);
    expect(workspace).toMatch(/command\.type === 'page\.move'/);
  });
});
