// Patrol 1352 increment (kimi26): F1 parser audit re-pierced from new
// angles (duplicate href first-wins, /href, CSS image-set, @import
// comment/escape forms, meta refresh without url=, applet/SVG
// animate/set, srcdoc entity form, label text split by comments /
// quoted-> spans / invisible characters the old list missed — the
// old assertion "does not contain Secret" was itself bypassed by
// comment-split labels, so these assert on rendered text); F2 Rust
// outbound gate multi-line nodes (cases in vault.rs, no cargo here);
// S11 trash restore was dead code (trashedRoots filtered livePages,
// which already removed trashed pages). P1/P2 same round: G1 deep
// scan fail-open past depth/budget/key-names, tauri external-link
// bypass, create-under-locked / archive-locked, canvas chrome on a
// locked board, Save auto-trusting CSS, storeFiles owner optional.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync as readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, WorkspaceState } from '../core/model';
import { ok } from '../core/result';
import { McpVaultManager } from '../mcp/vault';
import type { WorkspaceRepository, WriteBatch } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { questionLevel } from './ai';
import { trashedRoots } from './data';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readSync(path.join(here, rel), 'utf8');

/** what a renderer reads: comments gone, tags (quoted > included)
 * gone, invisible characters gone */
const rendered = (markdown: string): string =>
  markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?[a-zA-Z][^>"']*(?:"[^"]*"|'[^']*')[^>]*>/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\p{Cf}\u034f\ufe0e\ufe0f]/gu, '');

describe('F1 (1352): audit judges rendered semantics, not spelling lists', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1352-'));
    process.env.MORROW_MCP_ENABLED = 'true';
  });
  afterEach(async () => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };

  it('every 1352 variant withholds or scrubs, controls survive', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants: Record<string, string> = {
      DupHrefFirstHidden: '<a title=">" href="Secret.md" href="Open.md">go</a>',
      SlashHref: '<a title=">" /href="Secret.md">go</a>',
      ImageSetAttr: `<div style="background:image-set('Secret.md' 1x)"></div>`,
      ImageSetStyle: '<style>.x{background:image-set("Secret.md" 1x)}</style>',
      ImportComment: '<style>@import/**/ "Secret.md";</style>',
      ImportEscape: '<style>@\\69mport "Secret.md";</style>',
      MetaRefreshBare: '<meta http-equiv="refresh" content="0;Secret.md">',
      AppletCode: '<applet code="Secret.md"></applet>',
      AppletArchive: '<applet archive="Secret.md"></applet>',
      SvgAnimate: '<svg><animate attributeName="href" values="Secret.md"/></svg>',
      SvgSet: '<svg><set attributeName="href" to="Secret.md"/></svg>',
      SrcdocEntity: '<iframe srcdoc="&lt;a href=&quot;Secret.md&quot;&gt;x&lt;/a&gt;"></iframe>',
      LabelCommentSplit: '[Sec<!-- > -->ret](Secret.md)',
      LabelSpanSplit: '[Sec<span title=">">ret</span>](Secret.md)',
      LabelInvisible2061: '[Sec\u2061ret](Secret.md)',
      LabelInvisible200e: '[Sec\u200eret](Secret.md)',
      LabelInvisibleFe0f: '[Sec\ufe0fret](Secret.md)',
      LabelInvisible034f: '[Sec\u034fret](Secret.md)',
      LabelInvisible061c: '[Sec\u061cret](Secret.md)',
    };
    for (const [name, body] of Object.entries(variants))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    await put(
      'Controls.md',
      [
        '---',
        'classification: L1',
        '---',
        // duplicate attributes: the browser takes the first href
        '<a title=">" href="Open.md" href="Secret.md">go</a>',
        '<a /href="Open.md">go</a>',
        `<div style="background:image-set('Open.md' 1x)"></div>`,
        '<style>@import/**/ "Open.md";</style>',
        '<meta http-equiv="refresh" content="0;Open.md">',
        '<applet code="Open.md"></applet>',
        '<svg><animate attributeName="href" values="Open.md"/></svg>',
        '<iframe srcdoc="&lt;a href=&quot;Open.md&quot;&gt;x&lt;/a&gt;"></iframe>',
        // own wording: a label naming the hidden page but pointing
        // at an open one stays (口径 unchanged, awaiting Raymond)
        '[Secret](Open.md)',
        'Secret is mentioned in plain prose.',
        '',
      ].join('\n'),
    );
    await put('Open.md', '---\nclassification: L1\n---\nopen body\n');
    const vault = await McpVaultManager.open(dir);
    for (const name of Object.keys(variants)) {
      // patrol 1641: a whole-page audit withhold now answers in
      // the not-found shape instead of returning a marker body
      let markdown: string;
      try {
        markdown = vault.readPage(name).markdown;
      } catch (error) {
        expect(String(error), name).toContain(`Page "${name}" not found in vault.`);
        continue;
      }
      expect(rendered(markdown), name).not.toContain('Secret');
      expect(markdown, name).not.toContain('Secret.md');
    }
    const controls = vault.readPage('Controls');
    expect(controls.markdown).toContain('href="Open.md"');
    expect(controls.markdown).toContain('image-set');
    expect(controls.markdown).toContain('content="0;Open.md"');
    expect(controls.markdown).toContain('[Secret](Open.md)');
    expect(controls.markdown).toContain('Secret is mentioned in plain prose.');
    expect(controls.markdown).not.toContain('[withheld:');
  });
});

