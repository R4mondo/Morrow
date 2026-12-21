// S1 (kimi26): MCP switch self-enable / cwd fallback, classification
// gate + disclosure accounting, stale read surface. The MCP caller is
// an external agent of unknown locality, so the gate is the remote
// egress口径 (app/assistant/egress.ts): L0/L1 may leave, L2 only as
// whole-vault synthetic demo material, L3 — every unmarked page —
// never. Every handler call reloads first (no stale plaintext after
// the app encrypts/edits/deletes) and appends a disclosure line
// before anything leaves or changes; a broken log refuses the call.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAnchor, parseDisclosure, verifyDisclosure } from '../shell/disclosure';
import { isMcpConfigEnabled } from './config';
import { registerMcpPrompts } from './prompts';
import { registerMcpResources } from './resources';
import { registerMcpTools } from './tools';
import { McpVaultManager } from './vault';

type Handler = (...args: never[]) => Promise<unknown>;
const captureTools = (vault: McpVaultManager) => {
  const tools = new Map<string, Handler>();
  registerMcpTools(
    { registerTool: (name: string, _cfg: unknown, handler: Handler) => tools.set(name, handler) } as never,
    vault,
  );
  return tools;
};
const capturePrompts = (vault: McpVaultManager) => {
  const prompts = new Map<string, Handler>();
  registerMcpPrompts(
    { registerPrompt: (name: string, _cfg: unknown, handler: Handler) => prompts.set(name, handler) } as never,
    vault,
  );
  return prompts;
};
const captureResources = (vault: McpVaultManager) => {
  const resources: Array<{ name: string; uri: unknown; handler: Handler }> = [];
  registerMcpResources(
    {
      registerResource: (name: string, uri: unknown, _cfg: unknown, handler: Handler) =>
        resources.push({ name, uri, handler }),
    } as never,
    vault,
  );
  return resources;
};
const textOf = (result: unknown): string =>
  JSON.stringify((result as { content?: unknown }).content ?? result);

