// wave26 (kimi26): site page-name hrefs and export zip entry names.
// Attack first: the site scrub (letters/numbers/_/- only) runs AFTER
// safeFileName's Windows-reserved guard, so a title the guard passes
// can scrub back into a device name — 'C.O.N' -> con.html, which
// Windows cannot create on zip extraction or hosting, the exact
// outcome safeFileName and wave23's export naming exist to prevent.
// The href percent-encoding question itself is pinned as excluded:
// %, spaces, lone surrogates and URL-structural characters never
// survive the scrub, href === file name, and the browser's UTF-8
// percent-encoding of a non-ASCII name decodes back to that name.
// Second surface, zip entry names: attachmentNames uniquified after
// the extension ('photo.png (2)'), so a duplicate attachment lost
// its type — reimport reads mimeType off the suffix and the image
// came back as an octet-stream file.
import { describe, expect, it } from 'vitest';
import { mimeType } from '../core/importer';
import { newPageMeta } from '../core/model';
import type { FileMeta, PageMeta } from '../core/model';
import { attachmentNames } from '../core/portability';
import { buildSite } from '../core/site';
import { pathKey } from '../core/vault/paths';

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(\..*)?$/i;

function siteOf(titles: string[], rootId: string | null = null) {
  const pages: Record<string, PageMeta> = {};
  titles.forEach((title, i) => {
    const id = `p${i}`;
    pages[id] = newPageMeta({
      id,
      parentId: rootId && i > 0 ? rootId : null,
      title,
      order: i,
    });
  });
  return buildSite({ pages, docs: {} }, { rootId, title: 'Site' });
}

const hrefsOf = (site: ReturnType<typeof buildSite>) =>
  site.files.flatMap((file) =>
    [...file.content.matchAll(/href="([^"]+\.html)"/g)].map((match) => match[1]!),
  );

describe('wave26 site page names are never Windows device names', () => {
  it('the scrub cannot reintroduce a reserved stem safeFileName passed', () => {
    const site = siteOf([
      'C.O.N',
      'c%o%n',
      'com.1',
      'lpt.¹',
      'N.U.L',
      'p.r.n',
      'a.u.x',
      'c.o.m.²',
      // stripped joiners/marks/emoji between the letters reassemble it too
      'c\u0316on',
      'c\u200don',
      'c😀on',
    ]);
    for (const file of site.files) expect(RESERVED.test(file.path), file.path).toBe(false);
    // href and file name stay the same string after the fix
    const paths = new Set(site.files.map((file) => file.path));
    for (const href of hrefsOf(site)) expect(paths.has(href), href).toBe(true);
  });

  it('direct reserved titles keep the safeFileName guard', () => {
    const site = siteOf(['CON', 'com1', 'aux.txt']);
    for (const file of site.files) expect(RESERVED.test(file.path), file.path).toBe(false);
  });
});

describe('wave26 page hrefs need no percent-encoding and never 404 or cross pages', () => {
  it('special characters, spaces, %, lone surrogates and emoji never reach an href', () => {
    const site = siteOf([
      '100% coverage',
      'a%2fb',
      '%2e%2e',
      '中文 页面',
      'cafe\u0301',
      'a\uD800b',
      '😀',
      'a#b?c&d"e<f>',
      '  spaced   out  ',
      'İ',
    ]);
    const paths = site.files.map((file) => file.path);
    expect(new Set(paths.map(pathKey)).size).toBe(paths.length);
    for (const href of hrefsOf(site)) {
      expect(href).not.toMatch(/[%#?\s"<>\\]/);
      // what a browser requests, percent-encoded UTF-8, decodes to
      // exactly the file that was written — no 404, no other page
      const requested = decodeURIComponent(new URL(href, 'https://host/site/').pathname.slice(6));
      expect(paths).toContain(requested);
      expect(requested).toBe(href);
    }
  });
});

describe('wave26 duplicate attachments keep their extension last in the zip', () => {
  const meta = (id: string, name: string): FileMeta => ({
    id,
    name,
    type: 'image/png',
    size: 1,
    createdAt: 0,
  });

  it('uniquifying inserts the counter before the extension', () => {
    const files = {
      a: meta('a', 'photo.png'),
      b: meta('b', 'photo.png'),
      c: meta('c', 'photo.png'),
      d: meta('d', 'photo.jpg'),
      e: meta('e', 'archive'),
      f: meta('f', 'archive'),
    };
    const names = attachmentNames(['a', 'b', 'c', 'd', 'e', 'f'], files);
    expect([...names.values()]).toEqual([
      'photo.png',
      'photo (2).png',
      'photo (3).png',
      'photo.jpg',
      'archive',
      'archive (2)',
    ]);
    // the point: reimport still reads the type off the name
    for (const name of [...names.values()].filter((name) => name.includes('photo')))
      expect(mimeType(name)).toMatch(/^image\//);
  });

  it('a pre-existing counter name and case variants still collide', () => {
    const files = {
      a: meta('a', 'photo (2).png'),
      b: meta('b', 'photo.png'),
      c: meta('c', 'PHOTO.PNG'),
    };
    const names = attachmentNames(['a', 'b', 'c'], files);
    expect([...names.values()]).toEqual(['photo (2).png', 'photo.png', 'PHOTO (3).PNG']);
    const keys = [...names.values()].map(pathKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('multi-dot names and İ spellings uniquify on the same key', () => {
    const files = {
      a: meta('a', 'my.photo.png'),
      b: meta('b', 'my.photo.png'),
      c: meta('c', 'İ\u0316.png'),
      d: meta('d', 'i\u0316\u0307.png'),
    };
    const names = attachmentNames(['a', 'b', 'c', 'd'], files);
    expect(names.get('b')).toBe('my.photo (2).png');
    expect(mimeType(names.get('b')!)).toBe('image/png');
    expect(names.get('d')).toContain('(2).png');
  });
});

describe('wave26 re-attack from other angles', () => {
  it('the reserved fix cannot collide with a real page of the fixed name', () => {
    const site = siteOf(['con-page', 'C.O.N', 'C.O.N', 'i.n.d.e.x', 'style.css', 'files', 'katex']);
    const paths = site.files.map((file) => file.path);
    expect(new Set(paths.map(pathKey)).size).toBe(paths.length);
    for (const path of paths) expect(RESERVED.test(path), path).toBe(false);
    expect(paths).toContain('style.css');
    expect(paths.filter((path) => pathKey(path) === 'index.html')).toHaveLength(1);
  });

  it('a reserved-scrub child of a published root is fixed too', () => {
    const site = siteOf(['Home', 'C.O.N', 'index'], 'p0');
    const paths = site.files.map((file) => file.path);
    expect(paths).toContain('index.html');
    for (const path of paths) expect(RESERVED.test(path), path).toBe(false);
    expect(new Set(paths.map(pathKey)).size).toBe(paths.length);
  });
});
