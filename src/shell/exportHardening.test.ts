// Export/share/disclosure patrol 2026-12-21 10:12 (kimi26): B1–B6
// attack-first. Encrypted/unreadable/trashed titles and bytes must not
// ride any export; md export carries no active content; canvas PNG is
// disclosure-recorded on both paths; one disclosure log instance.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyDoc, newPageMeta } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { backupFileIds, pageMarkdown, workspaceMarkdownFiles } from '../core/portability';
import { buildSite } from '../core/site';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const para = (content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const text = (value: string): DocNode => ({ type: 'text', text: value });
const linkTo = (id: string, label: string): DocNode => ({
  type: 'pageLink',
  attrs: { id, label, target: label },
});
const stateOf = (pages: PageMeta[], docs: Record<string, DocNode>): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((page) => [page.id, page])),
  docs,
});

describe('B2: link titles of encrypted/unreadable/trashed pages never export', () => {
  const secret = newPageMeta({ id: 'secret', parentId: null, title: 'Client Acme v Beta', encrypted: true });
  const binned = newPageMeta({ id: 'binned', parentId: null, title: 'Binned Matter', trashedAt: 5 });
  const open = newPageMeta({ id: 'open', parentId: null, title: 'Open note' });
  const state = stateOf([secret, binned, open], {
    secret: emptyDoc(),
    binned: emptyDoc(),
    open: {
      type: 'doc',
      content: [para([text('see '), linkTo('secret', 'Client Acme v Beta'), text(' and '), linkTo('binned', 'Binned Matter')])],
    },
  });

  it('single-page md conceals concealed link targets, stored label included', () => {
    const md = pageMarkdown(state, 'open');
    expect(md).not.toContain('Client Acme');
    expect(md).not.toContain('Binned Matter');
  });

  it('whole-vault md conceals them too', () => {
    const { files } = workspaceMarkdownFiles(state);
    const all = files.map((file) => file.content).join('\n');
    expect(all).not.toContain('Client Acme');
    expect(all).not.toContain('Binned Matter');
    expect(all).toContain('Open note');
  });

  it('publish site conceals them', () => {
    const site = buildSite(state, { title: 'Site', font: 'serif', rootId: null });
    const all = site.files.map((file) => file.content).join('\n');
    expect(all).not.toContain('Client Acme');
    expect(all).not.toContain('Binned Matter');
  });

  it('wiring: html/docx titleOf go through the same visible-title rule', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).not.toMatch(/titleOf: \(other\) => \(state\.pages\[other\]/);
    expect(operations).toMatch(/visibleTitleOf/);
  });
});

describe('B3: whole-vault md zip carries no orphan attachments', () => {
  it('attachment of a child under an encrypted parent stays out', () => {
    const parent = newPageMeta({ id: 'parent', parentId: null, title: 'Vault', encrypted: true });
    const child = newPageMeta({ id: 'child', parentId: 'parent', title: 'Child' });
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const state = stateOf([parent, child, open], {
      parent: emptyDoc(),
      child: {
        type: 'doc',
        content: [{ type: 'fileAttachment', attrs: { fileId: 'attachments/secret.pdf', name: 'secret.pdf' } }],
      },
      open: {
        type: 'doc',
        content: [{ type: 'fileAttachment', attrs: { fileId: 'attachments/open.pdf', name: 'open.pdf' } }],
      },
    });
    const metas = {
      'attachments/secret.pdf': { id: 'attachments/secret.pdf', name: 'secret.pdf', type: 'application/pdf', size: 1, createdAt: 0 },
      'attachments/open.pdf': { id: 'attachments/open.pdf', name: 'open.pdf', type: 'application/pdf', size: 1, createdAt: 0 },
    };
    const { files, attachments } = workspaceMarkdownFiles(state, metas);
    expect([...attachments.keys()]).toEqual(['attachments/open.pdf']);
    expect(files.map((file) => file.path).join(' ')).not.toContain('Child');
  });
});

describe('B4: backup carries no version-only attachment bytes', () => {
  it('snapshot-only files stay out (backup holds no snapshots to restore)', () => {
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const state = stateOf([open], {
      open: {
        type: 'doc',
        content: [{ type: 'fileAttachment', attrs: { fileId: 'attachments/current.pdf', name: 'current.pdf' } }],
      },
    });
    const ids = backupFileIds(state, [
      {
        id: 'snap',
        pageId: 'open',
        title: 'Open',
        createdAt: 1,
        doc: {
          type: 'doc',
          content: [{ type: 'fileAttachment', attrs: { fileId: 'attachments/deleted.pdf', name: 'deleted.pdf' } }],
        },
      },
    ]);
    expect([...ids]).toEqual(['attachments/current.pdf']);
  });
});

