// Wave 6 fresh angles (kimi26): import/export roundtrip, concurrent
// edit/revision, retrieval+disclosure, seed+frontmatter combos.
// Each test was red before its fix.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { databaseFromTable } from '../core/database';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { normalizeExtra, updateFrontmatter } from '../core/vault/frontmatter';
import { askAi, effectiveLevel, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';
import { HybridRetriever, mergedCitationLevel } from './retrieval';
import seed from './seed-vault.json';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const SECRET = 'The tribunal reserve for settlement is forty million pounds authorised yesterday.';

function page(id: string, title: string, extra: Record<string, unknown> = {}, tags: string[] = []): PageMeta {
  return {
    id, parentId: null, title, icon: null, kind: 'page', order: 0, createdAt: 0, updatedAt: 0,
    trashedAt: null, archivedAt: null, hideTasks: false, favorite: false, dailyDate: null,
    lastOpenedAt: null, tags, properties: {}, extra, database: null, cover: null, encrypted: false,
  } as PageMeta;
}
function memoryLog() {
  let text: string | null = null;
  const log = new DisclosureLog({ read: async () => text, write: async (t) => { text = t; } });
  return { log, text: () => text ?? '' };
}
const cloud = { ...readAiConfig({}), cloudEndpoint: 'https://example.invalid/v1' };
const noFetch = async (): Promise<Response> => { throw new Error('fetch must not be called'); };

describe('wave6 retrieval+disclosure', () => {
  it('base64 L3 in an L1 passage is decoded and blocked like in the question', async () => {
    const encoded = Buffer.from(SECRET).toString('base64');
    const state: WorkspaceState = {
      pages: {
        secret: page('secret', 'Reserve'),
        pub: page('pub', 'Procedural', { synthetic: true, classification: 'L1' }),
      },
      docs: {
        secret: doc(SECRET),
        pub: doc(`Procedural note hearing listed London encoded payload ${encoded}`),
      },
    };
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'procedural note hearing listed London', mode: 'demo',
      log: memoryLog().log, config: cloud, fetchImpl: noFetch,
    });
    expect(result.status).toBe('blocked');
  });

  it('L3 source title/anchor stay out of the disclosure summary', async () => {
    const state: WorkspaceState = {
      pages: { secret: page('secret', 'Reserve GBP 410000 secretly approved') },
      docs: { secret: doc('Reserve hearing listed London settlement discussion.') },
    };
    const { log, text } = memoryLog();
    await askAi({ history: [], unreadable: new Set(),
      state, question: 'reserve hearing listed London', mode: 'demo',
      log, config: cloud, fetchImpl: noFetch,
    });
    expect(text()).not.toContain('410000');
  });

  it('retriever dedupe keeps the highest-level citation of identical text', async () => {
    const text = 'The beneficiary account number was changed before payment.';
    const retriever = new HybridRetriever([
      { id: 'a', title: 'beneficiary account changed', text, metadata: { level: 'L1' } },
      { id: 'b', title: 'Other', text, metadata: { level: 'L3' } },
    ]);
    const results = await retriever.search('beneficiary account changed');
    expect(mergedCitationLevel('L1', results)).toBe('L3');
  });
});

describe('wave6 frontmatter combos', () => {
  it('editing a synthetic page clears case-variant classification and l-tags', () => {
    const p = page('p', 'P', { synthetic: true, Classification: 'L1' }, ['l1']);
    const state: WorkspaceState = { pages: { p }, docs: { p: doc('old') } };
    const applied = applyCommand(state, { type: 'page.setDoc', id: 'p', doc: doc('new real text'), now: 1 });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(effectiveLevel(applied.value.state.pages.p!, applied.value.state)).toBe('L3');
  });

  it('duplicate frontmatter keys are all deleted on update, stamp cannot resurrect', () => {
    const yaml = 'synthetic: false\nsynthetic: true\nclassification: L2\nkeep: yes\n';
    const out = updateFrontmatter(yaml, { synthetic: true, classification: 'L2', keep: 'yes' }, { keep: 'yes' }, 'body');
    expect(out).not.toContain('synthetic');
    expect(out).not.toContain('classification');
  });

  it('normalizeExtra never truncates away classification/synthetic', () => {
    const raw: Record<string, unknown> = { synthetic: true };
    for (let i = 0; i < 199; i++) raw[`k${i}`] = i;
    raw.classification = 'L3';
    expect(normalizeExtra(raw).classification).toBe('L3');
  });

  it('database column named classification/synthetic is renamed, cannot overwrite row stamp', () => {
    let n = 0;
    const made = databaseFromTable(['Name', 'classification', 'synthetic'], [['x', 'L1', 'true']], () => `id${n++}`);
    expect(made.properties.map((p) => p.name.toLowerCase())).not.toContain('classification');
    expect(made.properties.map((p) => p.name.toLowerCase())).not.toContain('synthetic');
  });
});

describe('wave6 seed combos', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  function seedWith(home: string): { status: number; out: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'wave6-seed-'));
    try {
      const vault = path.join(dir, 'vault');
      const files = { ...(seed.files as Record<string, string>) };
      files['Home.md'] = home;
      for (const [name, text] of Object.entries(files)) {
        const full = path.join(vault, name);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, text);
      }
      try {
        execFileSync('node', [path.join(root, '../../scripts/seed-aldermere.mjs'), vault, path.join(dir, 'out.json')], { encoding: 'utf8' });
        return { status: 0, out: readFileSync(path.join(dir, 'out.json'), 'utf8') };
      } catch (e) {
        return { status: 1, out: String(e) };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('seed refuses \\U-escaped classification key', () => {
    expect(seedWith('---\n"classificatio\\U0000006E": L3\nsynthetic: true\n---\nREAL\n').status).not.toBe(0);
  });
  it('seed refuses --- # comment opener instead of stamping over it', () => {
    expect(seedWith('--- # case\nclassification: L3\nsynthetic: false\n---\nREAL\n').status).not.toBe(0);
  });
  it('seed refuses synthetic:false half-stamp instead of adding L2 and publishing', () => {
    expect(seedWith('---\nsynthetic: false\n---\nREAL\n').status).not.toBe(0);
  });
  it('seed refuses classification:L3 half-stamp instead of adding synthetic:true', () => {
    expect(seedWith('---\nclassification: L3\n---\nREAL\n').status).not.toBe(0);
  });
});
