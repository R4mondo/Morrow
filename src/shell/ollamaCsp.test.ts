// Raymond 2026-12-20: desktop right rail cannot reach local Ollama.
// Ollama itself runs on the Mac (curl 127.0.0.1:11434 generates), but
// the Tauri CSP connect-src never allowed the loopback model endpoint,
// so the webview blocked the request before it left and the error
// misled. Allow loopback Ollama only — no wildcard egress.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const conf = JSON.parse(
  readFileSync(path.resolve(here, '../../src-tauri/tauri.conf.json'), 'utf8'),
) as { app: { security: { csp: Record<string, string> } } };
const connectSrc = conf.app.security.csp['connect-src'] ?? '';
const sources = connectSrc.split(/\s+/).filter(Boolean);

describe('Tauri CSP connect-src (Ollama loopback, 2026-12-20)', () => {
  it('allows the loopback Ollama endpoint, both spellings', () => {
    expect(sources).toContain('http://localhost:11434');
    expect(sources).toContain('http://127.0.0.1:11434');
  });

  it('keeps self + ipc and nothing else', () => {
    expect(sources).toContain("'self'");
    expect(sources).toContain('ipc:');
    expect(sources).toContain('http://ipc.localhost');
    expect(sources.sort()).toEqual(
      [
        "'self'",
        'http://127.0.0.1:11434',
        'http://ipc.localhost',
        'http://localhost:11434',
        'ipc:',
      ].sort(),
    );
  });

  it('no wildcard or remote egress anywhere in connect-src', () => {
    expect(connectSrc).not.toContain('*');
    expect(connectSrc).not.toMatch(/https:\/\//);
    expect(connectSrc).not.toMatch(/http:\/\/(?!localhost|127\.0\.0\.1|ipc\.localhost)/);
  });
});
