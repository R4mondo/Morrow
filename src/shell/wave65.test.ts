import { afterEach, describe, expect, it, vi } from 'vitest';

// vitest stubs css imports to empty strings, so hand mathExport the real
// katex stylesheet it would carry in the app
vi.mock('katex/dist/katex.min.css?raw', async () => {
  const { readFileSync } = await import('node:fs');
  return { default: readFileSync('node_modules/katex/dist/katex.min.css', 'utf8') };
});

import { mathFonts, mathStyles, renderMathHtml, usesMath } from '../app/mathExport';
import { docToHtml } from '../core/site';
import type { DocNode } from '../core/model';

// wave65: mathExport (never attacked before; only named as a candidate in the
// wave63/64 ledgers). Encoded promises: formulas in an html export or a
// published site are katex's own markup with mathml beside it, and "its
// stylesheet and fonts go with the page so nothing is loaded from elsewhere";
// mathStyles reads each font from where fontUrl says, woff2 only; usesMath
// decides whether that stylesheet and those fonts are carried at all.
// exportPageHtml has no catch around mathFonts, so a font failure there is a
// lost export, and publishSite would fail the whole site for one font.

const WOF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]); // "wOF2" + payload

function stubFetch(handler: (url: string) => Promise<Response> | Response) {
  vi.stubGlobal('fetch', (url: unknown) => handler(String(url)));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('wave65 mathExport usesMath', () => {
  it('sees every shape renderMathHtml and the site wrapper actually emit', () => {
    expect(usesMath(renderMathHtml('x^2', false))).toBe(true);
    expect(usesMath(renderMathHtml('x^2', true))).toBe(true);
    expect(usesMath(renderMathHtml('', false))).toBe(true);
    // a formula that does not parse still renders, in red, in place
    expect(usesMath(renderMathHtml('\\frac{', false))).toBe(true);
    expect(usesMath('<span class="katex-display"><pre>x</pre></span>')).toBe(true);
  });

  it('is not fooled by class names that merely start with katex', () => {
    // carrying the stylesheet and ~260KB of fonts for these is pure bloat:
    // no generator in the export path emits them as formula markup
    expect(usesMath('<span class="katexfoo">x</span>')).toBe(false);
    expect(usesMath('<span class="katex-mathml">x</span>')).toBe(false);
    expect(usesMath('<p>plain words</p>')).toBe(false);
    expect(usesMath('')).toBe(false);
  });

  it('stays false for a page that only talks about katex markup, true once a formula is in it', () => {
    const context = {
      href: () => null,
      assetPath: (id: string) => `files/${id}`,
      titleOf: () => null,
      renderMath: renderMathHtml,
    };
    const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
    const talking = docToHtml(
      { type: 'doc', content: [p({ type: 'text', text: 'the markup is <span class="katex">…' })] },
      context,
    );
    expect(usesMath(talking)).toBe(false);
    const formula = docToHtml(
      { type: 'doc', content: [p({ type: 'inlineMath', attrs: { latex: 'x^2' } })] },
      context,
    );
    expect(usesMath(formula)).toBe(true);
    const block = docToHtml(
      { type: 'doc', content: [{ type: 'blockMath', attrs: { latex: 'x^2' } }] },
      context,
    );
    expect(usesMath(block)).toBe(true);
  });
});

describe('wave65 mathExport mathStyles', () => {
  it('rewrites every font to where fontUrl says and leaves no fonts/ reference behind', () => {
    const names: string[] = [];
    const css = mathStyles((name) => {
      names.push(name);
      return `katex/${name}`;
    });
    expect(css).not.toContain('fonts/');
    expect(css).not.toContain('.woff)');
    expect(css).not.toContain('.ttf');
    expect(names).toHaveLength(20);
    expect(new Set(names).size).toBe(20);
    for (const name of names) {
      expect(name).toMatch(/^KaTeX_[\w-]+\.woff2$/);
      expect(css).toContain(`url("katex/${name}") format("woff2")`);
    }
    // one src per @font-face, woff2 only
    expect(css.match(/@font-face/g)).toHaveLength(20);
    expect(css.match(/src:/g)).toHaveLength(20);
  });

  it('keeps a fontUrl with spaces, parentheses or quotes a single valid url', () => {
    const css = mathStyles((name) => `my fonts/${name}?v=(1)"x`);
    expect(css).toContain('url("my fonts/KaTeX_Main-Regular.woff2?v=(1)\\"x")');
    expect(css).not.toContain('url(my fonts/');
  });

  it('treats $ in a fontUrl as a literal, not a replacement pattern', () => {
    const css = mathStyles((name) => `a$&b$$/${name}`);
    expect(css).toContain('url("a$&b$$/KaTeX_Main-Regular.woff2")');
  });
});

describe('wave65 mathExport mathFonts', () => {
  it('returns exactly the fonts mathStyles asks for, in a stable order', async () => {
    const asked: string[] = [];
    mathStyles((name) => {
      asked.push(name);
      return name;
    });
    stubFetch(async (url) => {
      // finish out of order: the map must not inherit completion order,
      // or the published site's zip entries shuffle between runs
      await new Promise((resolve) => setTimeout(resolve, url.length % 7));
      return new Response(WOF2.slice(), { status: 200 });
    });
    const fonts = await mathFonts();
    expect([...fonts.keys()]).toEqual([...asked].sort());
    for (const bytes of fonts.values()) expect(bytes.slice(0, 4)).toEqual(WOF2.slice(0, 4));
  });

  it('a font that answers 404 is left out, not embedded as its error page', async () => {
    stubFetch((url) =>
      url.includes('KaTeX_Main-Regular')
        ? new Response('<html>not found</html>', { status: 404 })
        : new Response(WOF2.slice(), { status: 200 }),
    );
    const fonts = await mathFonts();
    expect(fonts.has('KaTeX_Main-Regular.woff2')).toBe(false);
    expect(fonts.size).toBe(19);
  });

  it('a 200 that is not a woff2 font (a fallback page) is left out too', async () => {
    stubFetch((url) =>
      url.includes('KaTeX_Math-Italic')
        ? new Response('<!doctype html><title>app</title>', { status: 200 })
        : new Response(WOF2.slice(), { status: 200 }),
    );
    const fonts = await mathFonts();
    expect(fonts.has('KaTeX_Math-Italic.woff2')).toBe(false);
    expect(fonts.size).toBe(19);
  });

  it('a font fetch that throws does not take the whole export down with it', async () => {
    stubFetch((url) => {
      if (url.includes('KaTeX_AMS-Regular')) throw new Error('offline');
      return new Response(WOF2.slice(), { status: 200 });
    });
    const fonts = await mathFonts();
    expect(fonts.has('KaTeX_AMS-Regular.woff2')).toBe(false);
    expect(fonts.size).toBe(19);
  });

  it('every font failing still resolves, with no fonts, rather than rejecting', async () => {
    stubFetch(() => {
      throw new Error('offline');
    });
    await expect(mathFonts()).resolves.toEqual(new Map());
  });
});

describe('wave65 mathExport renderMathHtml', () => {
  it('carries mathml for screen readers beside the drawn formula', () => {
    const html = renderMathHtml('x^2', false);
    expect(html).toContain('class="katex-mathml"');
    expect(html).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
    expect(renderMathHtml('x^2', true)).toContain('class="katex-display"');
  });

  it('does not let a formula smuggle markup, links or images into the export', () => {
    for (const latex of [
      '\\href{javascript:alert(1)}{x}',
      '\\url{javascript:alert(1)}',
      '\\htmlClass{evil}{x}',
      '\\htmlStyle{color:red}{x}',
      '\\htmlId{evil}{x}',
      '\\htmlData{a=b}{x}',
      '\\includegraphics{https://example.com/x.png}',
      '\\text{</annotation><script>alert(1)</script>}',
    ]) {
      const html = renderMathHtml(latex, false);
      expect(html).not.toContain('<script');
      expect(html).not.toContain('<a ');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('class="evil"');
      expect(html).not.toContain('id="evil"');
      expect(html).not.toContain('data-a=');
      expect(html).not.toContain('href=');
    }
  });

  it('a macro bomb and a parse error render in red in place instead of throwing', () => {
    expect(renderMathHtml('\\def\\a{\\a\\a}\\a', false)).toContain('class="katex-error"');
    const broken = renderMathHtml('\\frac{"><svg onload=alert(1)>', false);
    expect(broken).toContain('class="katex-error"');
    expect(broken).not.toContain('<svg');
  });
});

// second wave, from another angle: the shapes the two real callers pass in,
// and font answers that are neither clean fonts nor clean failures
describe('wave65 mathExport second wave', () => {
  it('the single-file caller shape, a base64 data uri, survives quoting intact', () => {
    const css = mathStyles(() => 'data:font/woff2;base64,d09GMgAB+/=');
    expect(css).toContain('src:url("data:font/woff2;base64,d09GMgAB+/=") format("woff2")');
    expect(css).not.toContain('fonts/');
  });

  it('a backslash in a fontUrl is escaped, not read as a css escape', () => {
    const css = mathStyles((name) => `a\\b/${name}`);
    expect(css).toContain('url("a\\\\b/KaTeX_Main-Regular.woff2")');
  });

  it('empty and truncated font bodies are left out; the bytes decide, not the status', async () => {
    stubFetch((url) => {
      if (url.includes('KaTeX_Main-Regular')) return new Response(new Uint8Array(), { status: 200 });
      if (url.includes('KaTeX_Math-Italic'))
        return new Response(new Uint8Array([0x77, 0x4f, 0x46]), { status: 200 });
      if (url.includes('KaTeX_AMS-Regular')) return new Response(WOF2.slice(), { status: 500 });
      return new Response(WOF2.slice(), { status: 200 });
    });
    const fonts = await mathFonts();
    expect(fonts.has('KaTeX_Main-Regular.woff2')).toBe(false);
    expect(fonts.has('KaTeX_Math-Italic.woff2')).toBe(false);
    // a real woff2 body is the font whatever status carried it
    expect(fonts.has('KaTeX_AMS-Regular.woff2')).toBe(true);
    expect(fonts.size).toBe(18);
  });

  it('an unparseable block formula still counts as math, so its red rendering is styled', () => {
    const context = {
      href: () => null,
      assetPath: (id: string) => `files/${id}`,
      titleOf: () => null,
      renderMath: renderMathHtml,
    };
    const block = docToHtml(
      { type: 'doc', content: [{ type: 'blockMath', attrs: { latex: '\\frac{' } }] },
      context,
    );
    expect(block).toContain('class="katex-error"');
    expect(usesMath(block)).toBe(true);
    const emptyInline = docToHtml(
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'inlineMath', attrs: { latex: '' } }] }],
      },
      context,
    );
    expect(usesMath(emptyInline)).toBe(true);
  });
});
