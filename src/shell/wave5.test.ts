// Wave 5 fresh angles (kimi26): assembled-context carrier scan, doc
// attrs blind spot, ancestor trash, disclosure export injection/dedup/
// field validation, seed key spellings, database property swallowing
// classification, __proto__ extra. Each test was red before its fix.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DatabaseDef, DocNode, PageMeta, WorkspaceState } from '../core/model';
import { normalizeExtra } from '../core/vault/frontmatter';
import { readPageText, reservedPropertyName, takeProperties } from '../core/vault/pageFile';
import { askAi, effectiveLevel, pageIsSynthetic, questionLevel, readAiConfig, retrieve } from './ai';
import { livePages } from './data';
import { DisclosureLog, disclosureMarkdown, exportGate, parseDisclosure, type DisclosureEntry } from './disclosure';
import seed from './seed-vault.json';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const SECRET = 'The tribunal reserve for settlement is forty million pounds authorised yesterday.';

function page(id: string, title: string, extra: Record<string, unknown> = {}, parentId: string | null = null): PageMeta {
  return {
    id, parentId, title, icon: null, kind: 'page', order: 0, createdAt: 0, updatedAt: 0,
    trashedAt: null, archivedAt: null, hideTasks: false, favorite: false, dailyDate: null,
    lastOpenedAt: null, tags: [], properties: {}, extra, database: null, cover: null, encrypted: false,
  } as PageMeta;
}

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({ read: async () => text, write: async (t) => { text = t; } });
}
const cloud = { ...readAiConfig({}), cloudEndpoint: 'https://example.invalid/v1' };
const noFetch = async (): Promise<Response> => { throw new Error('fetch must not be called'); };

describe('wave5 AI context assembly', () => {
  it('an L1 passage quoting L3 verbatim is blocked, not sent at host level', async () => {
    const state: WorkspaceState = {
      pages: {
        secret: page('secret', 'Reserve', { synthetic: true, classification: 'L3' }),
        pub: page('pub', 'Procedural', { synthetic: true, classification: 'L1' }),
      },
      docs: {
        secret: doc(SECRET),
        pub: doc(`Procedural note hearing listed London. ${SECRET}`),
      },
    };
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'procedural note hearing listed London', mode: 'demo',
      log: memoryLog(), config: cloud, fetchImpl: noFetch,
    });
    expect(result.status).toBe('blocked');
  });

  it('quote sourceTitle carrying an L3 sentence is classified, not just pageId', async () => {
    const state: WorkspaceState = {
      pages: {
        secret: page('secret', 'Vault', { synthetic: true, classification: 'L3', note: SECRET }),
        pub: page('pub', 'Procedural', { synthetic: true, classification: 'L1' }),
      },
      docs: { secret: doc('Unrelated body text.'), pub: doc('The hearing is listed in London.') },
    };
    const result = await askAi({ history: [], unreadable: new Set(),
      state, question: 'hearing listed London', mode: 'demo', log: memoryLog(), config: cloud,
      fetchImpl: noFetch,
      quote: { text: 'hearing listed', pageId: 'pub', sourceTitle: SECRET },
    });
    expect(result.status).toBe('blocked');
  });

  it('doc node attrs (bookmark title) are carriers too', () => {
    const state: WorkspaceState = {
      pages: { secret: page('secret', 'Links') },
      docs: {
        secret: {
          type: 'doc',
          content: [{ type: 'bookmark', attrs: { title: 'settlement reserve forty million pounds authorised yesterday', href: 'https://example.invalid' } }],
        },
      },
    };
    expect(questionLevel(state, 'Explain settlement reserve forty million pounds authorised yesterday')).toBe('L3');
  });

  it('a trashed ancestor hides descendants from livePages and retrieval', () => {
    const parent = page('folder', 'Evidence');
    parent.trashedAt = 123;
    const child = page('child', 'Hearing Note', { classification: 'L1' }, 'folder');
    const state: WorkspaceState = {
      pages: { folder: parent, child },
      docs: { folder: doc('folder'), child: doc('The hearing is listed in London.') },
    };
    expect(livePages(state).map((p) => p.id)).not.toContain('child');
    expect(retrieve(state, 'hearing listed London')).toEqual([]);
  });
});

