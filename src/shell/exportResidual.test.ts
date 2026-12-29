// Export residual patrol 2026-12-21 10:52 (kimi26): D1 canvas PNG
// snippet, D2 html/site heading id + TOC, D3 md callout icon + math.
// Attack-first with the report's constructions; the common root is
// plain-text/heading derivation from a doc whose pageLink labels name
// concealed pages, so concealment happens once at the doc level.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { concealPageLinks, docToPlainText } from '../core/doc';
import { docToMarkdown, safeExportHref } from '../core/markdown/serialize';
import type { DocNode } from '../core/model';
import { docToHtml } from '../core/site';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const SECRET = 'Client Acme v Beta';
const text = (value: string): DocNode => ({ type: 'text', text: value });
const link = (alias?: string): DocNode => ({
  type: 'pageLink',
  attrs: { id: 'secret', label: SECRET, target: SECRET, ...(alias ? { alias } : {}) },
});
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });
// concealed target: titleOf null, the export-side rule
const concealed = () => null;

describe('D1: visible-page plain text must not carry a concealed label', () => {
  it('concealPageLinks + docToPlainText (canvas PNG snippet root)', () => {
    const visible = doc(para(text('see '), link(), text(' for terms')));
    expect(docToPlainText(concealPageLinks(visible, concealed))).toBe('see Missing page for terms');
    expect(docToPlainText(concealPageLinks(visible, concealed))).not.toContain('Acme');
  });

  it('a visible target keeps its current title; an alias is author text and stays', () => {
    const visible = doc(para(link()), para(link('the client')));
    const out = docToPlainText(concealPageLinks(visible, () => 'Renamed Matter'));
    expect(out).toContain('Renamed Matter');
    expect(out).toContain('the client');
    expect(out).not.toContain('Acme');
  });

  it('wiring: both canvas PNG paths conceal the snippet', () => {
    const canvas = read('src/app/components/CanvasView.tsx');
    // web drawnImage pageText
    expect(canvas).toMatch(/pageText:[\s\S]{0,300}concealPageLinks/);
    // desktop PageCard snippet while capturing
    expect(canvas).toMatch(/capturing[\s\S]{0,400}concealPageLinks/);
  });
});

describe('D2: html heading id and TOC must not carry a concealed label', () => {
  it('heading slug, TOC text and body all conceal', () => {
    const out = docToHtml(
      doc(
        { type: 'tableOfContents' },
        { type: 'heading', attrs: { level: 2 }, content: [text('About '), link()] },
        para(text('body '), link()),
      ),
      { href: () => null, assetPath: () => '', titleOf: concealed, renderMath: undefined },
    );
    expect(out).not.toContain('Acme');
    expect(out).not.toContain('acme');
    expect(out).toContain('id="about-missing-page"');
    expect(out).toContain('About Missing page');
  });
});

describe('D3: md safeExport callout icon and math cannot break structure', () => {
  const md = (content: DocNode) => docToMarkdown(doc(content), { safeExport: true, titleOf: concealed });

  it('callout icon markup is inert on export', () => {
    const out = md({
      type: 'callout',
      attrs: { kind: 'note', icon: '<svg onload=x>', title: 't' },
      content: [para(text('body'))],
    });
    expect(out).not.toContain('<svg');
    expect(out).not.toContain('onload');
  });

  it('block math cannot close its fence into live markdown', () => {
    const out = md({
      type: 'blockMath',
      attrs: {
        latex: 'x\n$$\n\n![track](https://evil.example/p.png)\n\n[click](javascript:alert(1))\n\n$$',
      },
    });
    // degraded to a code fence: the $$ payload is inert text inside it
    expect(out.startsWith('```math\n')).toBe(true);
    expect(out.trimEnd().endsWith('```')).toBe(true);
  });

  it('inline math cannot break out of its dollars', () => {
    const out = md(para(text('a '), {
      type: 'inlineMath',
      attrs: { latex: 'x$ ![t](https://evil.example/q.png) $y' },
    }));
    // degraded to a code span: the payload is inert text, no math fence
    expect(out).toContain('`x$ ![t](https://evil.example/q.png) $y`');
    expect(out).not.toContain('$x$');
  });

  it('ordinary math and emoji icons still export', () => {
    expect(md({ type: 'blockMath', attrs: { latex: 'E = mc^2' } })).toContain('$$\nE = mc^2\n$$');
    const out = md({
      type: 'callout',
      attrs: { kind: 'note', icon: '🔥', title: 't' },
      content: [para(text('body'))],
    });
    expect(out).toContain('icon:🔥');
  });
});

describe('1052 P1: safeExportHref named-entity and bare-path variants', () => {
  it('named entities cannot revive a scheme', () => {
    expect(safeExportHref('javascript&colon;alert(1)')).toBe(false);
    expect(safeExportHref('&Tab;javascript:alert(1)')).toBe(false);
    expect(safeExportHref('java&NewLine;script:alert(1)')).toBe(false);
  });

  it('absolute local paths are denied by default, not by name list', () => {
    for (const href of ['/root/secret', '~/secret.png', '/Users\\raymond\\secret.png', 'C:\\Users\\secret.png', '/etc/passwd'])
      expect(safeExportHref(href), href).toBe(false);
  });

  it('ordinary links still pass', () => {
    for (const href of ['https://example.org/x', 'mailto:a@example.org', 'attachments/pic.png', '#section', 'page.md'])
      expect(safeExportHref(href), href).toBe(true);
  });
});
