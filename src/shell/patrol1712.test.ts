// Patrol 1712 (kimi26), L2 queue 11-12 + small items:
// 11 hiddenLabel substring: word-boundary relaxation was attacked
//    both ways and ABANDONED — camelCase (SecretPlan), plural
//    (Secrets), digit-suffixed (Secret2), lowercase concatenation
//    (secretplan) and CJK phrase embedding (秘密计划 for 秘密) all
//    read as the hidden title yet have no word boundary, and no
//    orthographic rule passes the benign dictionary word
//    (Secretary) without also passing the concatenation. The label
//    is only judged when its dest was already withheld, so the
//    substring rule stays fail-closed; the benign over-withhold is
//    pinned here as the accepted cost, for Raymond to relax only
//    by accepting the slug/plural leak.
// 12 vault scope was 32-bit FNV: two real-shaped paths collide
//    below, so one vault's Demo (cloud) choice / CSS trust / chat
//    could be read as another's. Scope widens to 64-bit with a
//    dual-recognize migration window for stored legacy scopes.
// Plus: restore brings back tags (classification stamps never
// travel with a restore), selection count clips to the editor,
// wordCount splits on CJK punctuation.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customCssTrusted, trustCustomCss, untrustCustomCss } from '../app/customCss';
import { McpVaultManager } from '../mcp/vault';
import { openRepository } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';
import { wordCount } from './inlineRevision';
import {
  aiModeKey,
  demoClockKey,
  legacyVaultScope,
  readAiModeFor,
  readDemoClockFor,
  vaultScope,
} from './vaultSettings';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) => readFile(path.join(here, rel), 'utf8');

function storageOf(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('1712-11 hiddenLabel substring retained (word-boundary relaxation leaks)', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1712-'));
    process.env.MORROW_MCP_ENABLED = 'true';
  });
  afterEach(async () => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text, 'utf8');
  };

  it('title-derived label forms with no word boundary stay withheld', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    await put('秘密.md', '---\nclassification: L3\n---\n秘密正文\n');
    const forms: Record<string, string> = {
      Exact: '[Secret](Secret.md)',
      Punctuated: '[see Secret!](Secret.md)',
      Possessive: "[Secret's plan](Secret.md)",
      Hyphenated: '[Secret-Plan](Secret.md)',
      // the forms a word-boundary rule would leak:
      CamelCase: '[SecretPlan](Secret.md)',
      Plural: '[Secrets](Secret.md)',
      DigitSuffix: '[Secret2](Secret.md)',
      LowerConcat: '[secretplan](Secret.md)',
      CjkPhrase: '[秘密计划](秘密.md)',
      HtmlCamel: '<a href="Secret.md">SecretPlan</a>',
      // benign dictionary word sharing the stem: over-withheld,
      // pinned as the accepted fail-closed cost (see header)
      BenignSecretary: '[Secretary notes](Secret.md)',
    };
    for (const [name, body] of Object.entries(forms))
      await put(`${name}.md`, `---\nclassification: L1\n---\n${body}\n`);
    // own wording pointing at an open page stays, stem included
    await put('Open.md', '---\nclassification: L1\n---\nopen body\n');
    await put('OwnWording.md', '---\nclassification: L1\n---\n[Secretary notes](Open.md)\n');
    const vault = await McpVaultManager.open(dir);
    for (const name of Object.keys(forms)) {
      let markdown: string;
      try {
        markdown = vault.readPage(name).markdown;
      } catch (error) {
        expect(String(error), name).toContain(`Page "${name}" not found in vault.`);
        continue;
      }
      expect(markdown, name).toContain('withheld');
      expect(markdown.toLowerCase(), name).not.toContain('secretplan');
      expect(markdown, name).not.toContain('秘密计划');
    }
    expect(vault.readPage('OwnWording').markdown).toContain('Secretary notes');
  });
});

