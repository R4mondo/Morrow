// Wave 17 (kimi26): the caps wave16 left for recon — frontmatter extra
// 200 keys, automations 50, select options derived from values 200,
// preferences slices. Verified definite silent loss: a vault page with
// >200 frontmatter keys loses the overflow on the first property edit
// (command normalizeExtra truncates, the vault write then deletes the
// missing keys from the file); a 51st automation (UI creation is
// uncapped) is sliced away by normalize on the next database edit or
// reload and the next save persists the loss, its formula cut at 2000
// chars the same way; converting a text column with >200 distinct
// values to select nulls every row past the 200th option; reminders
// (>500), sidebar sections (>50 / >500 pages) and imported calendars
// (>30 / >5000 events) are sliced on read and the next save persists
// it. Plus kept-card promotion: kept items that now fit under the
// canvas caps should show again instead of staying hidden forever.
// Each test was red before its fix (guards marked).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeAutomations } from '../core/automations';
import { canvasDoc, canvasFromDoc, readCanvas } from '../core/canvas';
import { applyCommand } from '../core/commands';
import { convertValue, optionsFromValues } from '../core/database';
import { readWorkspace } from '../core/migrations';
import { SCHEMA_VERSION, emptyWorkspace } from '../core/model';
import type { PageMeta, PropDef, WorkspaceState } from '../core/model';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const page = (extra: Record<string, unknown>): PageMeta =>
  ({
    id: 'p1',
    parentId: null,
    title: 'P',
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags: [],
    properties: {},
    extra,
    database: null,
    cover: null,
    encrypted: false,
  }) as PageMeta;

const stateWith = (p: PageMeta): WorkspaceState => ({
  ...emptyWorkspace(),
  pages: { [p.id]: p },
  docs: { [p.id]: { type: 'doc', content: [{ type: 'paragraph' }] } },
});

const manyKeys = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`key${i}`, `value ${i}`]));

