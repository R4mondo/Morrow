// Patrol 1152 P1/P2 residual (kimi26): docx fractional colspan
// dropped a cell (round vs serialize floor) and webEmbed height /
// colwidth were uncapped; MCP prepare() ran outside the recorded
// try (switch-off attempts unlogged, registry written before the
// disclosure line) and daily-standup swallowed a broken log;
// outline dropped linkMention/dateMention headings and pageLink
// with an empty label; history snapshots carried no tags (an L1
// stamp + #l3 tag version quoted at L1) and neither MCP nor the
// assistant carrier-scanned history; trashed pages still previewed
// versions; refreshCalendars outcome said "nothing imported" after
// fetching and concurrent refreshes double-fetched/double-logged.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { docToDocx } from '../core/docx';
import { docToMarkdown } from '../core/markdown/serialize';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import { ok } from '../core/result';
import { recordedRead } from '../mcp/handler';
import { registerMcpPrompts } from '../mcp/prompts';
import { McpVaultManager } from '../mcp/vault';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { questionLevel } from './ai';
import { outlineHeadings } from './inlineRevision';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');
const text = (value: string): DocNode => ({ type: 'text', text: value });
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });

describe('docx/serialize numeric caps', () => {
  it('fractional colspan floors like serialize, no cell dropped', () => {
    const cell = (value: string, colspan?: number): DocNode => ({
      type: 'tableCell',
      attrs: colspan === undefined ? {} : { colspan },
      content: [para(text(value))],
    });
    const table: DocNode = {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('A', 1.5), cell('B'), cell('C')] },
        { type: 'tableRow', content: [cell('D', 2.5), cell('E'), cell('F')] },
      ],
    };
    const xml = String(
      docToDocx(doc(table), { title: 'T', picture: () => null, titleOf: () => null })[
        'word/document.xml'
      ],
    );
    for (const value of ['A', 'B', 'C', 'D', 'E', 'F']) expect(xml).toContain(`>${value}<`);
    expect(xml).not.toContain('w:val="3"');
  });

  it('webEmbed height and colwidth are capped', () => {
    const embed = docToMarkdown(
      doc({ type: 'webEmbed', attrs: { src: 'https://example.com', height: 1e21 } }),
      { safeExport: true },
    );
    expect(embed).not.toContain('1e+21');
    expect(embed).toContain('height="10000"');
    const table: DocNode = {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', attrs: { colwidth: [1e21] }, content: [para(text('A'))] },
          ],
        },
      ],
    };
    const out = docToMarkdown(doc(table), { safeExport: true });
    expect(out).not.toContain('1e+21');
    expect(out).toContain('column-widths: 10000');
  });
});

describe('outline mention headings', () => {
  it('linkMention/dateMention/pageLink-empty-label headings count', () => {
    const heading = (...content: DocNode[]): DocNode => ({
      type: 'heading',
      attrs: { level: 2 },
      content,
    });
    const outline = outlineHeadings(
      doc(
        heading({ type: 'linkMention', attrs: { href: 'https://example.com', title: 'Linked' } }),
        heading({ type: 'dateMention', attrs: { date: '2026-12-21' } }),
        heading({ type: 'pageLink', attrs: { label: '', target: 'Target Page' } }),
        heading(text('Plain')),
      ),
    );
    expect(outline.map((h) => h.text)).toEqual(['Linked', '2026-12-21', 'Target Page', 'Plain']);
  });
});

describe('history tag stamps in the carrier', () => {
  const state: WorkspaceState = { pages: {}, docs: {} };
  const quote = 'the settlement reserve figure is exactly four hundred';
  const snap = (tags?: string[]): Snapshot => ({
    id: 's1',
    pageId: 'gone',
    title: 'Gone',
    doc: doc(para(text(quote))),
    createdAt: 1,
    properties: {},
    extra: { classification: 'L1' },
    ...(tags === undefined ? {} : { tags }),
  });
  it('an #l3-tagged version quotes at L3 despite the L1 stamp', () => {
    expect(questionLevel(state, quote, [snap(['l3'])])).toBe('L3');
  });
  it('a pre-tags version fails closed, a recorded-empty one does not', () => {
    expect(questionLevel(state, quote, [snap()])).toBe('L3');
    expect(questionLevel(state, quote, [snap([])])).toBe('L1');
  });
});

