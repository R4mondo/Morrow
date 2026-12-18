import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { previewCustomCss } from '../app/customCss';
import { Bookmark, LinkMention, WebEmbed } from '../app/editor/WebBlocks';
import { extractEntities } from './retrieval';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('wave4 tail residuals', () => {
  it('customCss is unreachable from the Whoop shell entry points', () => {
    const shellFiles = readdirSync(path.join(ROOT, 'src/shell'))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'));
    for (const f of shellFiles) {
      const src = readFileSync(path.join(ROOT, 'src/shell', f), 'utf8');
      expect(src, f).not.toMatch(/customCss|loadCustomCss|morrow-custom-css/);
    }
    const main = readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
    expect(main).not.toMatch(/customCss|loadCustomCss/);
  });

  it('customCss apply strips external beacons (@import / url) from vault CSS', () => {
    const styleEl: Record<string, unknown> = { id: '', textContent: '' };
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevLs = g.localStorage;
    g.document = {
      getElementById: () => null,
      createElement: () => styleEl,
      head: { append: () => undefined },
    };
    g.localStorage = { setItem: () => undefined, removeItem: () => undefined };
    try {
      previewCustomCss(
        '@import url("https://evil.example/x.css");' +
          'body{background:url(https://evil.example/beacon)}' +
          '.a{color:red;background:url(data:image/png;base64,AAAA)}',
      );
    } finally {
      g.document = prevDoc;
      g.localStorage = prevLs;
    }
    const applied = String(styleEl.textContent);
    expect(applied).not.toContain('evil.example');
    expect(applied).not.toMatch(/@import/i);
    expect(applied).toContain('color:red');
    expect(applied).toContain('data:image/png');
  });

  it('WebBlocks renderHTML never emits a dangerous href scheme', () => {
    const render = (node: unknown, attrs: Record<string, unknown>) =>
      JSON.stringify(
        (node as { config: { renderHTML: (a: unknown) => unknown } }).config.renderHTML({
          node: { attrs },
          HTMLAttributes: {},
        }),
      );
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ]) {
      // href/data attrs must be '#'; the URL as inert text content is fine
      expect(render(Bookmark, { href: bad, title: 'x' }), bad).not.toMatch(
        /"(?:href|data-bookmark)":"(?!#)/,
      );
      expect(render(LinkMention, { href: bad, title: 'x' }), bad).toContain('"href":"#"');
      expect(render(WebEmbed, { src: bad }), bad).toContain('"href":"#"');
    }
    expect(render(Bookmark, { href: 'https://example.com/a', title: 'x' })).toContain(
      'https://example.com/a',
    );
    expect(render(LinkMention, { href: 'mailto:a@example.com', title: 'x' })).toContain(
      'mailto:a@example.com',
    );
  });

  it('extractEntities folds fullwidth forms to the same entities', () => {
    const values = (s: string) => extractEntities(s).map((e) => `${e.kind}:${e.value}`);
    expect(values('ＧＢＰ １，２５０，０００')).toContain('amount:GBP:1250000');
    expect(values('ＤＥ８９３７０４００４４０５３２０１３０００')).toContain(
      'account:DE89370400440532013000',
    );
    expect(values('２０２５年２月１４日')).toContain('date:2025-02-14');
    expect(values('Exhibit Ｃ－３')).toContain('exhibit:C3');
    expect(values('账号 １２３４５６７８９')).toContain('account:123456789');
    // raw/index still point at the original fullwidth text
    const [ent] = extractEntities('金额 ＧＢＰ ５００');
    expect(ent?.raw).toContain('ＧＢＰ');
  });
});