describe('frontmatter extra past the key cap is not silently dropped', () => {
  it('editing one property keeps the other 2499 keys the vault file had', () => {
    const extra = manyKeys(2500);
    const result = applyCommand(stateWith(page(extra)), {
      type: 'page.setFields',
      id: 'p1',
      now: 2,
      extra: { ...extra, key0: 'edited' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.value.state.pages.p1!.extra;
    expect(Object.keys(next)).toHaveLength(2500);
    expect(next.key0).toBe('edited');
    expect(next.key2499).toBe('value 2499');
  });

  it('unchanged deep and long values ride through an unrelated edit verbatim', () => {
    let deep: Record<string, unknown> = { leaf: 'kept' };
    for (let i = 0; i < 12; i++) deep = { [`level${i}`]: deep };
    const extra = { deep, long: Array.from({ length: 1500 }, (_, i) => i), note: 'a' };
    const result = applyCommand(stateWith(page(extra)), {
      type: 'page.setFields',
      id: 'p1',
      now: 2,
      extra: { ...extra, note: 'b' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.value.state.pages.p1!.extra;
    expect(next.deep).toEqual(deep);
    expect(next.long).toHaveLength(1500);
  });

  it('guard: explicit deletion still deletes, new hostile keys still refused', () => {
    const extra = manyKeys(2500);
    const { key2499: _dropped, ...rest } = extra;
    const result = applyCommand(stateWith(page(extra)), {
      type: 'page.setFields',
      id: 'p1',
      now: 2,
      extra: { ...rest, title: 'hijack', ['__proto__']: { polluted: true } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.value.state.pages.p1!.extra;
    expect(next.key2499).toBeUndefined();
    expect(next.title).toBeUndefined();
    expect(Object.keys(next)).toHaveLength(2499);
  });

  it('a backup/workspace load that truncates extra says so in problems', () => {
    const record = { ...page(manyKeys(2500)), database: null };
    const result = readWorkspace(SCHEMA_VERSION, {
      pages: [record],
      docs: { p1: { type: 'doc', content: [{ type: 'paragraph' }] } },
    } as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.problems.some((problem) => /properties/i.test(problem))).toBe(true);
  });
});

describe('automations past 50 and long formulas survive', () => {
  const automation = (i: number) => ({
    id: `a${i}`,
    when: { prop: 'status', value: 'done' },
    then: { prop: 'finished', value: 'today' },
  });

  it('normalize keeps every automation the panel let the user create', () => {
    expect(normalizeAutomations(Array.from({ length: 60 }, (_, i) => automation(i)))).toHaveLength(60);
  });

  it('a formula longer than 2000 chars is not cut mid-expression', () => {
    const formula = `prop("Hours") * ${'1 + '.repeat(800)}1`;
    const [kept] = normalizeAutomations([
      { id: 'a0', when: { prop: 's', value: true }, then: { prop: 't', value: null, formula } },
    ]);
    expect(kept?.then.formula).toBe(formula);
  });

  it('a formula property longer than 2000 chars is not cut either', () => {
    const formula = `prop("Hours") * ${'1 + '.repeat(800)}1`;
    const database = {
      properties: [{ id: 'f1', name: 'Total', type: 'formula', options: [], formula }],
      views: [],
    };
    const dbPage = { ...page({}), kind: 'database' as const, database } as PageMeta;
    const result = applyCommand(stateWith(dbPage), {
      type: 'database.set',
      id: 'p1',
      now: 2,
      database: { ...database, uniqueNames: true },
    } as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1!.database?.properties[0]?.formula).toBe(formula);
  });

  it('an unrelated database edit does not slice automations away', () => {
    const database = {
      properties: [],
      views: [],
      automations: Array.from({ length: 60 }, (_, i) => automation(i)),
    };
    const dbPage = { ...page({}), kind: 'database' as const, database } as PageMeta;
    const result = applyCommand(stateWith(dbPage), {
      type: 'database.set',
      id: 'p1',
      now: 2,
      database: { ...database, uniqueNames: true },
    } as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.pages.p1!.database?.automations).toHaveLength(60);
  });
});

describe('converting a column to select keeps values past 200 distinct', () => {
  it('every distinct value gets an option and converts non-null', () => {
    const from: PropDef = { id: 'c1', name: 'Status', type: 'text', options: [] };
    const values = Array.from({ length: 250 }, (_, i) => `value ${i}`);
    let seq = 0;
    const options = optionsFromValues(from, values, () => `opt${seq++}`);
    expect(options).toHaveLength(250);
    const to: PropDef = { ...from, type: 'select', options };
    expect(convertValue(from, to, 'value 249')).not.toBeNull();
    expect(convertValue(from, to, 'value 0')).not.toBeNull();
  });
});

describe('kept canvas items promote when they fit again', () => {
  const textNode = (id: string) => ({ id, type: 'text', x: 0, y: 0, width: 100, height: 50, text: id });

  it('a kept card shows again once visible cards drop below the cap', () => {
    const data = readCanvas({ nodes: [textNode('a')], edges: [], keptNodes: [textNode('b')] }, () => null)!;
    expect(data.nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(data.keptNodes).toBeUndefined();
  });

  it('kept edges to promoted cards promote too; dangling and unknown stay kept', () => {
    const data = readCanvas(
      {
        nodes: [textNode('a')],
        edges: [],
        keptNodes: [textNode('b'), { id: 'mystery', type: 'hologram', x: 0, y: 0, width: 1, height: 1 }],
        keptEdges: [
          { id: 'e1', fromNode: 'a', toNode: 'b' },
          { id: 'e2', fromNode: 'a', toNode: 'gone' },
        ],
      },
      () => null,
    )!;
    expect(data.nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(data.edges.map((edge) => edge.id)).toEqual(['e1']);
    expect(data.keptNodes).toHaveLength(1);
    expect(data.keptEdges).toHaveLength(1);
  });

  it('promotion round-trips through the doc (web storage shape)', () => {
    const over = readCanvas(
      {
        nodes: Array.from({ length: 5001 }, (_, i) => textNode(`n${i}`)),
        edges: [],
      },
      () => null,
    )!;
    expect(over.keptNodes).toHaveLength(1);
    // user deletes two visible cards; the doc still carries the kept one
    const trimmed = { ...over, nodes: over.nodes.slice(2) };
    const reopened = canvasFromDoc(canvasDoc(trimmed));
    expect(reopened.nodes).toHaveLength(4999);
    expect(reopened.nodes.some((node) => node.id === 'n5000')).toBe(true);
    expect(reopened.keptNodes).toBeUndefined();
  });

  it('guard: still over the cap, kept stays kept; duplicate ids stay kept', () => {
    const over = readCanvas(
      {
        nodes: Array.from({ length: 5000 }, (_, i) => textNode(`n${i}`)),
        edges: [],
        keptNodes: [textNode('extra'), textNode('n0')],
      },
      () => null,
    )!;
    expect(over.nodes).toHaveLength(5000);
    expect(over.keptNodes).toHaveLength(2);
  });

  it('kept strokes and points promote when the drawing shrinks below caps', () => {
    const data = readCanvas(
      {
        nodes: [
          {
            id: 'ink',
            type: 'drawing',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            strokes: [{ points: [0, 0, 1, 1], width: 3, keptPoints: [2, 2, 3, 3] }],
            keptStrokes: [{ points: [4, 4, 5, 5], width: 3 }],
          },
        ],
        edges: [],
      },
      () => null,
    )!;
    const drawing = data.nodes[0] as Extract<(typeof data.nodes)[number], { type: 'drawing' }>;
    expect(drawing.strokes).toHaveLength(2);
    expect(drawing.keptStrokes).toBeUndefined();
    expect(drawing.strokes[0]!.points).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(drawing.strokes[0]!.keptPoints).toBeUndefined();
  });
});

describe('re-attack: promotion and conversion from other angles', () => {
  const textNode = (id: string) => ({ id, type: 'text', x: 0, y: 0, width: 100, height: 50, text: id });

  it('kept page and file cards promote, resolving files like visible ones', () => {
    const data = readCanvas(
      {
        nodes: [textNode('a')],
        edges: [{ id: 'e1', fromNode: 'a', toNode: 'b' }],
        keptNodes: [
          { id: 'b', type: 'page', pageId: 'page-b', x: 0, y: 0, width: 100, height: 50 },
          { id: 'c', type: 'file', file: 'Notes/C.md', x: 0, y: 0, width: 100, height: 50 },
        ],
      },
      (file) => (file === 'Notes/C.md' ? 'page-c' : null),
    )!;
    expect(data.nodes.map((node) => node.id)).toEqual(['a', 'b', 'c']);
    expect(data.edges.map((edge) => edge.id)).toEqual(['e1']);
    expect(data.keptNodes).toBeUndefined();
  });

  it('multiSelect conversion past 200 distinct parts keeps every part', () => {
    const from: PropDef = { id: 'c1', name: 'Tags', type: 'text', options: [] };
    const values = [Array.from({ length: 250 }, (_, i) => `tag ${i}`).join(', ')];
    let seq = 0;
    const options = optionsFromValues(from, values, () => `opt${seq++}`);
    expect(options).toHaveLength(250);
    const to: PropDef = { ...from, type: 'multiSelect', options };
    const converted = convertValue(from, to, values[0]!);
    expect(Array.isArray(converted) && converted).toHaveLength(250);
  });

  it('guard: invalid automations are still refused, valid neighbours kept', () => {
    const kept = normalizeAutomations([
      { id: 'ok', when: { prop: 's', value: true }, then: { prop: 't', value: null } },
      { id: 42, when: { prop: 's', value: true }, then: { prop: 't', value: null } },
      'junk',
      { id: 'bad', when: { prop: 's' }, then: { prop: 't', value: null } },
    ]);
    expect(kept.map((item) => item.id)).toEqual(['ok']);
  });
});

describe('user config slices do not persist a truncated read', () => {
  it('reminders are not sliced at 500 in preferences read', () => {
    const source = read('src/app/platform/preferences.ts');
    const reminders = source.slice(source.indexOf('reminders:'), source.indexOf('trashDays:'));
    expect(reminders).not.toContain('.slice(0, 500)');
  });

  it('sidebar sections are not sliced at 50 sections / 500 pages', () => {
    const source = read('src/app/sidebarSections.ts');
    expect(source).not.toContain('.slice(0, 50)');
    expect(source).not.toContain('.slice(0, 500)');
  });

  it('imported calendars are not sliced at 30 / 5000 events', () => {
    const source = read('src/app/calendars.ts');
    expect(source).not.toContain('.slice(0, 30)');
    expect(source).not.toContain('.slice(0, MAX_EVENTS)');
  });
});
