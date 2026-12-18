// W-04: the seed generator must only stamp whitelisted demo files.
// An unknown file in the source vault (a real client note dropped in)
// must fail the run without touching the output — never be marked
// synthetic + L2 + CC BY into the public bundle.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import seed from './seed-vault.json';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/seed-aldermere.mjs');

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** a source vault holding exactly the currently seeded files */
function sourceVault(mutate?: (files: Record<string, string>) => void): { vault: string; out: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'whoop-seed-'));
  dirs.push(root);
  const vault = path.join(root, 'vault');
  const files: Record<string, string> = { ...(seed.files as Record<string, string>) };
  mutate?.(files);
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(vault, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return { vault, out: path.join(root, 'seed-out.json') };
}

function runSeed(vault: string, out: string): { status: number; output: string } {
  try {
    const output = execFileSync('node', [script, vault, out], { encoding: 'utf8' });
    return { status: 0, output };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

describe('seed-aldermere whitelist (W-04)', () => {
  it('regenerates the current seed from whitelisted files only', () => {
    const { vault, out } = sourceVault();
    const { status, output } = runSeed(vault, out);
    expect(status, output).toBe(0);
    const regenerated = JSON.parse(readFileSync(out, 'utf8')) as typeof seed;
    expect(Object.keys(regenerated.files)).toEqual(Object.keys(seed.files));
    expect(regenerated.files).toEqual(seed.files);
  });

  it('refuses an unknown file, exits non-zero, and does not rewrite the output', () => {
    const { vault, out } = sourceVault((files) => {
      files['client-note.md'] = 'Real client material that must never be seeded.\n';
    });
    writeFileSync(out, 'sentinel: previous seed\n');
    const { status, output } = runSeed(vault, out);
    expect(status).not.toBe(0);
    expect(output).toContain('client-note.md');
    expect(readFileSync(out, 'utf8')).toBe('sentinel: previous seed\n');
  });

  it('refuses an unknown non-markdown file too', () => {
    const { vault, out } = sourceVault((files) => {
      files['Evidence/scan.pdf'] = 'binary-ish real exhibit';
    });
    const { status, output } = runSeed(vault, out);
    expect(status).not.toBe(0);
    expect(output).toContain('Evidence/scan.pdf');
  });

  it('refuses when a whitelisted file is missing', () => {
    const { vault, out } = sourceVault((files) => {
      delete files['Home.md'];
    });
    const { status, output } = runSeed(vault, out);
    expect(status).not.toBe(0);
    expect(output).toContain('Home.md');
  });

  it('CRLF frontmatter with classification L3 is not downgraded to L2 (seed P2-3)', () => {
    const { vault, out } = sourceVault((files) => {
      files['Home.md'] = '---\r\nsynthetic: true\r\nclassification: L3\r\n---\r\n\r\nHome body.\r\n';
    });
    const { status, output } = runSeed(vault, out);
    expect(status, output).toBe(0);
    const regenerated = JSON.parse(readFileSync(out, 'utf8')) as typeof seed;
    const home = (regenerated.files as Record<string, string>)['Home.md']!;
    expect(home).toContain('classification: L3');
    expect(home).not.toContain('classification: L2');
    expect(home.match(/synthetic:/g)).toHaveLength(1);
  });
});
