// wave47 (kimi26): wave45② left the .ics/Tasks surface open.
// collectTasks read every retained doc, so a page corrupted
// in-session leaked its stale task text (and page title, as the
// .ics description) into Tasks/Home/Sidebar and the plaintext
// tasks .ics, while the same page unreadable at load contributed
// nothing — the wave45/46 path fork. An unlocked encrypted page's
// tasks likewise rode into the .ics although encrypted pages are
// "not exported as plain text" (flashcards/bases skip them in
// their collectors). The database .ics exported an unreadable
// row's retained title+date, and its button stays reachable on an
// unreadable database.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { collectTasks } from '../core/tasks';

const read = (path: string) => readFileSync(path, 'utf8');
const taskDoc = (text: string): DocNode => ({
  type: 'doc',
  content: [
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: false },
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text },
                { type: 'dateMention', attrs: { date: '2026-12-25' } },
              ],
            },
          ],
        },
      ],
    },
  ],
});
const page = (id: string, fields: Partial<PageMeta> = {}): PageMeta =>
  newPageMeta({ id, parentId: null, title: id, ...fields });

describe('wave47 Tasks/.ics exclude unreadable and encrypted pages', () => {
  const acme = page('acme', { title: 'SecretAcme' });
  const vault = page('vault', { title: 'SecretVault', encrypted: true });
  const open = page('open');
  const state: WorkspaceState = {
    pages: Object.fromEntries([acme, vault, open].map((p) => [p.id, p])),
    docs: {
      acme: taskDoc('secret-acme-task'),
      vault: taskDoc('secret-vault-task'),
      open: taskDoc('open-task'),
    },
  };

  it('collectTasks skips the unreadable retained doc and the encrypted page', () => {
    const tasks = collectTasks(state, new Set(['acme']));
    expect(tasks.map((task) => task.text)).toEqual(['open-task']);
  });

  it('every collectTasks caller passes the session unreadable set', () => {
    for (const file of [
      'src/app/components/Home.tsx',
      'src/app/components/Sidebar.tsx',
      'src/app/components/Views.tsx',
    ])
      expect(read(file)).toMatch(/collectTasks\(state, getSession\(\)\.unreadable\)/);
  });

  it('database .ics drops unreadable rows and refuses an unreadable database', () => {
    const source = read('src/app/components/database/DatabaseView.tsx');
    expect(source).toMatch(/getSession\(\)\.unreadable\.has\(dbId\)/);
    expect(source).toMatch(/!getSession\(\)\.unreadable\.has\(row\.id\)/);
  });
});
