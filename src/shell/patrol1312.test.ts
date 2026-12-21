// Patrol 1312 (kimi26): fourth round on the same two lesions —
// scrub judged link semantics with regexes (nested labels, named
// entities, autolink entity dots, unindented reference dests,
// backslash dests, HTML-split labels, srcset/poster/action, tab/newline
// entities in hrefs all leaked), and the S6 locked-row concealment
// stopped at DatabaseView while the relation picker, formula sample
// and formula alerts read rowsOf raw. F2 (Rust outbound YAML scanner)
// cases live in vault.rs tests; no cargo on this machine.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync as readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dueAlerts } from '../app/formulaAlerts';
import { newPageMeta } from '../core/model';
import type { DatabaseDef, WorkspaceState } from '../core/model';
import { McpVaultManager } from '../mcp/vault';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readSync(path.join(here, rel), 'utf8');

describe('F1 (1312): scrub judges decoded targets and label text, any nesting', () => {
  let dir: string;
  const savedEnv = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'morrow-1312-'));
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

  it('nested labels, named entities, autolinks, split dests, HTML labels, URL attrs', async () => {
    await put('Secret.md', '---\nclassification: L3\n---\nsecret body\n');
    const variants = [
      '[a [b [Secret] c] d](Secret.md)',
      '[a [b [c [Secret] d] e] f](Secret.md)',
      '[x](Secret&period;md)',
      '[x](<Secret&period;md>)',
      '<a href="Secret&period;md">go</a>',
      '<img src=Secret&period;md>',
      '<Secret&#46;md>',
      '<Secret&period;md>',
      '[x][r1]\n\n[r1]:\nSecret.md',
      '[x](Secret\\.md)',
      '[<b>Sec</b>ret](Secret.md)',
      '[<b>Sec</b>ret][r2]\n\n[r2]: Open.md',
      '[<b>Sec</b>ret]',
      '<img srcset="Secret.md 1x">',
      '<img SRCSET="Open.md 1x, Secret.md 2x">',
      '<video poster="Secret.md"></video>',
      '<form action="Secret.md"></form>',
      '<a href="Sec&#x09;ret.md">go</a>',
      '<a href="Sec&#x0A;ret.md">go</a>',
      '[Sec\u200bret](Secret.md)',
      '[visible](Open.md)',
      '<a href="Open.md">open</a>',
      '<img srcset="Open.md 1x">',
    ].join('\n');
    await put('Open.md', `---\nclassification: L1\n---\n${variants}\n`);
    const vault = await McpVaultManager.open(dir);
    const open = vault.readPage('Open');
    expect(open.markdown).not.toContain('Secret');
    expect(open.markdown).not.toContain('Sec</b>ret');
    expect(open.markdown).not.toContain('&period;');
    expect(open.markdown).not.toContain('&#46;');
    expect(open.markdown).not.toContain('Sec\u200bret');
    // visible targets survive untouched (controls)
    expect(open.markdown).toContain('[visible](Open.md)');
    expect(open.markdown).toContain('<a href="Open.md">open</a>');
    expect(open.markdown).toContain('<img srcset="Open.md 1x">');
  });
});

describe('P1 (1312): locked rows concealed at every rowsOf出口', () => {
  const alertDb: DatabaseDef = {
    properties: [
      {
        id: 'f',
        name: 'Due',
        type: 'formula',
        options: [],
        notify: true,
        notifyWhen: 'Overdue',
        formula: 'prop("Late")',
      },
      { id: 'late', name: 'Late', type: 'text', options: [] },
    ],
    views: [],
  };
  const state: WorkspaceState = {
    pages: Object.fromEntries(
      [
        newPageMeta({ id: 'db', parentId: null, title: 'db', kind: 'database', database: alertDb }),
        newPageMeta({
          id: 'locked',
          parentId: 'db',
          title: 'Locked Row',
          encrypted: true,
          properties: { late: 'Overdue' },
        }),
        newPageMeta({ id: 'open', parentId: 'db', title: 'Open Row', properties: { late: 'Overdue' } }),
      ].map((p) => [p.id, p]),
    ),
    docs: {},
  };

  it('formulaAlerts never notifies a locked (unreadable) row title/value', () => {
    const alerts = dueAlerts(state, new Date(2026, 11, 19), new Set(['locked']));
    expect(alerts.map((a) => a.pageId)).toEqual(['open']);
    expect(JSON.stringify(alerts)).not.toContain('Locked Row');
  });

  it('relation picker and formula sample skip locked rows', () => {
    // 1332 P2: skip, not conceal-mask (masked rows listed as
    // selectable Untitled; masked sample previewed empty values)
    expect(read('../app/components/database/PropertyValue.tsx')).toMatch(
      /rowsOf\(state, prop\.relation\)\.filter\(\(page\) => !getSession\(\)\.unreadable\.has\(page\.id\)\)/,
    );
    expect(read('../app/components/database/PropertySettings.tsx')).toMatch(
      /rowsOf\(state, dbId\)\.find\(\(row\) => !getSession\(\)\.unreadable\.has\(row\.id\)\)/,
    );
    // the alert check wires the session unreadable set through
    expect(read('../app/formulaAlerts.ts')).toMatch(/dueAlerts\(state, new Date\(\), getSession\(\)\.unreadable\)/);
  });
});
