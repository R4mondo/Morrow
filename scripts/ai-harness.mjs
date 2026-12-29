#!/usr/bin/env node
// Launches src/shell/localAiHarnessCli.ts through Vite's SSR module loader
// so the CLI runs directly against WOOP's real TypeScript modules with zero
// extra build step or dependencies.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});

let exitCode = 0;
try {
  const mod = await server.ssrLoadModule('/src/shell/localAiHarnessCli.ts');
  exitCode = await mod.runLocalAiHarnessCli(process.argv.slice(2));
} catch (error) {
  console.error('[ai-harness] Fatal error:', error instanceof Error ? error.message : String(error));
  exitCode = 1;
} finally {
  await server.close();
}

process.exit(exitCode);
