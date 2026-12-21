// Patrol 1503 (kimi26): F1 decoder layer — HTML numeric character
// references without a semicolon decode in attribute values (the
// CommonMark unescapeAll audit used required the semicolon), CSS
// string continuation with a form feed (CSS preprocessing folds
// FF/CR to LF before the continuation rule), HTML anchor labels
// naming a withheld dest were never judged. Plus P1/P2: docAttrText
// budget counted entries not bytes, CropDialog stored the cropped
// file before rechecking isEditable.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DocNode } from '../core/model';
import { McpVaultManager } from '../mcp/vault';
import { docAttrText } from './data';

const FF = '\f';

describe('1503 F1 HTML attribute entity / CSS FF / anchor label', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1503-'));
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

  it('numeric entity without semicolon, FF continuation and anchor labels withhold', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    await put('Open.md', '---\nclassification: L1\n---\nopen body\n');
    const variants: Record<string, string> = {
      // 12 numeric-no-semicolon forms (1503)
      MetaEquivNoSemi: '<meta http-equiv="refres&#104" content="0;url=Secret.md">',
      MetaEquivHexNoSemi: '<meta http-equiv="refres&#x68" content="0;url=Secret.md">',
      MetaTargetTailSpace: '<meta http-equiv="refresh" content="0;url=Secret.md&#32">',
      MetaTargetTailTab: '<meta http-equiv="refresh" content="0;url=Secret.md&#9">',
      MetaContentUrlNoSemi: '<meta http-equiv="refresh" content="0;ur&#108=Secret.md">',
      MetaTargetMidNoSemi: '<meta http-equiv="refresh" content="0;url=Sec&#114et.md">',
      HrefTailSpace: '<a href="Secret.md&#32">x</a>',
      HrefTailNewline: '<a href="Secret.md&#10">x</a>',
      HrefMidNoSemi: '<a href="Sec&#114et.md">x</a>',
      HrefDotNoSemi: '<a href="Secret&#46md">x</a>',
      StyleUrlQuotNoSemi: '<div style="background:url(&#34Secret.md&#34)"></div>',
      SrcdocMetaNoSemi:
        '<iframe srcdoc="&lt;meta http-equiv=&quot;refres&amp;#104&quot; content=&quot;0;url=Secret.md&quot;&gt;"></iframe>',
      // 4 CSS FF continuation forms (1503)
      StyleBlockImportFF: `<style>@import "Sec\\${FF}ret.md";</style>`,
      StyleAttrImageSetFF: `<div style="background:image-set('Sec\\${FF}ret.md' 1x)"></div>`,
      EntityBackslashFF: `<div style="background:image-set('Sec&#92;&#12;ret.md' 1x)"></div>`,
      SrcdocImportFF:
        '<iframe srcdoc="&lt;style&gt;@import &quot;Sec\\&#12;ret.md&quot;;&lt;/style&gt;"></iframe>',
      // HTML anchor label naming the withheld dest
      AnchorLabel: 'see <a href="Secret.md">Secret</a> here',
      AnchorLabelEntity: 'see <a href="Secret.md">Sec&#114;et</a> here',
      AnchorLabelEntityNoSemi: 'see <a href="Secret.md">Sec&#114et</a> here',
      AnchorLabelNested: 'see <a href="Secret.md"><b>Sec</b>ret</a> here',
    };
    for (const [name, body] of Object.entries(variants))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    const controls: Record<string, string> = {
      // legacy named entity against alnum / = stays literal in an
      // attribute (browser semantics) — must not over-withhold
      QuotAlnum: '<div style="background:url(&quotSecret.md)"></div>',
      CopyEq: '<a href="&copy=2">x</a>',
      DoubleEntityMeta: '<meta http-equiv="refres&amp;#104;" content="0;url=Secret.md">',
      OpenMetaNoSemi: '<meta http-equiv="refres&#104" content="0;url=Open.md">',
      OpenHrefDotNoSemi: '<a href="Open&#46md">x</a>',
      OpenImportFF: `<style>@import "Op\\${FF}en.md";</style>`,
      // open dest with the hidden name as its label is own wording
      AnchorOpenDest: 'see <a href="Open.md">Secret</a> here',
      AnchorWithheldOpenLabel: 'see <a href="withheld">Open</a> here',
    };
    for (const [name, body] of Object.entries(controls))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    const vault = await McpVaultManager.open(dir);
    for (const name of Object.keys(variants)) {
      // patrol 1641: whole-page audit withhold = not-found shape;
      // a scrubbed dest still reads back containing 'withheld'
      let markdown: string;
      try {
        markdown = vault.readPage(name).markdown;
      } catch (error) {
        expect(String(error), name).toContain(`Page "${name}" not found in vault.`);
        continue;
      }
      expect(markdown, name).toContain('withheld');
      expect(markdown, name).not.toContain('Secret.md');
    }
    for (const name of Object.keys(controls)) {
      const page = vault.readPage(name);
      expect(page.markdown, name).not.toContain('[withheld:');
      if (name !== 'AnchorWithheldOpenLabel')
        expect(page.markdown, name).not.toContain('href="withheld"');
    }
    expect(vault.readPage('AnchorOpenDest').markdown).toContain('Secret');
    expect(vault.readPage('QuotAlnum').markdown).toContain('&quotSecret.md');
  });
});

describe('1503 P1 docAttrText budget counts bytes', () => {
  const canvas = (nodes: unknown[]): DocNode =>
    ({ type: 'doc', content: [{ type: 'canvas', attrs: { nodes } }] }) as DocNode;

  it('a single 1MB key overflows instead of entering parts whole', () => {
    const overflow = { value: false };
    const text = docAttrText(canvas([{ ['k'.repeat(1_000_000)]: 'v' }]), overflow);
    expect(overflow.value).toBe(true);
    expect(text.length).toBeLessThan(30_000);
  });

  it('many 1KB keys stop at the byte budget', () => {
    const node: Record<string, string> = {};
    for (let i = 0; i < 20_000; i++) node[`key${i}${'k'.repeat(1000)}`] = 'v';
    const overflow = { value: false };
    const text = docAttrText(canvas([node]), overflow);
    expect(overflow.value).toBe(true);
    expect(text.length).toBeLessThan(30_000);
  });

  it('a single 1MB string value overflows', () => {
    const overflow = { value: false };
    const text = docAttrText(canvas([{ text: 'w'.repeat(1_000_000) }]), overflow);
    expect(overflow.value).toBe(true);
    expect(text.length).toBeLessThan(30_000);
  });

  it('small canvas wording still scans without overflow', () => {
    const overflow = { value: false };
    const text = docAttrText(canvas([{ text: 'ordinary card wording' }]), overflow);
    expect(overflow.value).toBe(false);
    expect(text).toContain('ordinary card wording');
  });
});

describe('1503 P2 CropDialog checks editable before storing', () => {
  it('crop branch rechecks isEditable between encode and storeFiles, and after', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = await readFile(path.join(here, '../app/editor/CropDialog.tsx'), 'utf8');
    const encode = src.indexOf('canvas.toBlob');
    const store = src.indexOf('storeFiles(');
    expect(encode).toBeGreaterThan(-1);
    expect(store).toBeGreaterThan(encode);
    expect(src.slice(encode, store)).toContain('isEditable');
    expect(src.slice(store)).toContain('isEditable');
  });
});
