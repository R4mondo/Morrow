import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { formulaResult, setRelatedLookup } from '../core/database';
import { docToMarkdown } from '../core/markdown/serialize';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { readPageText } from '../core/vault/pageFile';
import { isMcpConfigEnabled } from '../mcp/config';
import { McpVaultManager } from '../mcp/vault';
import type { WorkspaceSession } from '../storage/session';

// Patrol 1152 B1-B5 (kimi26): hidden-ancestor titles leaking through
// MCP path/search/scrub variants, MCP self-enable via relative
// appData or NODE_ENV=test, inlineMath blank lines breaking the code
// span, rollup pulling L3 row values into an L1 row, and tag/tags
// frontmatter variants dropping the l3 tag.

describe('B5 tag/tags variants union fail-closed', () => {
  it('tag:[l3] + tags:[l0] keeps both', () => {
    const read = readPageText('---\ntag: [l3]\ntags: [l0]\n---\nbody\n');
    expect(read.tags).toContain('l3');
    expect(read.tags).toContain('l0');
  });
  it('Tags:[l0] + tags:[l3] keeps both', () => {
    const read = readPageText('---\ntags: [l3]\nTags: [l0]\n---\nbody\n');
    expect(read.tags).toContain('l3');
    expect(read.tags).toContain('l0');
  });
});

describe('B3 inlineMath blank line cannot break the code span', () => {
  const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
  const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });
  it('latex with a blank line and an image stays one inert span', () => {
    const out = docToMarkdown(
      doc(
        para({
          type: 'inlineMath',
          attrs: { latex: '`x$\n\n![t](https://evil.example/q.png)\n\n`y$' },
        }),
      ),
      { safeExport: true },
    );
    expect(out).not.toMatch(/\n\s*\n/);
    expect(out).toContain('![t](https://evil.example/q.png)');
  });
  it('code-marked text with a blank line stays inert too', () => {
    const out = docToMarkdown(
      doc(
        para({
          type: 'text',
          text: 'a\n\n![t](https://evil.example/q.png)',
          marks: [{ type: 'code' }],
        }),
      ),
      { safeExport: true },
    );
    expect(out).not.toMatch(/\n\s*\n/);
  });
});

describe('B4 rollup does not pull above-level row values down', () => {
  const prop = (id: string, name: string) => ({ id, name, type: 'text' as const, options: [] });
  const secretDb = newPageMeta({
    id: 'secrets',
    parentId: null,
    title: 'Secrets',
    kind: 'database',
    database: { properties: [prop('secret', 'Secret')], views: [] },
  });
  const liveDb = newPageMeta({
    id: 'live',
    parentId: null,
    title: 'Live',
    kind: 'database',
    database: {
      properties: [
        { id: 'links', name: 'Links', type: 'relation' as const, options: [], relation: 'secrets' },
        {
          id: 'roll',
          name: 'Roll',
          type: 'formula' as const,
          options: [],
          formula: 'rollup("Links","Secret","list")',
        },
      ],
      views: [],
    },
  });
  const roll = (
    liveExtra: Record<string, unknown>,
    targetExtra: Record<string, unknown>,
    containerExtra: Record<string, unknown> = {},
  ) => {
    const live = newPageMeta({
      id: 'live-row',
      parentId: 'live',
      title: 'Live row',
      properties: { links: ['Target'] },
      extra: liveExtra,
    });
    const target = newPageMeta({
      id: 't1',
      parentId: 'secrets',
      title: 'Target',
      properties: { secret: 'SECRET-VALUE' },
      extra: targetExtra,
    });
    const container = { ...secretDb, extra: containerExtra };
    const state: WorkspaceState = {
      pages: Object.fromEntries([container, liveDb, live, target].map((p) => [p.id, p])),
      docs: {},
    };
    setSession({ getState: () => state, unreadable: new Set() } as unknown as WorkspaceSession);
    try {
      return formulaResult(live, liveDb.database!.properties[1]!, liveDb.database!).value;
    } finally {
      setRelatedLookup(null);
    }
  };
  it('L3 target into L1 row is withheld', () => {
    expect(roll({ classification: 'L1' }, { classification: 'L3' })).not.toContain('SECRET-VALUE');
  });
  it('unmarked target into L1 row is withheld', () => {
    expect(roll({ classification: 'L1' }, {})).not.toContain('SECRET-VALUE');
  });
  it('E2: an L1 row under an explicitly L3 container does not pull into an L1 row', () => {
    expect(
      roll({ classification: 'L1' }, { classification: 'L1' }, { classification: 'L3' }),
    ).not.toContain('SECRET-VALUE');
    // unmarked container keeps per-row stamps meaningful (control)
    expect(roll({ classification: 'L1' }, { classification: 'L1' }, {})).toContain(
      'SECRET-VALUE',
    );
  });
  it('same-level rollup still works (control)', () => {
    expect(roll({ classification: 'L3' }, { classification: 'L3' })).toContain('SECRET-VALUE');
    expect(roll({ classification: 'L1' }, { classification: 'L1' })).toContain('SECRET-VALUE');
  });
});

