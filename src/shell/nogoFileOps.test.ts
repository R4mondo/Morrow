// S11 file operations / clipboard / external links (patrol
// 0832+0812+0932, kimi26): a locked (unreadable) page could be
// renamed and moved (session guard never covered page.rename/move);
// pasted/dropped attachments stored under no owner in the Whoop
// shell (storeFiles guessed the owner from the app route, which the
// shell never sets) so an encrypted page's pasted file landed in
// plaintext, and a data: image decoded with no size cap before the
// store cap ran; external links opened with no confirmation and no
// disclosure record; the shell could trash a file but never restore
// it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { newPageMeta } from '../core/model';
import type { DocNode, PageId, PageMeta } from '../core/model';
import { ok } from '../core/result';
import { externalLinkLabel } from '../app/platform/desktop';
import type { WorkspaceRepository, WriteBatch } from '../storage/repository';
import { WorkspaceSession } from '../storage/session';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');

const doc = (text: string): DocNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function sessionWith(pages: PageMeta[], unreadable: PageId[]) {
  const repository: WorkspaceRepository = {
    load: () =>
      Promise.resolve(
        ok({
          pages,
          docs: Object.fromEntries(pages.map((p) => [p.id, doc(p.title)])),
          problems: [],
          unreadable,
          firstRun: false,
        }),
      ),
    write: (_batch: WriteBatch) => Promise.resolve(),
    markInitialized: () => Promise.resolve(),
    putFiles: () => Promise.resolve([]),
    getFile: () => Promise.resolve(null),
    listFiles: () => Promise.resolve([]),
    deleteFiles: () => Promise.resolve(),
    listSnapshots: () => Promise.resolve([]),
    allSnapshots: () => Promise.resolve([]),
    changeSnapshot: () => Promise.resolve(),
    readMeta: () => Promise.resolve(null),
    writeMeta: () => Promise.resolve(),
  } as unknown as WorkspaceRepository;
  const opened = await WorkspaceSession.open(repository, { delayMs: 0 });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

describe('S11 locked page rename/move refused', () => {
  it('rename and move of an unreadable page, and move under one, fail closed', async () => {
    const locked = newPageMeta({ id: 'locked', parentId: null, title: 'Locked', encrypted: true });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const session = await sessionWith([locked, open], ['locked']);
    expect(session.execute({ type: 'page.rename', id: 'locked', title: 'Renamed', now: 1 }).ok).toBe(false);
    expect(session.execute({ type: 'page.move', id: 'locked', parentId: null }).ok).toBe(false);
    expect(session.execute({ type: 'page.move', id: 'open', parentId: 'locked' }).ok).toBe(false);
    // controls: the open page still renames and moves to root
    expect(session.execute({ type: 'page.rename', id: 'open', title: 'Open 2', now: 2 }).ok).toBe(true);
    expect(session.execute({ type: 'page.move', id: 'open', parentId: null }).ok).toBe(true);
    // restoring a trashed locked page stays possible (no content change)
    const trashed = { ...locked, trashedAt: 5 };
    const session2 = await sessionWith([trashed], ['locked']);
    expect(session2.execute({ type: 'page.restore', id: 'locked' }).ok).toBe(true);
  });
});

describe('S11 pasted attachments keep their owner page', () => {
  it('editor extensions carry pageId into file drop and slash insert', () => {
    const extensions = read('../app/editor/extensions.ts');
    expect(extensions).toMatch(/FileDrop\.configure\(\{ pageId: options\.pageId \}\)/);
    expect(extensions).toMatch(/SlashCommand\.configure\(\{[^}]*pageId: options\.pageId/);
    expect(read('../app/editor/PageEditor.tsx')).toMatch(/pageId,/);
    const media = read('../app/editor/Media.ts');
    expect(media).toMatch(/storeFiles\(files, pageId\)/);
    expect(media).toMatch(/storeFiles\(\[file\], pageId\)/);
    // data: images are size-capped before base64 decode
    expect(media).toMatch(/MAX_FILE_BYTES/);
  });
});

describe('S11 external links confirm and record', () => {
  it('the log label names scheme and host only, never path or query', () => {
    expect(externalLinkLabel('https://example.com/secret/path?q=settlement')).toBe(
      'external link (https://example.com)',
    );
    expect(externalLinkLabel('mailto:someone@example.com?subject=Secret')).toBe(
      'external link (mailto)',
    );
    expect(externalLinkLabel('not a url')).toBe('external link');
  });

  it('openExternal confirms first, records intent, and only then opens', () => {
    const desktop = read('../app/platform/desktop.ts');
    const body = desktop.slice(desktop.indexOf('export function openExternal'));
    expect(body).toMatch(/window\.confirm/);
    expect(body).toMatch(/recordedEgress/);
    expect(body.indexOf('window.confirm')).toBeLessThan(body.indexOf('recordedEgress'));
  });
});

describe('S11 shell trash can restore', () => {
  it('the shell lists trashed pages with a restore action', () => {
    // 1352: the old shape pin (trashedAt !== null in Shell) was
    // false-green — the filter ran over livePages, which already
    // removed trashed pages. Behavior is pinned in patrol1352
    // against the trashedRoots helper the shell now renders from.
    const shell = read('./Shell.tsx');
    expect(shell).toMatch(/trashedRoots\(state\)/);
    expect(shell).toMatch(/type: 'page\.restore'/);
  });
});
