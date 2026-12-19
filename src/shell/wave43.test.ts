// wave43 (kimi26): wave42 uncertain (2)(3). movePage put the moved
// page's setFields (and any columns/options learned from its
// frontmatter) in the same runAll as page.move, so moving a locked
// page into/out of a database failed whole even though page.move
// itself is allowed for unreadable pages and adoption can defer to
// unlock (readFile takeProperties) — and a locked-in-session page's
// retained extra taught the schema columns. turnIntoDatabase did
// the same with a locked subpage: conversion failed in-session
// while locked-at-load (no extra) converted fine. unlockPage
// dropped readFile's read.database, so a select value the schema
// had not seen became a dangling option id whose extra key was
// already deleted; the next save wrote nothing for it (value lost),
// while load (mutates parent) and external change (applies
// read.database) both keep the option.
import { describe, expect, it } from 'vitest';
import { movePage, turnIntoDatabase } from '../app/operations';
import { clearPropertyHistory, getState, setSession } from '../app/workspace';
import { emptyDoc, newPageMeta } from '../core/model';
import type { PageId, PageMeta, PropDef } from '../core/model';
import { ok } from '../core/result';
import { MemoryVault } from '../storage/memoryVault';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';

const db = (id: string, properties: PropDef[] = []) =>
  newPageMeta({ id, parentId: null, title: id, kind: 'database', database: { properties, views: [] } });
const page = (id: string, parentId: PageId | null, extra: Record<string, unknown> = {}) =>
  newPageMeta({ id, parentId, title: id, extra });

async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((entry) => [entry.id, emptyDoc()])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: () => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}

