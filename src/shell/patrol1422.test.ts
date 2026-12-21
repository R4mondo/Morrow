// Patrol 1422 (kimi26): F1 decode order — the audit tokenized
// before the decoding a browser does first. CSS escape with a
// whitespace terminator split the token (Sec\72 et.md), style
// attribute entity quotes were not quotes yet when cssLeaks ran,
// meta refresh http-equiv/content entities were compared raw.
// Assertions compare decoded text, never raw substrings.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpVaultManager } from '../mcp/vault';

describe('F1 (1422): decode before tokenizing', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1422-'));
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

  it('CSS escape terminator, style entity quotes, meta entities withhold', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants: Record<string, string> = {
      CssEscapeSpace: '<style>.x{background:url(Sec\\72 et.md)}</style>',
      CssEscapeNewline: '<style>.x{background:url(Sec\\72\net.md)}</style>',
      CssEscapeTab: '<style>.x{background:url(Sec\\72\tet.md)}</style>',
      CssEscapeImageSet: '<style>.x{background:image-set(Sec\\72 et.md 1x)}</style>',
      CssEscapeAttrImageSet: '<div style="background:image-set(Sec\\72 et.md 1x)"></div>',
      StyleEntityQuot: '<div style="background:url(&quot;Secret.md&quot;)"></div>',
      StyleEntityApos: "<div style=\"background:url(&apos;Secret.md&apos;)\"></div>",
      StyleEntityImageSet: '<div style="background:image-set(&quot;Secret.md&quot; 1x)"></div>',
      MetaEquivEntity: '<meta http-equiv="refres&#104;" content="0;url=Secret.md">',
      MetaContentEntity: '<meta http-equiv="refresh" content="0;ur&#108;=Secret.md">',
      MetaTargetEntityQuot: '<meta http-equiv="refresh" content="0;url=&quot;Secret.md&quot;">',
    };
    for (const [name, body] of Object.entries(variants))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    await put(
      'Controls.md',
      [
        '---',
        'classification: L1',
        '---',
        '<style>.x{background:url(Op\\65 n.md)}</style>',
        '<div style="background:url(&quot;Open.md&quot;)"></div>',
        '<meta http-equiv="refres&#104;" content="0;url=Open.md">',
        '',
      ].join('\n'),
    );
    await put('Open.md', '---\nclassification: L1\n---\nopen body\n');
    const vault = await McpVaultManager.open(dir);
    for (const name of Object.keys(variants)) {
      // patrol 1641: whole-page audit withhold = not-found shape,
      // no marker body returned
      expect(() => vault.readPage(name), name).toThrow(`Page "${name}" not found in vault.`);
    }
    const controls = vault.readPage('Controls');
    expect(controls.markdown).not.toContain('[withheld:');
    expect(controls.markdown).toContain('Open.md');
  });
});
