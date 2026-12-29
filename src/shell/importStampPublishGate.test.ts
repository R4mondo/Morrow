// Repair queue slice 1 (2026-12-21, kimi26 audit 0632): P0-1 an
// imported page's self-declared `synthetic: true` stamp survived
// quarantineImportedClassification, so a forged file dropped into an
// all-synthetic demo/judge vault read L2 and could leave via the
// cloud rail; P1-1 same root, a forged importedClassificationClaim
// survived and raised the downgrade banner for a page that was never
// quarantined. P0-2 publishSite did not refuse an encrypted root:
// buildSite excluded the root itself but published its live children,
// put the encrypted root title in every nav, and emitted
// href="undefined". P1-6 same shape: exportPagePdf had no encrypted
// gate while md/html/docx refuse.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportPagePdf, publishSite } from '../app/operations';
import { clearPropertyHistory, setSession } from '../app/workspace';
import { applyCommand } from '../core/commands';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta, WorkspaceState } from '../core/model';
import { ok } from '../core/result';
import { buildSite } from '../core/site';
import type { WorkspaceRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { effectiveLevel, pageIsSynthetic, vaultIsSynthetic } from './ai';

const body = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });
const stateOf = (pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((entry) => [entry.id, entry])),
  docs: Object.fromEntries(pages.map((entry) => [entry.id, body(`body-${entry.id}`)])),
});
function insertInto(state: WorkspaceState, incoming: PageMeta): WorkspaceState {
  const r = applyCommand(state, {
    type: 'pages.insert',
    pages: [incoming],
    docs: { [incoming.id]: body('REAL-CLIENT-SECRET') },
  });
  if (!r.ok) throw new Error(r.error);
  return r.value.state;
}
const syntheticVault = () =>
  stateOf([page('demo-a', { extra: { synthetic: true } }), page('demo-b', { extra: { synthetic: true } })]);

describe('P0-1 imported synthetic stamp is not authoritative', () => {
  it('forged synthetic page into an all-synthetic vault stays L3 and breaks vault synthetic', () => {
    const before = syntheticVault();
    expect(vaultIsSynthetic(before)).toBe(true);
    const after = insertInto(before, page('forged', { title: 'Forged', extra: { synthetic: true } }));
    const imported = after.pages.forged!;
    expect(imported.extra?.synthetic).toBeUndefined();
    expect(pageIsSynthetic(imported)).toBe(false);
    expect(vaultIsSynthetic(after)).toBe(false);
    expect(effectiveLevel(imported, after)).toBe('L3');
  });

  it('string/case variants and properties-bag synthetic stamps are stripped too', () => {
    for (const incoming of [
      page('f1', { extra: { synthetic: 'true' } }),
      page('f2', { extra: { Synthetic: ' TRUE ' } }),
      page('f3', { properties: { synthetic: true } }),
    ]) {
      const after = insertInto(syntheticVault(), incoming);
      const imported = after.pages[incoming.id]!;
      expect(pageIsSynthetic(imported)).toBe(false);
      expect(imported.extra?.synthetic).toBeUndefined();
      expect(imported.properties?.synthetic).toBeUndefined();
      expect(effectiveLevel(imported, after)).toBe('L3');
    }
  });

  it('synthetic plus a low classification claim quarantines to L3 with only the real claim kept', () => {
    const after = insertInto(
      syntheticVault(),
      page('forged', { extra: { synthetic: true, classification: 'L0' } }),
    );
    const imported = after.pages.forged!;
    expect(imported.extra?.synthetic).toBeUndefined();
    expect(imported.extra?.classification).toBe('L3');
    expect(imported.extra?.importedClassificationClaim).toBe('L0');
    expect(effectiveLevel(imported, after)).toBe('L3');
  });

  it('a non-release synthetic value and unrelated frontmatter survive import', () => {
    const after = insertInto(syntheticVault(), page('plain', { extra: { synthetic: false, note: 'hi' } }));
    expect(after.pages.plain!.extra).toEqual({ synthetic: false, note: 'hi' });
  });
});