describe('wave43 move/convert/unlock defer unreadable adoption instead of failing or losing', () => {
  it('moving a locked page into a database lands the move, teaches no columns', async () => {
    await open([db('clients'), page('acme', null, { Stage: 'SecretStage' })], ['acme']);
    expect(movePage('acme', 'clients')).toBe(true);
    expect(getState().pages.acme!.parentId).toBe('clients');
    // no column learned from the locked page's retained frontmatter;
    // it stays put for adoption when the page is read again
    expect(getState().pages.clients!.database!.properties).toEqual([]);
    expect(getState().pages.acme!.extra).toEqual({ Stage: 'SecretStage' });

    // locked at load (no extra) must land the same way
    await open([db('clients'), page('acme', null)], ['acme']);
    expect(movePage('acme', 'clients')).toBe(true);
    expect(getState().pages.acme!.parentId).toBe('clients');
  });

  it('moving a locked row out of / between databases lands; readable row still adopts', async () => {
    const status: PropDef = { id: 'status', name: 'Status', type: 'select', options: [] };
    await open(
      [db('clients', [status]), db('projects'), { ...page('acme', 'clients'), properties: { status: 'x' } }],
      ['acme'],
    );
    expect(movePage('acme', null)).toBe(true);
    expect(getState().pages.acme!.parentId).toBeNull();

    await open(
      [db('clients', [status]), db('projects'), page('acme', 'clients', { Stage: 'Secret' })],
      ['acme'],
    );
    expect(movePage('acme', 'projects')).toBe(true);
    expect(getState().pages.acme!.parentId).toBe('projects');
    expect(getState().pages.projects!.database!.properties).toEqual([]);

    // guard: a readable page moving in still adopts and teaches columns
    await open([db('clients'), page('acme', null, { Stage: 'Open' })]);
    expect(movePage('acme', 'clients')).toBe(true);
    const prop = getState().pages.clients!.database!.properties[0]!;
    expect(prop.name).toBe('Stage');
    expect(getState().pages.acme!.properties[prop.id]).toBe('Open');
    expect(getState().pages.acme!.extra).toEqual({});

    // re-attack: destination database unreadable — the move lands,
    // conversion defers instead of failing on database.set
    await open([db('clients'), page('acme', null, { Stage: 'Open' })], ['clients']);
    expect(movePage('acme', 'clients')).toBe(true);
    expect(getState().pages.acme!.parentId).toBe('clients');
    expect(getState().pages.acme!.extra).toEqual({ Stage: 'Open' });
    expect(getState().pages.clients!.database!.properties).toEqual([]);
  });

  it('turnIntoDatabase with a locked subpage converts from readable rows only', async () => {
    await open(
      [
        page('books', null),
        page('dune', 'books', { status: 'Read', secret: 'Hidden' }),
        page('emma', 'books', { status: 'Reading' }),
      ],
      ['dune'],
    );
    turnIntoDatabase('books');
    expect(getState().pages.books!.kind).toBe('database');
    const props = getState().pages.books!.database!.properties;
    // columns/options from readable rows only; locked row untouched
    expect(props.map((prop) => prop.name)).toEqual(['status']);
    expect(getState().pages.emma!.properties[props[0]!.id]).toBe('Reading');
    expect(getState().pages.emma!.extra).toEqual({});
    expect(getState().pages.dune!.extra).toEqual({ status: 'Read', secret: 'Hidden' });

    // every subpage locked: conversion still lands on the fallback
    // schema, as it does locked-at-load
    await open([page('books', null), page('dune', 'books', { status: 'Read' })], ['dune']);
    turnIntoDatabase('books');
    expect(getState().pages.books!.kind).toBe('database');
    expect(getState().pages.dune!.extra).toEqual({ status: 'Read' });

    // guard: the page itself unreadable is its own conversion —
    // refused whole, kind unchanged (turnIntoPage wave22 parity)
    await open([page('books', null), page('dune', 'books', { status: 'Read' })], ['books']);
    turnIntoDatabase('books');
    expect(getState().pages.books!.kind).toBe('page');
    expect(getState().pages.dune!.extra).toEqual({ status: 'Read' });
  });

  it('unlock keeps a select option the schema had not seen, and it survives a save', async () => {
    let counter = 0;
    const vault = new MemoryVault({
      'Clients.md':
        '---\nkind: database\ndatabase:\n  properties:\n    - id: status\n      name: Status\n      type: select\n      options:\n        - id: open\n          name: Open\n          color: gray\n  views: []\n---\n',
      'Clients/Acme.md': '---\nStatus: SecretStage\n---\nAcme body\n',
    });
    const openVault = async () => {
      const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `w43-${++counter}`), {
        delayMs: 0,
      });
      if (!opened.ok) throw new Error(opened.error);
      return opened.value;
    };
    const session = await openVault();
    const acme = Object.values(session.getState().pages).find((entry) => entry.title === 'Acme')!;
    // load learned SecretStage; protect the row, then drop the option
    // from the schema while it is locked (the wave42 rename path)
    expect((await session.protectPage(acme.id, 'hunter2 but longer')).ok).toBe(true);
    await session.lockPage(acme.id);
    const clients = Object.values(session.getState().pages).find((entry) => entry.title === 'Clients')!;
    const stripped = {
      ...clients.database!,
      properties: clients.database!.properties.map((prop) => ({
        ...prop,
        options: prop.options.filter((option) => option.name === 'Open'),
      })),
    };
    expect(session.execute({ type: 'database.set', id: clients.id, database: stripped, now: 2 }).ok).toBe(
      true,
    );
    expect(await session.flush()).toBe(true);

    expect((await session.unlockPage(acme.id, 'hunter2 but longer')).ok).toBe(true);
    const schema = session.getState().pages[clients.id]!.database!.properties[0]!;
    const value = session.getState().pages[acme.id]!.properties.status;
    // the option is back in the schema and the row points at it
    expect(schema.options.map((option) => option.name)).toContain('SecretStage');
    expect(schema.options.find((option) => option.id === value)?.name).toBe('SecretStage');
    expect(session.getState().pages[acme.id]!.extra).toEqual({});

    // a save after unlock must not drop the value from the ciphertext
    expect(
      session.execute({
        type: 'page.setDoc',
        id: acme.id,
        doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Edited' }] }] },
        now: 3,
      }).ok,
    ).toBe(true);
    expect(await session.flush()).toBe(true);
    await session.lockPage(acme.id);
    expect((await session.unlockPage(acme.id, 'hunter2 but longer')).ok).toBe(true);
    const again = session.getState().pages[clients.id]!.database!.properties[0]!;
    const againValue = session.getState().pages[acme.id]!.properties.status;
    expect(again.options.find((option) => option.id === againValue)?.name).toBe('SecretStage');
    await session.close();
  });
});
