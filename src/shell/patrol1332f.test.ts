// Patrol 1332 increment (kimi26): fifth round on the same lesions.
// F1: scrub still leaked hidden titles through the wiki table escape
// [[Secret\|alias]] (the app's own serialize form), full-reference
// refs ([click][Secret]), blockquote reference definitions, bracket
// scanning desync inside HTML attributes/comments/nested image
// titles, <a title=">"> truncation, meta refresh / style @import /
// param / CSS-escape / scheme-less dests. Judging now sinks to the
// parser layer: after the rewrite passes, the output is audited with
// markdown-it's own token stream (link/image dests, reference
// definitions, HTML constructs) and any residual hidden dest
// withholds the whole body instead of leaking. F2 (Rust outbound
// YAML scanner: comment-only values, tags aliases, anchor-only
// lines, tags block scalars) cases live in vault.rs tests; no cargo
// on this machine. P1: findPagesByTitle listed/searched locked
// titles at the any-page relation branch and BulkEdit; the gate now
// lives at the出口, unreadable a required argument.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync as readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { WorkspaceState } from '../core/model';
import { findPagesByTitle } from '../core/search';
import { McpVaultManager } from '../mcp/vault';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readSync(path.join(here, rel), 'utf8');

describe('F1 (1332 increment): parser-layer audit behind the scrub', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1332f-'));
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

  it('every 1332 variant withholds or scrubs, controls survive', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants: Record<string, string> = {
      WikiTable: '| [[Secret\\|alias]] |',
      FullRef: '[click][Secret]\n\n[Secret]: Secret.md',
      FullRefOpen: '[click][Secret]\n\n[Secret]: Open.md',
      FullRefImage: '![x][Secret]\n\n[Secret]: Secret.md',
      BlockquoteRefdef: '> [r1]: Secret.md\n\n[x][r1]',
      LabelAttrBracket: '[a <span title="]">Secret</span>](Secret.md)',
      LabelCommentBracket: '[a <!-- ] --> Secret](Secret.md)',
      NestedImageTitle: '[![a](Open.png " ] ")](Secret.md)',
      TitleAngle: '[x](Secret.md "a<b") and <b>bold</b>',
      LabelCommentAngle: '[Sec<!-- > -->ret](Secret.md)',
      LabelWordJoiner: '[Sec\u2060ret](Secret.md)',
      AnchorTitleGt: '<a title=">" href="Secret.md">go</a>',
      AnchorTitleLt: '<a title="<" href="Secret.md">go</a>',
      MetaRefresh: '<meta http-equiv="refresh" content="0; url=Secret.md">',
      StyleImport: '<style>@import "Secret.md";</style>',
      StyleUrl: '<style>.x { background: url(Secret.md); }</style>',
      ParamMovie: '<param name="movie" value="Secret.md">',
      CssEscape: '<div style="background:url(Sec\\72 et.md)"></div>',
      FileScheme: '[x](file:Secret.md)',
      HttpsNoSlash: '[y](https:Secret.md)',
      WikiBlock: '[[Secret^abc]]',
      Footnote: '[^Secret]',
      FullwidthLabel: '[\uFF33\uFF45\uFF43\uFF52\uFF45\uFF54](Secret.md)',
      DestTrailingSlash: '[x](Secret.md/)',
      DestDotSlash: '[x](Secret.md/.)',
      DestSemicolon: '[x](Secret.md;x)',
    };
    for (const [name, body] of Object.entries(variants))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    await put(
      'Controls.md',
      [
        '---',
        'classification: L1',
        '---',
        '[visible](Open.md)',
        '[[Open|alias]]',
        '| [[Open\\|alias]] |',
        '[click][r1]',
        '',
        '[r1]: Open.md',
        '<a title=">" href="Open.md">go</a>',
        '<meta http-equiv="refresh" content="0; url=Open.md">',
        'Secret is mentioned in plain prose.',
        '',
      ].join('\n'),
    );
    await put('Open.md', '---\nclassification: L1\n---\nopen body\n');
    const vault = await McpVaultManager.open(dir);
    for (const name of Object.keys(variants)) {
      // patrol 1641: whole-page audit withhold = not-found shape
      let markdown: string;
      try {
        markdown = vault.readPage(name).markdown;
      } catch (error) {
        expect(String(error), name).toContain(`Page "${name}" not found in vault.`);
        continue;
      }
      expect(markdown, name).not.toContain('Secret');
      expect(markdown, name).not.toContain('\uFF33\uFF45\uFF43\uFF52\uFF45\uFF54');
      expect(markdown, name).not.toContain('Sec\u2060ret');
      expect(markdown, name).not.toContain('Sec\\72');
    }
    const controls = vault.readPage('Controls');
    expect(controls.markdown).toContain('[visible](Open.md)');
    expect(controls.markdown).toContain('[[Open|alias]]');
    expect(controls.markdown).toContain('| [[Open\\|alias]] |');
    expect(controls.markdown).toContain('[click][r1]');
    expect(controls.markdown).toContain('<a title=">" href="Open.md">go</a>');
    expect(controls.markdown).toContain('url=Open.md');
    // plain prose stays the visible page's own wording (口径 unchanged)
    expect(controls.markdown).toContain('Secret is mentioned in plain prose.');
  });
});

describe('P1 (1332 increment): findPagesByTitle gate at the出口', () => {
  const state: WorkspaceState = {
    pages: {
      locked: newPageMeta({ id: 'locked', parentId: null, title: 'Secret Ledger', encrypted: true }),
      open: newPageMeta({ id: 'open', parentId: null, title: 'Secretary Notes' }),
    },
    docs: {},
  };

  it('locked titles neither listed nor searchable', () => {
    const unreadable = new Set(['locked']);
    expect(findPagesByTitle(state, 'secret', 8, unreadable).map((p) => p.id)).toEqual(['open']);
    expect(findPagesByTitle(state, '', 8, unreadable).map((p) => p.id)).toEqual(['open']);
    expect(findPagesByTitle(state, 'ledger', 8, unreadable)).toEqual([]);
  });

  it('every caller passes the session unreadable set', () => {
    for (const rel of [
      '../app/components/CanvasView.tsx',
      '../app/components/database/BulkEdit.tsx',
      '../app/components/database/PropertyValue.tsx',
      '../app/editor/PageEditor.tsx',
      '../app/editor/SyncedBlock.tsx',
    ]) {
      const source = read(rel);
      const calls = [...source.matchAll(/findPagesByTitle\(/g)].filter(
        (match) => !source.slice(Math.max(0, match.index - 7), match.index).includes('import'),
      );
      expect(calls.length, rel).toBeGreaterThan(0);
      for (const call of calls)
        expect(source.slice(call.index, call.index + 160), rel).toContain('unreadable');
    }
  });
});