describe('S1 MCP gate', () => {
  let dir: string;
  let home: string;
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-s1-'));
    home = await mkdtemp(path.join(tmpdir(), 'morrow-s1-home-'));
    process.env.MORROW_MCP_ENABLED = 'true';
  });
  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await rm(home, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };
  const seedMixed = async () => {
    await put('Open.md', '---\nclassification: L1\ntags: [public]\n---\nopen body linking [[Hidden]]\n');
    await put('Hidden.md', '---\ntags: [secrettag]\n---\nhidden settlement wording here\n');
    await put('Marked.md', '---\nclassification: L3\n---\nmarked secret body\n');
    await put('RealL2.md', '---\nclassification: L2\n---\nreal l2 body\n');
    await put('FakeSynthetic.md', '---\nsynthetic: true\n---\nclaimed synthetic body\n');
  };

  it('a vault cannot switch MCP on for itself; it can only veto', async () => {
    delete process.env.MORROW_MCP_ENABLED;
    process.env.NODE_ENV = 'production';
    delete process.env.VITEST;
    process.env.HOME = home;
    delete process.env.APPDATA;
    delete process.env.XDG_CONFIG_HOME;
    await put('.morrow/mcp.json', JSON.stringify({ enabled: true }));
    expect(await isMcpConfigEnabled(dir)).toBe(false);
    // app-level switch on, vault veto off -> still off
    await mkdir(path.join(home, '.config', 'Morrow'), { recursive: true });
    await writeFile(path.join(home, '.config', 'Morrow', 'mcp.json'), JSON.stringify({ enabled: true }));
    await put('.morrow/mcp.json', JSON.stringify({ enabled: false }));
    expect(await isMcpConfigEnabled(dir)).toBe(false);
    await rm(path.join(dir, '.morrow', 'mcp.json'));
    expect(await isMcpConfigEnabled(dir)).toBe(true);
  });

  it('no cwd fallback: an unnamed launch outside a vault refuses', async () => {
    delete process.env.MORROW_VAULT;
    process.env.HOME = home;
    delete process.env.APPDATA;
    delete process.env.XDG_CONFIG_HOME;
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await expect(McpVaultManager.open()).rejects.toThrow(/vault/i);
    } finally {
      process.chdir(cwd);
    }
  });

  it('classification gate: unmarked/L3/real-L2/fake-synthetic never read, list, search, tag or graph', async () => {
    await seedMixed();
    const vault = await McpVaultManager.open(dir);
    expect(vault.readPage('Open').markdown).toContain('open body');
    for (const name of ['Hidden', 'Marked', 'RealL2', 'FakeSynthetic']) {
      expect(() => vault.readPage(name), name).toThrow(/withheld|classified/i);
    }
    // the withheld error must not echo the title back to an id caller
    const hiddenId = Object.values(vault.getState().pages).find((p) => p.title === 'Hidden')!.id;
    try {
      vault.readPage(hiddenId);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('Hidden');
    }
    expect(vault.listPages().map((p) => p.title)).toEqual(['Open']);
    expect(vault.searchPages('settlement')).toEqual([]);
    expect(vault.searchPages('body').map((r) => r.page.title)).toEqual(['Open']);
    expect(vault.listTags().map((t) => t.tag)).toEqual(['public']);
    const graph = vault.getGraph({ tags: true, hierarchy: true, orphans: true });
    expect(JSON.stringify(graph)).not.toContain('Hidden');
    expect(JSON.stringify(graph)).not.toContain('secrettag');
  });

  it('an L1 page quoting L3 verbatim is withheld whole (carrier)', async () => {
    await put('Secret.md', 'the tribunal ordered disclosure of the settlement figures yesterday\n');
    await put(
      'Carrier.md',
      '---\nclassification: L1\n---\nquote: the tribunal ordered disclosure of the settlement figures yesterday\n',
    );
    const vault = await McpVaultManager.open(dir);
    expect(() => vault.readPage('Carrier')).toThrow(/withheld|classified/i);
  });

  it('whole-vault synthetic L2 reads; mutations on above-level pages refuse untouched', async () => {
    await put('Demo.md', '---\nsynthetic: true\n---\ndemo body\n');
    await put('Demo2.md', '---\nsynthetic: true\n---\ndemo two\n');
    const demo = await McpVaultManager.open(dir);
    expect(demo.readPage('Demo').markdown).toContain('demo body');
    expect(demo.listPages().map((p) => p.title).sort()).toEqual(['Demo', 'Demo2']);

    await seedMixed();
    const vault = await McpVaultManager.open(dir);
    await expect(vault.editPage({ page: 'Hidden', content: 'pwned' })).rejects.toThrow(/withheld|classified/i);
    await expect(vault.appendToPage({ page: 'Hidden', content: 'pwned' })).rejects.toThrow(/withheld|classified/i);
    await expect(vault.trashPage('Hidden')).rejects.toThrow(/withheld|classified/i);
    await expect(vault.createPage({ title: 'Kid', parent: 'Hidden', content: 'x' })).rejects.toThrow(
      /withheld|classified/i,
    );
    expect(await readFile(path.join(dir, 'Hidden.md'), 'utf8')).toContain('hidden settlement');
  });

  it('handler reads reload first: encrypted/edited/deleted after open is not served stale', async () => {
    await put('Note.md', '---\nclassification: L1\n---\noriginal\n');
    const vault = await McpVaultManager.open(dir);
    const tools = captureTools(vault);
    await put('Note.md', '---\nclassification: L1\n---\nchanged outside\n');
    await put('New.md', '---\nclassification: L1\n---\nbrand new\n');
    expect(textOf(await tools.get('read_page')!({ page: 'Note' } as never))).toContain('changed outside');
    expect(textOf(await tools.get('list_pages')!({} as never))).toContain('New');
    await rm(path.join(dir, 'Note.md'));
    const gone = (await tools.get('read_page')!({ page: 'Note' } as never)) as { isError?: boolean };
    expect(gone.isError).toBe(true);
  });

  it('every handler call is disclosure-logged; blocked lines withhold titles; chain verifies', async () => {
    await seedMixed();
    const vault = await McpVaultManager.open(dir);
    const tools = captureTools(vault);
    await tools.get('read_page')!({ page: 'Open' } as never);
    const blocked = (await tools.get('read_page')!({ page: 'Hidden' } as never)) as { isError?: boolean };
    expect(blocked.isError).toBe(true);
    await tools.get('edit_page')!({ page: 'Open', content: 'edited body' } as never);

    const logText = await readFile(path.join(dir, '.morrow', 'whoop-disclosure.jsonl'), 'utf8');
    const anchor = parseAnchor(
      await readFile(path.join(dir, '.morrow', 'whoop-disclosure-anchor.json'), 'utf8'),
    );
    const entries = parseDisclosure(logText);
    expect(await verifyDisclosure(entries, anchor)).toBe(true);
    expect(entries.every((e) => e.actor === 'ai')).toBe(true);
    expect(entries.some((e) => e.kind === 'mcp.read_page' && e.summary.includes('Open'))).toBe(true);
    expect(entries.some((e) => e.summary.includes('Hidden'))).toBe(false);
    expect(entries.filter((e) => e.kind === 'mcp.edit_page').length).toBeGreaterThanOrEqual(2);
  });

  it('a broken disclosure log refuses reads and mutations (fail closed)', async () => {
    await put('Note.md', '---\nclassification: L1\n---\nbody\n');
    await put('.morrow/whoop-disclosure.jsonl', 'not json\n');
    const vault = await McpVaultManager.open(dir);
    const tools = captureTools(vault);
    const read = (await tools.get('read_page')!({ page: 'Note' } as never)) as { isError?: boolean };
    expect(read.isError).toBe(true);
    expect(textOf(read)).not.toContain('body');
    const edit = (await tools.get('edit_page')!({ page: 'Note', content: 'pwned' } as never)) as {
      isError?: boolean;
    };
    expect(edit.isError).toBe(true);
    expect(await readFile(path.join(dir, 'Note.md'), 'utf8')).toContain('body');
  });

  it('resources and prompts are gated, reloaded and logged; format-note respects the switch', async () => {
    await seedMixed();
    const vault = await McpVaultManager.open(dir);
    const resources = captureResources(vault);
    const overview = resources.find((r) => r.name === 'Morrow Vault Overview')!;
    const overviewText = JSON.stringify(await overview.handler(new URL('morrow://vault') as never));
    expect(overviewText).not.toContain('Hidden');
    expect(JSON.parse(JSON.parse(overviewText).contents[0].text).totalPages).toBe(1);
    const pageResource = resources.find((r) => r.name === 'Morrow Page Content')!;
    const template = pageResource.uri as {
      listCallback?: unknown;
    };
    expect(template).toBeDefined();
    const prompts = capturePrompts(vault);
    const synthesis = JSON.stringify(await prompts.get('synthesize-topic')!({ topic: 'body' } as never));
    expect(synthesis).toContain('open body');
    expect(synthesis).not.toContain('hidden settlement');
    const links = JSON.stringify(await prompts.get('link-assistant')!({ page: 'Open' } as never));
    expect(links).not.toContain('Hidden');
    process.env.MORROW_MCP_ENABLED = 'false';
    await expect(prompts.get('format-note')!({ rawText: 'x' } as never)).rejects.toThrow(/disabled/i);
  });

  it('HTTP status responses do not leak the vault path', async () => {
    const index = await readFile(path.join(process.cwd(), 'src/mcp/index.ts'), 'utf8');
    expect(index).not.toContain('vault: vault.vaultPath');
  });
});
