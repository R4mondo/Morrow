import { describe, expect, it } from 'vitest';
import { sanitizeCustomCss } from '../app/customCss';

// wave61: customCss escape-obfuscation residual (registered wave4, never attacked).
// Encoded promise in customCss.ts: a foreign vault's auto-applied style.css must
// not become a beacon — external @import/url() loads are stripped, data:/blob: stay.
describe('wave61 customCss escape obfuscation', () => {
  const evil = 'evil.example';

  it('strips escape-obfuscated url() beacons', () => {
    for (const css of [
      String.raw`body{background:u\72l(https://${evil}/a)}`,
      String.raw`body{background:\url(https://${evil}/b)}`,
      String.raw`body{background:U\52L(https://${evil}/c)}`,
      String.raw`body{background:\000075rl(https://${evil}/d)}`,
      String.raw`body{background:\75 rl(https://${evil}/e)}`,
      String.raw`@font-face{src:u\72l(https://${evil}/f.woff2)}`,
    ]) {
      expect(sanitizeCustomCss(css), css).not.toContain(evil);
    }
  });

  it('strips escape-obfuscated @import, string and url forms', () => {
    for (const css of [
      String.raw`@\69mport "https://${evil}/x.css";`,
      String.raw`@im\70ort 'https://${evil}/y.css';`,
      String.raw`@\69mport u\72l(https://${evil}/z.css);`,
    ]) {
      const out = sanitizeCustomCss(css);
      expect(out, css).not.toContain(evil);
      expect(out, css).not.toMatch(/@import/i);
    }
  });

  it('strips image-set string-form beacons, incl. escaped hyphen and mixed candidates', () => {
    for (const css of [
      `body{background:image-set("https://${evil}/a.png" 1x)}`,
      `body{background:-webkit-image-set("https://${evil}/b.png" 1x)}`,
      String.raw`body{background:image\-set("https://${evil}/c.png" 1x)}`,
      `body{background:image-set(url(data:image/png;base64,AAAA) 1x, "https://${evil}/d.png" 2x)}`,
      `body{background:image-set("relative.png" 1x)}`,
    ]) {
      const out = sanitizeCustomCss(css);
      expect(out, css).not.toContain(evil);
      expect(out, css).not.toContain('relative.png');
    }
  });

  it('pins: data:/blob: and ordinary CSS survive, incl. escaped data url', () => {
    const out = sanitizeCustomCss(
      String.raw`.a{color:red;background:u\72l(data:image/png;base64,AAAA)}` +
        `.b{background:url(blob:https://app.local/id)}` +
        String.raw`.c{content:"\201C"}` +
        String.raw`.foo\:bar{margin:0}`,
    );
    expect(out).toContain('color:red');
    expect(out).toContain('data:image/png;base64,AAAA');
    expect(out).toContain('blob:https://app.local/id');
    expect(out).toContain(String.raw`"\201C"`);
    expect(out).toContain(String.raw`.foo\:bar`);
  });

  it('second wave: escaped image-set keyword and newline-terminated escape', () => {
    for (const css of [
      String.raw`body{background:im\61ge-set("https://${evil}/a.png" 1x)}`,
      'body{background:\\75\nrl(https://' + evil + '/b)}',
      String.raw`@IMPORT "https://${evil}/c.css";`,
    ]) {
      expect(sanitizeCustomCss(css), css).not.toContain(evil);
    }
    expect(sanitizeCustomCss('body{background:image-set("data:image/png;base64,AAAA" 1x)}')).toContain(
      'data:image/png;base64,AAAA',
    );
  });

  it('pins: already fail-closed forms stay stripped', () => {
    for (const css of [
      String.raw`body{background:url(\68ttps://${evil}/a)}`,
      `body{background:url( https://${evil}/b )}`,
      `@import "https://${evil}/c.css";`,
    ]) {
      expect(sanitizeCustomCss(css), css).not.toContain(evil);
    }
  });
});