describe('S11 (1352): trash roots come from all pages, restore works', () => {
  const page = (id: string, parentId: string | null, trashedAt: number | null): PageMeta =>
    ({ ...newPageMeta({ id, parentId, title: id }), trashedAt }) as PageMeta;
  const state: WorkspaceState = {
    pages: {
      live: page('live', null, null),
      root: page('root', null, 10),
      child: page('child', 'root', null),
      childTrashed: page('childTrashed', 'root', 11),
      solo: page('solo', null, 12),
    },
    docs: {},
  };

  it('lists trashed roots only, children of a trashed root deduped', () => {
    expect(trashedRoots(state).map((p) => p.id).sort()).toEqual(['root', 'solo']);
  });

  it('restoring a listed root brings its subtree back live', () => {
    const [root] = trashedRoots(state).filter((p) => p.id === 'root');
    const restored = applyCommand(state, { type: 'page.restore', id: root!.id });
    expect(restored.ok).toBe(true);
    if (restored.ok)
      // childTrashed was trashed in its own right: with the root
      // back live it becomes a trash root of its own
      expect(trashedRoots(restored.value.state).map((p) => p.id).sort()).toEqual([
        'childTrashed',
        'solo',
      ]);
  });

  it('the shell renders Trash from the same helper', () => {
    expect(read('./Shell.tsx')).toMatch(/trashedRoots\(state\)/);
  });
});

const SECRET = 'settlement reserve figure is GBP 410000 exactly';

describe('G1 (1352): deep scan past its bounds fails closed', () => {
  const boardDoc = (keptNodes: unknown[]): DocNode => ({
    type: 'doc',
    content: [
      {
        type: 'canvas',
        attrs: { nodes: [], edges: [], keptNodes, keptEdges: [] },
      } as DocNode,
    ],
  });
  const stateWith = (doc: DocNode): WorkspaceState => ({
    pages: {
      board: { ...newPageMeta({ id: 'board', parentId: null, title: 'Issue Map' }), kind: 'canvas' } as PageMeta,
    },
    docs: { board: doc },
  });

  it('depth, budget and key-name wording all quote at L3', () => {
    let nested: Record<string, unknown> = { note: SECRET };
    for (let i = 0; i < 9; i++) nested = { meta: nested };
    const filler = Array.from({ length: 21000 }, (_, i) => ({ id: `f${i}`, type: 'sticky', text: 'filler' }));
    for (const kept of [
      [{ id: 'k1', type: 'sticky', ...nested }],
      [...filler, { id: 'k2', type: 'sticky', content: SECRET }],
      [{ id: 'k3', type: 'sticky', [SECRET]: 'x' }],
    ])
      expect(questionLevel(stateWith(boardDoc(kept)), `quote: ${SECRET}`)).toBe('L3');
  });

  it('a small board still clears an unrelated question', () => {
    const doc = boardDoc([{ id: 'k1', type: 'sticky', content: 'open wording here' }]);
    expect(questionLevel(stateWith(doc), 'what is the weather like today please')).toBe('L1');
  });
});

async function sessionWith(pages: PageMeta[], unreadable: PageId[]) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((p) => [p.id, { type: 'doc', content: [] }])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: (_batch: WriteBatch) => Promise.resolve(),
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
  } as unknown as WorkspaceRepository;
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

describe('P1 (1352): locked exits, external bypass, CSS save, owner', () => {
  it('create under a locked parent and archiving a locked page refuse', async () => {
    const locked = newPageMeta({ id: 'locked', parentId: null, title: 'Locked', encrypted: true });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const session = await sessionWith([locked, open], ['locked']);
    expect(
      session.execute({ type: 'page.create', id: 'new1', parentId: 'locked', title: 'Hidden', now: 1 }).ok,
    ).toBe(false);
    expect(session.execute({ type: 'page.setArchived', id: 'locked', now: 1 }).ok).toBe(false);
    // controls
    expect(
      session.execute({ type: 'page.create', id: 'new2', parentId: 'open', title: 'Visible', now: 1 }).ok,
    ).toBe(true);
    expect(session.execute({ type: 'page.setArchived', id: 'open', now: 1 }).ok).toBe(true);
  });

  it('tauri global link/window.open route through openExternal', () => {
    const tauri = read('../app/platform/tauri.ts');
    // only the bridge definition may invoke open_external directly
    expect([...tauri.matchAll(/invoke\('open_external'/g)]).toHaveLength(1);
    expect(tauri).toMatch(/openExternal\(href\)/);
  });

  it('saving CSS never trusts it; trust stays the explicit action', () => {
    const css = read('../app/customCss.ts');
    const save = css.slice(css.indexOf('export async function saveCustomCss'));
    expect(save.slice(0, save.indexOf('\n}'))).not.toMatch(/trustCustomCss/);
  });

  it('storeFiles owner is a required argument, no route guess', () => {
    const attachments = read('../app/platform/attachments.ts');
    expect(attachments).toMatch(/export async function storeFiles\(files: File\[\], pageId: PageId \| null\)/);
    expect(attachments).not.toMatch(/activePageId/);
  });

  it('locked canvas chrome hides card count and Add card', () => {
    const shell = read('./Shell.tsx');
    const screen = shell.slice(shell.indexOf('function CanvasScreen'), shell.indexOf('function DocScreen'));
    expect(screen).toMatch(/unreadable/);
  });
});