describe('trashed version preview', () => {
  it('listSnapshots withholds trashed pages like locked ones', async () => {
    const pages: PageMeta[] = [
      newPageMeta({ id: 'a', parentId: null, title: 'a', trashedAt: 5 }),
      newPageMeta({ id: 'b', parentId: null, title: 'b' }),
    ];
    const snapshots: Snapshot[] = ['a', 'b'].map((pageId) => ({
      id: `snap-${pageId}`,
      pageId,
      title: pageId,
      doc: doc(para(text('old'))),
      createdAt: 1,
      properties: {},
      extra: {},
    }));
    const repository: WorkspaceRepository = {
      load: () =>
        Promise.resolve(
          ok({ pages, docs: { a: doc(), b: doc() }, problems: [], unreadable: [], firstRun: false }),
        ),
      write: () => Promise.resolve(),
      markInitialized: () => Promise.resolve(),
      putFiles: () => Promise.resolve([]),
      getFile: () => Promise.resolve(null),
      listFiles: () => Promise.resolve([]),
      deleteFiles: () => Promise.resolve(),
      listSnapshots: (pageId: PageId) =>
        Promise.resolve(snapshots.filter((s) => s.pageId === pageId)),
      allSnapshots: () => Promise.resolve(snapshots),
      changeSnapshot: () => Promise.resolve(),
      readMeta: () => Promise.resolve(null),
      writeMeta: () => Promise.resolve(),
      close: () => {},
    };
    const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    expect(await opened.value.listSnapshots('a')).toEqual([]);
    expect(await opened.value.listSnapshots('b')).toHaveLength(1);
    await opened.value.close();
  });
});

describe('MCP prepare/disclosure/history', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1152r-'));
    process.env.MORROW_MCP_ENABLED = 'true';
  });
  afterEach(async () => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, content: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content, 'utf8');
  };

  it('a switch-off attempt is disclosure-recorded', async () => {
    await put('Open.md', '---\nclassification: L1\n---\nopen\n');
    const vault = await McpVaultManager.open(dir);
    // app switch on (all platform app-data shapes), vault veto off;
    // the env override would bypass the veto by design
    delete process.env.MORROW_MCP_ENABLED;
    process.env.XDG_CONFIG_HOME = path.join(dir, 'appconfig');
    process.env.HOME = path.join(dir, 'home');
    process.env.APPDATA = path.join(dir, 'appdata');
    await put('appconfig/Morrow/mcp.json', '{"enabled":true}');
    await put('home/Library/Application Support/Morrow/mcp.json', '{"enabled":true}');
    await put('appdata/Morrow/mcp.json', '{"enabled":true}');
    await put('.morrow/mcp.json', '{"enabled":false}');
    await expect(
      recordedRead(vault, 'mcp.test', () => ({
        value: 1,
        level: 'L1' as const,
        full: 'test',
        withheld: 'test withheld',
      })),
    ).rejects.toThrow(/disabled/);
    const log = await readFile(path.join(dir, '.morrow/whoop-disclosure.jsonl'), 'utf8');
    expect(log).toContain('mcp.test');
    expect(log).toContain('refused');
  });

  it('a broken log refuses before the registry is rewritten', async () => {
    await put('Open.md', '---\nclassification: L1\n---\nopen\n');
    const vault = await McpVaultManager.open(dir);
    await rm(path.join(dir, '.morrow/workspace.json'), { force: true });
    await put('.morrow/whoop-disclosure.jsonl', 'not json\n');
    await expect(
      recordedRead(vault, 'mcp.test', () => ({
        value: vault.readPage('Open').markdown,
        level: 'L1' as const,
        full: 'test',
        withheld: 'test withheld',
      })),
    ).rejects.toThrow();
    expect(existsSync(path.join(dir, '.morrow/workspace.json'))).toBe(false);
  });

  it('daily-standup surfaces a broken disclosure log', async () => {
    await put('Open.md', '---\nclassification: L1\n---\nopen\n');
    const vault = await McpVaultManager.open(dir);
    await put('.morrow/whoop-disclosure.jsonl', 'not json\n');
    const handlers = new Map<string, () => Promise<unknown>>();
    const server = {
      registerPrompt: (name: string, _opts: unknown, fn: () => Promise<unknown>) =>
        handlers.set(name, fn),
    };
    registerMcpPrompts(server as never, vault);
    await expect(handlers.get('daily-standup')!()).rejects.toThrow();
  });

  it('MCP carrier-scans history: deleted wording quoted in an L1 page withholds', async () => {
    const quote = 'the settlement reserve figure is exactly four hundred';
    await put('Open.md', `---\nclassification: L1\n---\n${quote}\n`);
    await put(
      '.morrow/history/gone.json',
      JSON.stringify({ version: 1, snapshots: [
        {
          id: 's1',
          pageId: 'gone',
          title: 'Gone',
          doc: doc(para(text(quote))),
          createdAt: 1,
          properties: {},
          extra: { classification: 'L3' },
          tags: [],
        },
      ] }),
    );
    const vault = await McpVaultManager.open(dir);
    expect(() => vault.readPage('Open')).toThrow(/Withheld/);
  });
});

describe('refreshCalendars outcome/dedupe wiring', () => {
  it('concurrent refreshes join one flight and failed fetches say so', () => {
    const calendars = read('../app/calendars.ts');
    expect(calendars).toMatch(/refreshInFlight/);
    expect(calendars).toContain('previous events kept');
  });
  it('assistant carrier wiring passes history through', () => {
    expect(read('../app/assistant/egress.ts')).toMatch(/contentLevel\([\s\S]*?history/);
    expect(read('../app/assistant/chat.ts')).toContain('allSnapshots()');
    expect(read('../app/assistant/tools.ts')).toMatch(/ctx\.history/);
  });
});