describe('1712-12 vault scope widened past 32-bit collisions, legacy dual-recognized', () => {
  // precomputed FNV-32 collision pair (birthday search, ~488k paths)
  const a = '/Users/x/Cases/Matter-94308';
  const b = '/Users/x/Cases/Matter-487656';

  it('the colliding pair shared a legacy scope and no longer does', () => {
    expect(legacyVaultScope(a)).toBe(legacyVaultScope(b));
    expect(vaultScope(a)).not.toBe(vaultScope(b));
    expect(vaultScope(a)).toBe(vaultScope(a));
    expect(vaultScope(a)).not.toContain('Matter');
    expect(vaultScope(null)).not.toBe(vaultScope(a));
    expect(legacyVaultScope(null)).not.toBe(vaultScope(null));
  });

  it('stored legacy ai-mode/clock migrate, new scope wins over legacy', () => {
    const legacyOnly = storageOf({
      [aiModeKey(legacyVaultScope('/real'))]: 'demo',
      [demoClockKey(legacyVaultScope('/real'))]: '2026-01-09',
    });
    expect(readAiModeFor(legacyOnly, vaultScope('/real'), false, legacyVaultScope('/real'))).toBe('demo');
    expect(readDemoClockFor(legacyOnly, vaultScope('/real'), false, legacyVaultScope('/real'))).toBe('2026-01-09');
    const both = storageOf({
      [aiModeKey(legacyVaultScope('/real'))]: 'demo',
      [aiModeKey(vaultScope('/real'))]: 'local',
      [demoClockKey(legacyVaultScope('/real'))]: '2026-01-09',
      [demoClockKey(vaultScope('/real'))]: '2026-02-02',
    });
    expect(readAiModeFor(both, vaultScope('/real'), false, legacyVaultScope('/real'))).toBe('local');
    expect(readDemoClockFor(both, vaultScope('/real'), false, legacyVaultScope('/real'))).toBe('2026-02-02');
  });

  it('legacy unlocated Demo/clock still never carry into a real vault', () => {
    const store = storageOf({
      [aiModeKey(legacyVaultScope(null))]: 'demo',
      [demoClockKey(legacyVaultScope(null))]: '2026-01-09',
    });
    expect(readAiModeFor(store, vaultScope(null), false, legacyVaultScope(null))).toBe('local');
    expect(readDemoClockFor(store, vaultScope(null), false, legacyVaultScope(null))).toBe('');
    expect(readAiModeFor(store, vaultScope(null), true, legacyVaultScope(null))).toBe('demo');
  });

  it('CSS trust recognizes legacy scope; untrust revokes both scopes', () => {
    const store = storageOf({
      'morrow.customCssTrusted': JSON.stringify([legacyVaultScope('/real')]),
    });
    expect(customCssTrusted(store, '/real')).toBe(true);
    untrustCustomCss(store, '/real');
    expect(customCssTrusted(store, '/real')).toBe(false);
    trustCustomCss(store, '/real');
    expect(customCssTrusted(store, '/real')).toBe(true);
    expect(store.map.get('morrow.customCssTrusted')).toContain(vaultScope('/real'));
    untrustCustomCss(store, '/real');
    expect(customCssTrusted(store, '/real')).toBe(false);
  });

  it('chat and work-time keys read legacy, write new, clear both', async () => {
    const chat = await readSrc('../app/assistant/chat.ts');
    expect(chat).toContain('legacyVaultScope(location)');
    // clearing the conversation must not resurrect the legacy copy
    expect(chat).toMatch(/removeItem\(key\)[\s\S]{0,200}removeItem\(legacyKey\)/);
    const chrono = await readSrc('./ChronoTimetable.tsx');
    expect(chrono).toContain('legacyVaultScope');
    const shell = await readSrc('./Shell.tsx');
    expect(shell).toContain('legacyVaultScope(getSession().location)');
  });
});

describe('1712 small items: restore tags, selection clip, wordCount', () => {
  const names: string[] = [];
  let count = 0;
  afterEach(async () => {
    while (names.length) {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(names.pop()!);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      });
    }
  });

  it('restore brings back tags but never moves the classification stamp', async () => {
    const name = `morrow-1712-${count++}`;
    names.push(name);
    const opened = await WorkspaceSession.open(await openRepository(name));
    if (!opened.ok) throw new Error(opened.error);
    const session = opened.value;
    const doc = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    session.execute({ type: 'page.create', id: 'p', parentId: null, now: 1, title: 'Notes' });
    session.execute({ type: 'page.setTags', id: 'p', tags: ['alpha', 'l1'], now: 2 });
    session.execute({ type: 'page.setDoc', id: 'p', doc: doc('first'), now: 3 });
    await session.flush();
    const versions = await session.listSnapshots('p');
    expect(versions).toHaveLength(1);
    // tags move on and the stamp is raised after the version was kept
    session.execute({ type: 'page.setTags', id: 'p', tags: ['beta', 'l3'], now: 4 });
    session.execute({ type: 'page.setDoc', id: 'p', doc: doc('second'), now: 5 });
    await session.flush();
    const restored = await session.restoreSnapshot(versions[0]!);
    expect(restored.ok).toBe(true);
    const tags = session.getState().pages.p!.tags;
    expect(tags).toContain('alpha');
    expect(tags).not.toContain('beta');
    // the snapshot's l1 must not downgrade the current l3 stamp
    expect(tags).toContain('l3');
    expect(tags).not.toContain('l1');
    await session.close();
  });

  it('wordCount splits latin words on CJK punctuation', () => {
    expect(wordCount('Aldermere，Vostrel')).toBe(2);
    expect(wordCount('hello。world')).toBe(2);
    expect(wordCount("don't split 3.14 or hello-world")).toBe(5);
    expect(wordCount('👍👍')).toBe(0);
  });

  it('selection count clips the range to the editor', async () => {
    const shell = await readSrc('./Shell.tsx');
    expect(shell).toContain('compareBoundaryPoints');
    expect(shell).toContain('selectNodeContents');
  });
});
