// Configuration and feature-gate helper for Morrow MCP.
// Reads persistent MCP state from Morrow's app data or environment variables.
//
// S1 (kimi26): the switch has one authority — the app-level
// <appData>/Morrow/mcp.json the desktop writes (paths::data_dir in
// Rust: config_dir()/Morrow, i.e. APPDATA on Windows,
// ~/Library/Application Support on macOS, $XDG_CONFIG_HOME or
// ~/.config on Linux). A vault-level <vault>/.morrow/mcp.json can
// only veto (enabled:false): a received or synced vault must never
// switch MCP on for itself. MORROW_MCP_ENABLED remains the
// operator's explicit override in the client configuration.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** Morrow's app-data folder, matching Rust paths::data_dir(). */
export function appDataDir(): string {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA
      : process.platform === 'darwin'
        ? path.join(process.env.HOME ?? '', 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || path.join(process.env.HOME ?? '', '.config');
  return path.join(base ?? '', 'Morrow');
}

async function readEnabled(file: string): Promise<boolean | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { enabled?: boolean };
    return typeof parsed.enabled === 'boolean' ? parsed.enabled : null;
  } catch {
    return null;
  }
}

export async function isMcpConfigEnabled(customVaultPath?: string): Promise<boolean> {
  // Explicit environment variable override takes top priority
  if (process.env.MORROW_MCP_ENABLED !== undefined) {
    return process.env.MORROW_MCP_ENABLED === '1' || process.env.MORROW_MCP_ENABLED === 'true';
  }

  // patrol 1152 B2: no test-mode bypass (NODE_ENV=test/VITEST used
  // to switch MCP on past the app switch and the vault veto; tests
  // set MORROW_MCP_ENABLED explicitly), and a relative appData path
  // (HOME/APPDATA unset, XDG_CONFIG_HOME relative) resolves against
  // cwd, where a planted .config/Morrow/mcp.json self-enabled the
  // server. Only an absolute app-data folder may switch it on.
  const appData = appDataDir();
  if (!path.isAbsolute(appData)) return false;
  const enabled = (await readEnabled(path.join(appData, 'mcp.json'))) ?? false;
  if (!enabled) return false;

  // Vault-level veto only: enabled:false in <vault>/.morrow/mcp.json
  // switches this vault off; enabled:true there switches nothing on.
  if (customVaultPath) {
    const veto = await readEnabled(path.join(customVaultPath, '.morrow', 'mcp.json'));
    if (veto === false) return false;
  }

  return true;
}