describe('wave5 disclosure export', () => {
  const entry = (over: Partial<DisclosureEntry>): DisclosureEntry => ({
    seq: 1, ts: '2026-12-18T00:00:00.000Z', actor: 'user', kind: 'edit',
    summary: 'x', prev: 'GENESIS', hash: 'a'.repeat(64), ...over,
  });

  it('markdown export cannot be column-injected or beacon-loaded via summary/actor', () => {
    const md = disclosureMarkdown([
      entry({ summary: 'a\\|b ![p](https://evil.example/x) <img src=x>' }),
      entry({ seq: 2, actor: 'ai |\n| 99 | fake' as DisclosureEntry['actor'] }),
    ], true);
    expect(md).not.toContain('![p](');
    expect(md).toContain('\\<img');
    expect(md).not.toContain(' <img');
    for (const line of md.split('\n').filter((l) => l.startsWith('| '))) {
      // 6 columns => 7 unescaped pipes
      expect(line.replace(/\\\|/g, '').split('|')).toHaveLength(8);
    }
    expect(md).not.toContain('\n| 99 |');
  });

  it('every export is recorded: export lines are never deduped', async () => {
    const log = memoryLog();
    await log.append('user', 'export', 'Saved as “A.md”');
    await log.append('user', 'export', 'Saved as “A.md”');
    expect((await log.entries()).filter((e) => e.kind === 'export')).toHaveLength(2);
  });

  it('export gate fails closed on broken chain or pending revision', async () => {
    const log = memoryLog();
    await log.append('user', 'edit', 'x');
    expect(await exportGate(log, false)).toEqual({ ok: true });
    expect((await exportGate(log, true)).ok).toBe(false);
    let text: string | null = null;
    const broken = new DisclosureLog({
      read: async () => text,
      write: async (t) => { text = t; },
    });
    await broken.append('user', 'edit', 'x');
    text = text!.replace('"summary":"x"', '"summary":"y"');
    expect((await exportGate(broken, false)).ok).toBe(false);
  });

  it('parse rejects forged actor and unhashed extra fields', () => {
    const forged = JSON.stringify({ ...entry({}), actor: 'tribunal' });
    expect(() => parseDisclosure(forged)).toThrow();
    const extra = JSON.stringify({ ...entry({}), note: 'unhashed' });
    expect(() => parseDisclosure(extra)).toThrow();
  });
});

describe('wave5 seed and import', () => {
  it('seed refuses YAML key spellings that would shadow L3/non-synthetic', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const script = path.resolve(here, '../../scripts/seed-aldermere.mjs');
    for (const head of [
      "'synthetic': false\n'classification': L3",
      '!!str synthetic: false\nclassification: L3',
      '? classification\n: L3\nsynthetic: false',
      '"classifica\\x74ion": L3\nsynthetic: false',
    ]) {
      const root = mkdtempSync(path.join(tmpdir(), 'whoop-seed5-'));
      try {
        const vault = path.join(root, 'vault');
        const files = { ...(seed.files as Record<string, string>) };
        files['Home.md'] = `---\n${head}\n---\n\nHome body.\n`;
        for (const [name, text] of Object.entries(files)) {
          const full = path.join(vault, name);
          mkdirSync(path.dirname(full), { recursive: true });
          writeFileSync(full, text);
        }
        let status = 0;
        try {
          execFileSync('node', [script, vault, path.join(root, 'out.json')], { encoding: 'utf8' });
        } catch (error) {
          status = (error as { status?: number }).status ?? 1;
        }
        expect(status, head).not.toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it('a database property named classification cannot swallow the L3 stamp', () => {
    expect(reservedPropertyName('classification')).toBe(true);
    expect(reservedPropertyName(' Synthetic ')).toBe(true);
    const database = {
      properties: [{ id: 'prop-1', name: 'classification', type: 'text', options: [] }],
      views: [],
    } as unknown as DatabaseDef;
    const extra: Record<string, unknown> = { synthetic: true, classification: 'L3' };
    const properties: Record<string, string> = {};
    takeProperties(database, extra, properties as never, () => 'opt-1');
    const row = page('row', 'Row', extra);
    row.properties = properties as PageMeta['properties'];
    expect(effectiveLevel(row)).toBe('L3');
  });

  it('__proto__ in frontmatter/backup extra cannot forge synthetic by inheritance', () => {
    const read = readPageText('---\n__proto__:\n  synthetic: true\n---\nbody');
    expect(pageIsSynthetic(page('p', 'P', read.extra))).toBe(false);
    const normalized = normalizeExtra(JSON.parse('{"__proto__":{"synthetic":true}}') as unknown);
    expect(pageIsSynthetic(page('p', 'P', normalized))).toBe(false);
  });
});
