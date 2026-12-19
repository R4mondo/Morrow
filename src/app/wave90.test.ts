// @vitest-environment happy-dom
// wave90: propertyTypes.ts (never attacked before; grep of all karpathy-wave
// ledgers shows it only as a wave89 candidate mention). Encoded promise: the
// type picked for a property is kept for the whole vault. Property identity
// in this app is case-insensitive: frontmatter findKey matches "ignoring
// case like obsidian", addKey rejects a name another property already has in
// any case, and tagColors lowercases its vault-wide keys. But propertyTypes
// keyed its record by the exact spelling, so "Status" picked as a select on
// one page left "status" on another page as plain text, a file carrying both
// spellings kept two types for one property, and clearing "STATUS" left the
// "Status" entry alive to resurrect the type.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PropertyTypesModule from './propertyTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const disk = vi.hoisted(() => ({ text: null as string | null }));

vi.mock('./platform/desktop', () => ({
  desktop: {
    vault: {
      readText: async () => disk.text,
      apply: async (ops: Array<{ op: string; path: string; text?: string }>) => {
        for (const op of ops)
          if (op.op === 'write' && op.path === '.morrow/property-types.json') disk.text = op.text ?? null;
      },
    },
  },
}));

let mod: typeof PropertyTypesModule;
let seen: Record<string, string> = {};
let root: Root | null = null;

async function probe() {
  function Probe() {
    seen = mod.usePropertyTypes();
    return null;
  }
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(createElement(Probe)));
  // let the file load land
  await act(async () => {});
}

const chosenFor = (key: string) => seen[key.toLowerCase()];
const onDisk = () => JSON.parse(disk.text!).types as Record<string, string>;

beforeEach(async () => {
  disk.text = null;
  seen = {};
  vi.resetModules();
  mod = await import('./propertyTypes');
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
});

describe('wave90 property type case variants', () => {
  it('A1 a type picked as Status is the type of status and STATUS too', async () => {
    await probe();
    await act(async () => mod.setPropertyType('Status', 'select'));
    expect(chosenFor('status')).toBe('select');
    expect(chosenFor('STATUS')).toBe('select');
    expect(onDisk()).toEqual({ status: 'select' });
  });

  it('A2 a file carrying both spellings loads as one property, last wins', async () => {
    disk.text = JSON.stringify({ types: { Status: 'select', status: 'url', Owner: 'text' } });
    await probe();
    expect(seen).toEqual({ status: 'url', owner: 'text' });
    // and picking another type does not write the split back to disk
    await act(async () => mod.setPropertyType('Priority', 'select'));
    expect(onDisk()).toEqual({ status: 'url', owner: 'text', priority: 'select' });
  });

  it('A3 clearing one spelling clears the property, nothing resurrects', async () => {
    await probe();
    await act(async () => mod.setPropertyType('Status', 'select'));
    await act(async () => mod.setPropertyType('STATUS', null));
    expect(chosenFor('status')).toBeUndefined();
    expect(onDisk()).toEqual({});
  });

  it('B1 invalid values in the file are dropped, valid ones kept', async () => {
    disk.text = JSON.stringify({ types: { status: 'select', bogus: 'number', n: 7 } });
    await probe();
    expect(seen).toEqual({ status: 'select' });
  });

  it('B2 a prototype-member property name still works as data', async () => {
    await probe();
    await act(async () => mod.setPropertyType('toString', 'url'));
    expect(chosenFor('tostring')).toBe('url');
    expect(onDisk()).toEqual({ tostring: 'url' });
    await act(async () => mod.setPropertyType('toString', null));
    expect(onDisk()).toEqual({});
  });

  it('B3 picking for one property keeps the others already on disk', async () => {
    disk.text = JSON.stringify({ types: { status: 'select' } });
    await probe();
    await act(async () => mod.setPropertyType('owner', 'url'));
    expect(onDisk()).toEqual({ status: 'select', owner: 'url' });
  });
});

describe('wave90 second wave, other angles', () => {
  it('C1 names with spaces and non-ascii case fold the same way', async () => {
    await probe();
    await act(async () => mod.setPropertyType('Review Status', 'select'));
    await act(async () => mod.setPropertyType('Änderung', 'url'));
    expect(chosenFor('review status')).toBe('select');
    expect(chosenFor('änderung')).toBe('url');
    expect(onDisk()).toEqual({ 'review status': 'select', änderung: 'url' });
  });

  it('C2 a hand-edited __proto__ entry loads as data and survives a rewrite', async () => {
    disk.text = JSON.stringify({ types: { ['__proto__']: 'select', status: 'url' } });
    await probe();
    expect(seen['__proto__']).toBe('select');
    await act(async () => mod.setPropertyType('owner', 'text'));
    expect(onDisk()).toEqual({ ['__proto__']: 'select', status: 'url', owner: 'text' });
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it('C3 two picks in flight for different properties both land', async () => {
    disk.text = JSON.stringify({ types: { status: 'select' } });
    await probe();
    await act(async () => {
      await Promise.all([mod.setPropertyType('Owner', 'url'), mod.setPropertyType('PRIORITY', 'select')]);
    });
    expect(onDisk()).toEqual({ status: 'select', owner: 'url', priority: 'select' });
  });

  it('C4 a fresh load from the written file keeps the folded type', async () => {
    await probe();
    await act(async () => mod.setPropertyType('Status', 'select'));
    if (root) await act(async () => root!.unmount());
    root = null;
    vi.resetModules();
    mod = await import('./propertyTypes');
    await probe();
    expect(chosenFor('STATUS')).toBe('select');
  });
});