describe('B5: md export carries no active content or dangerous schemes', () => {
  it('rawBlock, webEmbed, links and images are neutralised on export', () => {
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const state = stateOf([open], {
      open: {
        type: 'doc',
        content: [
          { type: 'rawBlock', attrs: { text: '<script>alert(1)</script>' } },
          { type: 'webEmbed', attrs: { src: 'data:text/html;base64,PHNjcmlwdD4=' } },
          para([
            { type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'JaVaScRiPt:alert(1)' } }] },
            text(' '),
            { type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
          ]),
          { type: 'image', attrs: { src: 'file:///Users/raymond/secret.png', alt: 'pic' } },
        ],
      },
    });
    const md = pageMarkdown(state, 'open');
    expect(md).not.toContain('<script>');
    expect(md.toLowerCase()).not.toContain('javascript:');
    expect(md).not.toContain('data:text/html');
    expect(md).not.toContain('file:///');
    expect(md).toContain('https://example.com');
  });
});

describe('B1+B6 wiring: canvas PNG recorded + gated, one log instance', () => {
  it('desktop canvas PNG goes through recordedEgress with encrypted/trashed gate', () => {
    const canvas = read('src/app/components/CanvasView.tsx');
    expect(canvas).toMatch(/recordedEgress/);
    expect(canvas).toMatch(/canvas image \(\.png\)/);
    // drawn cards filter concealed pages
    expect(canvas).toMatch(/visibleTitleOf|concealed/);
  });
  it('Morrow recorded saves share the per-session disclosure log', () => {
    const recorded = read('src/app/platform/recordedSave.ts');
    expect(recorded).toMatch(/disclosureLogForSession\(getSession\(\)\)/);
    expect(recorded).not.toMatch(/new DisclosureLog/);
  });
});

describe('re-review 1032 R1-R3', () => {
  it('R2: docx pageLink does not fall back to stored label', async () => {
    const { docToDocx } = await import('../core/docx');
    const files = docToDocx(
      { type: 'doc', content: [para([linkTo('secret', 'Client Acme v Beta')])] },
      { title: 'Open', titleOf: () => null, picture: () => null },
    );
    const xml = Object.values(files)
      .map((entry) => (typeof entry === 'string' ? entry : new TextDecoder().decode(entry)))
      .join('\n');
    expect(xml).not.toContain('Client Acme');
  });
  it('R2 wiring: single-page md passes unreadable', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/pageMarkdown\(finalState\(state\), id, undefined, getSession\(\)\.unreadable\)/);
    expect(operations).toMatch(/paths\.get\(fileId\) \?\? null, getSession\(\)\.unreadable\)/);
  });
  it('R3: attribute interpolation cannot break fences/callouts into live markup', () => {
    const open = newPageMeta({ id: 'open', parentId: null, title: 'Open' });
    const state = stateOf([open], {
      open: {
        type: 'doc',
        content: [
          { type: 'codeBlock', attrs: { language: '\n```\n<script>alert(1)</script>\n```' }, content: [text('x')] },
          { type: 'callout', attrs: { kind: 'note] <script>alert(2)</script>', title: '<script>alert(3)</script>' }, content: [para([text('hi')])] },
          para([{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'java\tscript:alert(4)' } }] }]),
          { type: 'image', attrs: { src: '/Users/raymond/secret.png', alt: 'p' } },
        ],
      },
    });
    const md = pageMarkdown(state, 'open');
    expect(md).not.toContain('<script>');
    expect(md.toLowerCase().replace(/[\t\n]/g, '')).not.toContain('javascript:');
    expect(md).not.toContain('/Users/raymond');
  });
  it('R1 wiring: PageCard conceals concealed pages while capturing', () => {
    const canvas = read('src/app/components/CanvasView.tsx');
    const card = canvas.slice(canvas.indexOf('function PageCard'));
    // S9: locked/trashed mask in-app too; capturing also masks
    // unlocked encrypted via visibleTitleOf
    expect(card).toMatch(/unreadable\.has\(pageId\)/);
    expect(card).toMatch(/isEffectivelyTrashed\(state\.pages, pageId\)/);
    expect(card).toMatch(/capturing && visibleTitleOf/);
  });
});
