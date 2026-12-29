// @vitest-environment happy-dom
// wave96: editor/Media.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "Media").
// Encoded promise (pastedImageSrc comment): pages that lazy-load keep a
// tiny stand-in as src and the real address in data-src, and a picture in
// several sizes may have only srcset, its first is taken. The stand-in
// test only knows data:image/gif|svg, an unusable src (blob:, a bare
// relative path) counts as the real picture and shadows the lazy/srcset
// address, and srcset is split on every comma, so a candidate URL that
// itself contains a comma (the usual CDN transform form) is truncated.
import { describe, expect, it } from 'vitest';
import { pastedImageSrc } from './editor/Media';

function img(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.querySelector('img')!;
}

describe('pasted picture address', () => {
  it('A1 takes a srcset candidate whose URL contains a comma whole', () => {
    const el = img(
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" ' +
        'srcset="https://cdn.example.org/img,w_800/cat.jpg 800w, https://cdn.example.org/cat.jpg 400w">',
    );
    expect(pastedImageSrc(el)).toBe('https://cdn.example.org/img,w_800/cat.jpg');
  });

  it('A2 falls back to data-src when src is a session-local blob address', () => {
    const el = img('<img src="blob:https://example.org/9f2c" data-src="https://example.org/cat.jpg">');
    expect(pastedImageSrc(el)).toBe('https://example.org/cat.jpg');
  });

  it('A3 falls back to srcset when src is a bare relative path', () => {
    const el = img('<img src="/img/cat.jpg" srcset="https://example.org/cat.jpg 800w">');
    expect(pastedImageSrc(el)).toBe('https://example.org/cat.jpg');
  });

  it('A4 treats a tiny data:image/png stand-in as a placeholder when data-src holds the real one', () => {
    const el = img(
      '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=" ' +
        'data-src="https://example.org/cat.jpg">',
    );
    expect(pastedImageSrc(el)).toBe('https://example.org/cat.jpg');
  });

  it('B1 keeps a real https src over data-src', () => {
    const el = img('<img src="https://example.org/cat.jpg" data-src="https://example.org/big.jpg">');
    expect(pastedImageSrc(el)).toBe('https://example.org/cat.jpg');
  });

  it('B2 keeps a data image src when nothing lazy stands behind it', () => {
    const el = img('<img src="data:image/png;base64,iVBORw0KGgo=">');
    expect(pastedImageSrc(el)).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('B3 makes a protocol-relative srcset candidate whole', () => {
    const el = img('<img srcset="//cdn.example.org/cat.jpg 800w, //cdn.example.org/dog.jpg 400w">');
    expect(pastedImageSrc(el)).toBe('https://cdn.example.org/cat.jpg');
  });

  it('C1 skips a data candidate in srcset and takes the https one after it', () => {
    const el = img(
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" ' +
        'srcset="data:image/png;base64,iVBORw0KGgo= 1x, https://example.org/cat.jpg 2x">',
    );
    expect(pastedImageSrc(el)).toBe('https://example.org/cat.jpg');
  });

  it('C2 takes a comma-bearing candidate from a picture source srcset', () => {
    const el = img(
      '<picture><source srcset="https://cdn.example.org/img,w_1200/cat.webp 1200w">' +
        '<img src="blob:https://example.org/9f2c"></picture>',
    );
    expect(pastedImageSrc(el)).toBe('https://cdn.example.org/img,w_1200/cat.webp');
  });

  it('C3 returns null when no usable address exists anywhere', () => {
    expect(pastedImageSrc(img('<img src="/img/cat.jpg">'))).toBeNull();
    expect(pastedImageSrc(img('<img>'))).toBeNull();
  });
});
