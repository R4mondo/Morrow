// Regression guard for the Whoop build's stripped native surface
// (security-locate P1-A/C/D): the old shell's assistant commands, the
// MCP server commands and the arbitrary-URL calendar fetcher must stay
// unregistered, unpackaged and unbuilt. Model egress is the shell
// gateway only; no external agent gets vault access.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const REMOVED_COMMANDS = [
  'fetch_calendar',
  'ai_settings',
  'ai_configure',
  'ai_models',
  'ai_turn',
  'ai_cancel',
  'mcp_launch',
  'mcp_set_enabled',
  'mcp_is_enabled',
];

describe('whoop native surface stays stripped', () => {
  it('registers none of the removed Tauri commands and compiles neither module', () => {
    const lib = read('src-tauri/src/lib.rs');
    for (const name of REMOVED_COMMANDS) {
      expect(lib).not.toMatch(new RegExp(`^\\s+${name},$`, 'm')); // handler entry
      expect(lib).not.toMatch(new RegExp(`fn ${name}\\b`)); // command body
    }
    // morrow-file responses carry no CORS wildcard
    expect(lib).not.toContain('.header("Access-Control-Allow-Origin"');
    expect(lib).not.toMatch(/^mod ai;$/m);
    expect(lib).not.toMatch(/^mod mcp;$/m);
  });

  it('exposes no frontend bridge to the removed commands', () => {
    const bridge = read('src/app/platform/tauri.ts');
    for (const name of REMOVED_COMMANDS) {
      expect(bridge).not.toContain(`invoke('${name}'`);
      expect(bridge).not.toContain(`invoke<string>('${name}'`);
    }
  });

  it('bundles no MCP server and builds the Whoop shell for desktop', () => {
    const conf = JSON.parse(read('src-tauri/tauri.conf.json')) as {
      build: { beforeBuildCommand: string };
      bundle: { resources?: Record<string, string> };
    };
    expect(conf.build.beforeBuildCommand).toContain('build:whoop-web');
    expect(JSON.stringify(conf.bundle.resources ?? {})).not.toContain('mcp');
    expect(read('src-tauri/tauri.conf.json')).not.toContain('dist-mcp');
  });

  it('build chain produces no MCP server', () => {
    const pkg = JSON.parse(read('package.json')) as {
      bin?: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['build:mcp']).toBeUndefined();
    expect(pkg.scripts['build:web']).not.toContain('mcp');
    expect(pkg.scripts['build:whoop-web']).not.toContain('mcp');
    expect(JSON.stringify(pkg.bin ?? {})).not.toContain('mcp');
  });
});
