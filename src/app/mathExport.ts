// formulas in an html export or a published site: katex's own markup, which looks as it does in the app, with
// mathml beside it for screen readers. its stylesheet and fonts go with the page so nothing is loaded from elsewhere
import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?raw';

const FONTS = import.meta.glob('/node_modules/katex/dist/fonts/*.woff2', {
  query: '?url',
  import: 'default',
}) as Record<string, () => Promise<string>>;

export function renderMathHtml(latex: string, display: boolean): string {
  return katex.renderToString(latex, { output: 'htmlAndMathml', displayMode: display, throwOnError: false, trust: false });
}

// the class katex itself puts on a formula, its display wrapper, or a formula that did not parse. a class
// that merely starts with katex is not a formula, and carrying the fonts for it would be pure bloat
export function usesMath(html: string): boolean {
  return /class="katex(?:-display|-error)?"/.test(html);
}

// katex's stylesheet with each font read from where fontUrl says, woff2 only as every current browser reads it
export function mathStyles(fontUrl: (name: string) => string): string {
  return katexCss.replace(/src:url\(fonts\/([\w-]+)\.woff2\)[^;}]*/g, (_, name: string) => {
    // quoted, so a fontUrl with spaces or parentheses stays one url instead of breaking the rule
    const url = fontUrl(`${name}.woff2`).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `src:url("${url}") format("woff2")`;
  });
}

export async function mathFonts(): Promise<Map<string, Uint8Array>> {
  // a font that cannot be read is left out, like a picture that cannot be read: the formula still
  // travels, in a fallback face, instead of one bad font taking the whole export down with it or
  // an error page being embedded where the font should be. sorted by name, so the order the
  // fonts land in a published site does not shuffle with whichever fetch finished first
  const entries = Object.entries(FONTS).sort(([a], [b]) => a.localeCompare(b));
  const loaded = await Promise.all(
    entries.map(async ([path, load]): Promise<[string, Uint8Array] | null> => {
      try {
        const response = await fetch(await load());
        const bytes = new Uint8Array(await response.arrayBuffer());
        // "wOF2": an error or fallback page is not a font, whatever status it arrived with
        if (
          bytes.length < 4 ||
          bytes[0] !== 0x77 ||
          bytes[1] !== 0x4f ||
          bytes[2] !== 0x46 ||
          bytes[3] !== 0x32
        )
          return null;
        return [path.split('/').pop()!, bytes];
      } catch {
        return null;
      }
    }),
  );
  return new Map(loaded.filter((entry): entry is [string, Uint8Array] => entry !== null));
}