describe('P1-1 forged importedClassificationClaim is cleared on insert', () => {
  it('claim with no classification does not survive (no banner for a page never quarantined)', () => {
    const after = insertInto(
      syntheticVault(),
      page('forged', { extra: { importedClassificationClaim: 'L0' } }),
    );
    expect(after.pages.forged!.extra?.importedClassificationClaim).toBeUndefined();
    expect(effectiveLevel(after.pages.forged!, after)).toBe('L3');
  });

  it('claim beside an L3 or unparseable classification does not survive either', () => {
    for (const incoming of [
      page('c1', { extra: { classification: 'L3', importedClassificationClaim: 'L0' } }),
      page('c2', { extra: { classification: 'junk', ImportedClassificationClaim: 'L0' } }),
      page('c3', { properties: { importedClassificationClaim: 'L0' } }),
    ]) {
      const after = insertInto(syntheticVault(), incoming);
      const imported = after.pages[incoming.id]!;
      expect(imported.extra?.importedClassificationClaim).toBeUndefined();
      expect(imported.properties?.importedClassificationClaim).toBeUndefined();
      expect(effectiveLevel(imported, after)).toBe('L3');
    }
  });

  it('a forged claim does not override the claim from a real quarantine', () => {
    const after = insertInto(
      syntheticVault(),
      page('forged', {
        extra: { classification: 'L2', importedClassificationClaim: 'L0' },
      }),
    );
    expect(after.pages.forged!.extra?.importedClassificationClaim).toBe('L2');
    expect(effectiveLevel(after.pages.forged!, after)).toBe('L3');
  });
});

describe('P0-2 buildSite refuses a root that is not itself publishable', () => {
  const tree = (rootFields: Partial<PageMeta>) =>
    stateOf([
      page('root', { title: 'SECRET-ROOT-TITLE', ...rootFields }),
      page('child', { parentId: 'root', title: 'Child' }),
    ]);

  it.each([
    ['encrypted', { encrypted: true }, undefined],
    ['trashed', { trashedAt: 1 }, undefined],
    ['unreadable', {}, new Set<PageId>(['root'])],
  ] as const)('%s root publishes zero files and leaks no title', (_label, fields, unreadable) => {
    const site = buildSite(tree(fields), { rootId: 'root', title: 'Site', unreadable });
    expect(site.files).toEqual([]);
    expect(site.assets.size).toBe(0);
  });

  it('a missing root publishes nothing instead of the whole vault', () => {
    const site = buildSite(tree({}), { rootId: 'gone', title: 'Site' });
    expect(site.files).toEqual([]);
    expect(site.assets.size).toBe(0);
  });

  it('a normal root still publishes itself and its children', () => {
    const site = buildSite(tree({}), { rootId: 'root', title: 'Site' });
    const html = site.files.map((file) => file.content).join('\n');
    expect(site.files.some((file) => file.path === 'index.html')).toBe(true);
    expect(html).toContain('Child');
    expect(html).not.toContain('href="undefined"');
  });
});

const metaWrites: string[] = [];
async function open(pages: PageMeta[], unreadable: PageId[] = []) {
  metaWrites.length = 0;
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((entry) => [entry.id, body(`body-${entry.id}`)])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: () => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: (name: string) => {
      metaWrites.push(name);
      return Promise.resolve();
    },
    close: () => {},
  };
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
  clearPropertyHistory();
  return opened.value;
}

describe('P0-2/P1-6 operations refuse encrypted pages like md/html/docx', () => {
  it('publishSite on an encrypted root records no egress and saves nothing', async () => {
    await open([
      page('root', { title: 'SECRET-ROOT-TITLE', encrypted: true }),
      page('child', { parentId: 'root', title: 'Child' }),
    ]);
    await publishSite('root');
    expect(metaWrites).toEqual([]);
  });

  it('publishSite on a trashed root records no egress and saves nothing', async () => {
    await open([
      page('root', { title: 'Trashed Root', trashedAt: 1 }),
      page('child', { parentId: 'root', title: 'Child' }),
    ]);
    await publishSite('root');
    expect(metaWrites).toEqual([]);
  });

  it('exportPagePdf refuses an encrypted page before any print path', async () => {
    await open([page('vault', { title: 'Vault', encrypted: true })]);
    await exportPagePdf('vault');
    expect(metaWrites).toEqual([]);
    // desktop is null under test, so the gate itself is pinned by
    // source order: the encrypted refusal precedes the desktop check
    // and uses the same toast as md/html/docx.
    const source = readFileSync('src/app/operations.ts', 'utf8');
    const pdf = source.slice(source.indexOf('export async function exportPagePdf'));
    const gate = pdf.indexOf('page.encrypted');
    expect(gate).toBeGreaterThan(-1);
    expect(pdf.slice(gate, gate + 200)).toContain('encryptedNotExported');
    expect(gate).toBeLessThan(pdf.indexOf('!desktop'));
  });
});