describe('B1/B2 MCP gate variants', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1152-'));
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

  it('B1: an L1 child of an L3 parent is not read, listed or searched', async () => {
    await put('Settlement Figures.md', '---\nclassification: L3\n---\nhidden parent body\n');
    await put('Settlement Figures/Open Child.md', '---\nclassification: L1\n---\nclean child body\n');
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    await put(
      'Open.md',
      '---\nclassification: L1\n---\nlinks [[ Secret ]] and [[Secret ]] and [x](Secret.md) and [y](Folder/Secret.md)\n',
    );
    const vault = await McpVaultManager.open(dir);
    expect(() => vault.readPage('Open Child')).toThrow(/withheld|classified/i);
    expect(vault.listPages().map((p: PageMeta) => p.title)).not.toContain('Open Child');
    const found = vault.searchPages('clean child');
    expect(JSON.stringify(found)).not.toContain('Settlement Figures');
    const open = vault.readPage('Open');
    expect(open.markdown).not.toContain('Secret');
    expect(open.path).not.toContain('Settlement');
    const searched = vault.searchPages('links');
    expect(JSON.stringify(searched)).not.toContain('Secret');
  });

  it('E1: scrub normalizes link targets — nine variant classes do not leak hidden titles', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    await put('秘密事项.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants = [
      '[Secret](Secret.md)',
      '![Secret](Secret.md)',
      "[x](Secret.md 't')",
      '[x](Secret.md (t))',
      '[x][r1]\n\n[r1]: Secret.md',
      '[[Folder/Secret]]',
      '[x](%E7%A7%98%E5%AF%86%E4%BA%8B%E9%A1%B9.md)',
      '[x](Secret.markdown)',
      '[x](Secret.md?x=1)',
      '[x](Secret%2Emd)',
      '[x](Folder\\Secret.md)',
      '[visible](Open.md)',
    ].join('\n');
    await put('Open.md', `---\nclassification: L1\n---\n${variants}\n`);
    const vault = await McpVaultManager.open(dir);
    const open = vault.readPage('Open');
    expect(open.markdown).not.toContain('Secret');
    expect(open.markdown).not.toContain('秘密事项');
    expect(open.markdown).not.toContain('%E7%A7%98');
    // a visible target survives untouched (control)
    expect(open.markdown).toContain('[visible](Open.md)');
  });

  it('F1 (1252): scrub survives nested labels, split reference dests, bare/entity hrefs, NFD, decorated labels', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    await put('Caf\u00e9 Plan.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants = [
      '[a [Secret] b](Secret.md)',
      '[x][r1]\n\n[r1]:\n  Secret.md',
      '<a href=Secret.md>go</a>',
      '<a href="Secret&#46;md">go</a>',
      '[x](Cafe\u0301%20Plan.md)',
      '[**Secret**](Secret.md)',
      '[Sec&#114;et](Secret.md)',
      '[Secret]\n\n[Secret]: Secret.md',
      '[visible](Open.md)',
    ].join('\n');
    await put('Open.md', `---\nclassification: L1\n---\n${variants}\n`);
    const vault = await McpVaultManager.open(dir);
    const open = vault.readPage('Open');
    expect(open.markdown).not.toContain('Secret');
    expect(open.markdown).not.toContain('Sec&#114;et');
    expect(open.markdown).not.toContain('Cafe\u0301');
    expect(open.markdown).not.toContain('Caf\u00e9 Plan');
    expect(open.markdown).toContain('[visible](Open.md)');
  });

  it('B2: NODE_ENV=test / VITEST no longer bypass the switch or the veto', async () => {
    delete process.env.MORROW_MCP_ENABLED;
    process.env.NODE_ENV = 'test';
    process.env.VITEST = 'true';
    await put('.morrow/mcp.json', JSON.stringify({ enabled: false }));
    expect(await isMcpConfigEnabled(dir)).toBe(false);
  });

  it('B2: a relative appData path cannot self-enable from cwd', async () => {
    delete process.env.MORROW_MCP_ENABLED;
    process.env.NODE_ENV = 'production';
    delete process.env.VITEST;
    delete process.env.HOME;
    delete process.env.APPDATA;
    process.env.XDG_CONFIG_HOME = 'relative-config';
    await put('relative-config/Morrow/mcp.json', JSON.stringify({ enabled: true }));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await isMcpConfigEnabled(dir)).toBe(false);
    } finally {
      process.chdir(cwd);
    }
  });
});
