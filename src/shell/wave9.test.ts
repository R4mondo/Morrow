// Wave 9 fresh angles (kimi26): Morrow assistant feeding revision
// deletions to the model, Morrow-side egress with no disclosure
// record (.ics / canvas PNG / attachment / backup / page exports),
// Accept eating uncommitted editor keystrokes (250ms commit delay).
// Each test was red before its fix.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { getState, setSession } from '../app/workspace';
import { runTool } from '../app/assistant/tools';
import { DisclosureLog } from './disclosure';
import { recordedSaveFile } from '../app/platform/recordedSave';

vi.mock('../app/router', () => ({ openPage: vi.fn(), activeRoute: () => ({ name: 'home' }) }));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const SECRET = 'SECRET-DELETED-WORDING';
let counter = 0;

beforeEach(async () => {
  const vault = new MemoryVault({
    'Award.md': `# Award\n\nVostrel {--${SECRET}--}{++allegedly++} paid late.\n`,
    'Clean.md': '# Clean\n\nNothing pending here.\n',
  });
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `id${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);
});

const call = (name: string, input: Record<string, unknown>) =>
  runTool({ id: 't', name, input }, { remote: false, history: [] });
const contentOf = (outcome: ReturnType<typeof runTool>) =>
  outcome.kind === 'result' ? outcome.content : JSON.stringify(outcome.proposal);

describe('wave9 assistant never feeds revision deletions to the model', () => {
  it('read_page returns the No-Markup final view', () => {
    const read = call('read_page', { page: 'Award' });
    expect(contentOf(read)).not.toContain(SECRET);
    expect(contentOf(read)).not.toContain('{--');
    expect(contentOf(read)).toContain('allegedly');
  });

  it('search_pages neither matches nor snippets deleted wording', () => {
    expect(contentOf(call('search_pages', { query: SECRET }))).not.toContain('Award');
    const hit = call('search_pages', { query: 'Vostrel paid' });
    expect(contentOf(hit)).toContain('Award');
    expect(contentOf(hit)).not.toContain(SECRET);
  });

  it('assistant edits refuse a page with pending revisions instead of silently resolving them', () => {
    for (const [tool, input] of [
      ['edit_page', { page: 'Award', find: 'paid late', replace: 'paid on time' }],
      ['append_to_page', { page: 'Award', markdown: 'More.' }],
      ['replace_page', { page: 'Award', markdown: 'Rewritten.' }],
      ['continue_text', { page: 'Award', after: 'paid late', markdown: ' indeed' }],
    ] as const) {
      const outcome = call(tool, { ...input });
      expect(outcome.kind, tool).toBe('result');
      expect(contentOf(outcome), tool).toMatch(/pending|revision/i);
    }
    // the vault doc still carries the undecided revision untouched
    const doc = JSON.stringify(Object.values(getState().docs));
    expect(doc).toContain(SECRET);
  });

  it('model-authored revision markup cannot be planted via create/edit', () => {
    const created = call('create_page', { title: 'Planted', markdown: `Keep {--${SECRET}--} this.` });
    expect(created.kind).toBe('result');
    expect(contentOf(created)).toMatch(/revision/i);
    const edited = call('edit_page', {
      page: 'Clean',
      find: 'Nothing pending',
      replace: `Nothing {--${SECRET}--} pending`,
    });
    expect(edited.kind).toBe('result');
    expect(contentOf(edited)).toMatch(/revision/i);
  });

  it('clean pages still edit normally (no false refusal)', () => {
    const outcome = call('edit_page', { page: 'Clean', find: 'Nothing pending', replace: 'All settled' });
    expect(outcome.kind).toBe('proposal');
  });
});

describe('wave9 Morrow-side egress is disclosure-recorded two-phase', () => {
  function flakyLog(failOnWrite: number) {
    let text: string | null = null;
    let writes = 0;
    const log = new DisclosureLog({
      read: async () => text,
      write: async (t) => {
        writes += 1;
        if (writes === failOnWrite) throw new Error('disk full');
        text = t;
      },
    });
    return log;
  }

  it('intent failure means nothing is saved; summary withholds the filename', async () => {
    const log = flakyLog(1);
    let saved = false;
    const ok = await recordedSaveFile('Chronology SECRET title.ics', 'x', 'text/calendar', {
      label: 'calendar (.ics)',
      log,
      save: async () => {
        saved = true;
        return true;
      },
      notify: () => {},
    });
    expect(ok).toBe(false);
    expect(saved).toBe(false);
  });

  it('intent precedes save, outcome follows, filename never in the log', async () => {
    const log = flakyLog(0);
    const order: string[] = [];
    const ok = await recordedSaveFile('Chronology SECRET title.ics', 'x', 'text/calendar', {
      label: 'calendar (.ics)',
      log,
      save: async () => {
        order.push(`save after ${(await log.entries()).length} entries`);
        return true;
      },
      notify: () => {},
    });
    expect(ok).toBe(true);
    expect(order).toEqual(['save after 1 entries']);
    const entries = await log.entries();
    expect(entries).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toContain('SECRET title');
    expect(entries[0]!.summary).toContain('calendar (.ics)');
    expect(entries[1]!.summary).toMatch(/saved/i);
  });

  it('cancel is recorded as cancel, outcome-write failure still leaves the intent', async () => {
    const log = flakyLog(0);
    const ok = await recordedSaveFile('a.png', 'x', 'image/png', {
      label: 'canvas image (.png)',
      log,
      save: async () => false,
      notify: () => {},
    });
    expect(ok).toBe(false);
    expect((await log.entries())[1]!.summary).toMatch(/cancel/i);

    const log2 = flakyLog(2);
    const notices: string[] = [];
    const ok2 = await recordedSaveFile('a.png', 'x', 'image/png', {
      label: 'canvas image (.png)',
      log: log2,
      save: async () => true,
      notify: (m) => notices.push(m),
    });
    expect(ok2).toBe(true);
    expect(await log2.entries()).toHaveLength(1); // intent only
    expect(notices.join(' ')).toMatch(/intent/i);
  });

  it('every Morrow saveFile egress routes through recordedSaveFile (Shell keeps its own gate)', () => {
    for (const rel of [
      'src/app/operations.ts',
      'src/app/components/Views.tsx',
      'src/app/components/database/DatabaseView.tsx',
      'src/app/components/CanvasView.tsx',
      'src/app/platform/attachments.ts',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('recordedSaveFile(');
      // no bare saveFile( call left (import lines and recordedSaveFile( excluded)
      const bare = src.match(/(?<![A-Za-z])saveFile\(/g) ?? [];
      expect(bare, rel).toHaveLength(0);
    }
    // backup stays a faithful vault copy: recorded, never stripped
    const ops = read('src/app/operations.ts');
    const backup = ops.slice(ops.indexOf('export async function exportBackup'));
    expect(backup.slice(0, 600)).toContain('recordedSaveFile(');
    expect(backup.slice(0, 600)).not.toContain('finalDoc');
    // canvas PNG page cards draw the final view, not deleted wording
    expect(read('src/app/components/CanvasView.tsx')).toContain('finalDoc(');
  });
});

describe('wave9 Accept flushes uncommitted keystrokes first', () => {
  it('onResolveText commits editors before reading the latest doc (demo-closure rename, same invariant)', () => {
    const shell = read('src/shell/Shell.tsx');
    const onApply = shell.slice(shell.indexOf('onResolveText={async (targetPlain'));
    const commitAt = onApply.indexOf('commitEditors()');
    const applyAt = onApply.indexOf('applyPlainTextChangeToDoc(');
    expect(commitAt).toBeGreaterThanOrEqual(0);
    expect(commitAt).toBeLessThan(applyAt);
    // latest is re-read after the flush, not the pre-flush render snapshot
    expect(onApply.slice(commitAt, applyAt)).toContain('getState()');
  });
});

describe('wave9 re-attack: selection, PDF, clipboard, accept window', () => {
  it('highlighted selection fed to the model is the final view; pending revisions refuse replace', () => {
    const sel = read('src/app/assistant/selection.ts');
    expect(sel).toContain('finalDoc(');
    expect(sel).toContain('hasRevisions(');
  });

  it('PDF export and clipboard copy are recorded egress too', () => {
    expect(read('src/app/operations.ts')).toContain('recordedEgress(');
    expect(read('src/app/platform/attachments.ts')).toContain('recordedEgress(');
    expect(read('src/app/platform/recordedSave.ts')).toContain('export async function recordedEgress');
  });

  it('Accept flushes again after the async log gate, with no await before the write', () => {
    const shell = read('src/shell/Shell.tsx');
    const onApply = shell.slice(shell.indexOf('onResolveText={async (targetPlain'));
    const gateAt = onApply.indexOf('logWritable()');
    const secondFlush = onApply.indexOf('commitEditors()', gateAt);
    const applyAt = onApply.indexOf('applyPlainTextChangeToDoc(');
    expect(secondFlush).toBeGreaterThan(gateAt);
    expect(secondFlush).toBeLessThan(applyAt);
    expect(onApply.slice(secondFlush, applyAt)).not.toContain('await');
  });
});
