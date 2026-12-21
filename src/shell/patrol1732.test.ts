// Patrol 1732 (kimi26): low-priority queue audit.
// Definite L2: opaque .morrow-enc names shown where the original
// name is resolvable (property chip / canvas FileCard / Files list
// orphan + plain-container), and withheldSeen never retrying on a
// manual sync + growing without bound. Registered for Raymond
// instead (ledger): canvas text-card classification UI, shared
// bookkeeping wording, nested properties classification.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rememberWithheld, withheldKey } from '../core/sync';

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8');

describe('opaque attachment names resolve to the original name', () => {
  it('attachments platform resolves stored names, locked reads retry later', () => {
    const attachments = read('src/app/platform/attachments.ts');
    expect(attachments).toMatch(/export function useStoredFileName/);
    expect(attachments).toMatch(/isEncryptedFilePath\(path\)/);
    // patrol 1742: cached per session + lock epoch, so a locked
    // answer (and an unlocked name) never outlives a lock/unlock
    expect(attachments).toMatch(/lockEpoch/);
    expect(attachments).toMatch(/WeakMap/);
  });

  it('property chip, canvas FileCard and Files list use it, never the opaque name', () => {
    const chip = read('src/app/components/database/PropertyValue.tsx');
    expect(chip).toMatch(/useStoredFileName\(path\)/);
    expect(chip).not.toMatch(/title=\{path\}/);
    const canvas = read('src/app/components/CanvasView.tsx');
    expect(canvas).toMatch(/useStoredFileName\(path\)/);
    expect(canvas).not.toMatch(/alt=\{path\}/);
    expect(canvas).not.toMatch(/canvas-file">\{path/);
    const files = read('src/app/components/FilesView.tsx');
    expect(files).toMatch(/useStoredFileName\(file\.id\)/);
  });
});

describe('withheldSeen: bounded, manual sync retries', () => {
  it('rememberWithheld caps the set, oldest evicted first', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 600; i++) rememberWithheld(seen, withheldKey('peer', `p${i}.md`, 'h'));
    expect(seen.size).toBeLessThanOrEqual(512);
    expect(seen.has(withheldKey('peer', 'p599.md', 'h'))).toBe(true);
    expect(seen.has(withheldKey('peer', 'p0.md', 'h'))).toBe(false);
  });

  it('manual sync from settings retries withheld files', () => {
    const sync = read('src/app/sync.ts');
    expect(sync).toMatch(/retryWithheld/);
    const settings = read('src/app/components/SyncSettings.tsx');
    expect(settings).toMatch(/syncWith\(peerId, \{ retryWithheld: true \}\)/);
  });
});
