// @vitest-environment happy-dom
// Patrol 1712 (kimi26): print export leaked id-only pageLink labels.
// A trashed target makes PageLink.refresh render the stored label
// (title + anchor) with dataset.pageId='' and href='#' — the exact
// DOM shape below — and printScrub skipped it for lack of an id.
// Plus the two definite P2s from the same report: wikiLink anchor
// surviving a masked target in markdown export, and emptyBase
// block-splice deleting non-text blocks.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { docToMarkdown } from '../core/markdown/serialize';
import type { DocNode } from '../core/model';
import { scrubPrintPageLinks } from '../app/platform/printScrub';
import { applyPlainTextChangeToDoc } from './trackchanges';

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8');

describe('1712 P1 print scrub: id-only trashed pageLink', () => {
  it('masks the real refresh DOM shape (no page id, is-missing, label+anchor)', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p><a class="page-link is-missing" data-page-id="" href="#" ' +
      'title="This page is in the trash">Client Acme v Beta › Settlement Terms</a> ' +
      '<a class="page-link is-missing" data-page-id="" href="#" data-alias="1">the client</a> ' +
      '<a class="page-link is-unresolved" data-page-id="" href="#">Future Matter</a> ' +
      '<a class="page-link" data-page-id="open" href="#/page/open">Open Matter</a></p>';
    const restore = scrubPrintPageLinks(root, (id) => (id === 'open' ? 'Open Matter' : null));
    expect(root.textContent).not.toContain('Acme');
    expect(root.textContent).not.toContain('Settlement Terms');
    expect(root.textContent).toContain('Missing page');
    expect(root.textContent).toContain('the client');
    expect(root.textContent).toContain('Future Matter');
    expect(root.textContent).toContain('Open Matter');
    restore();
    expect(root.textContent).toContain('Client Acme v Beta');
  });

  it('masks by stored link id and strips href/title for the print', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<a class="page-link" data-page-id="secret" data-link-id="secret" ' +
      'href="#/page/secret" title="Open Client Acme v Beta">Client Acme v Beta</a>';
    const restore = scrubPrintPageLinks(root, () => null);
    const el = root.querySelector('a')!;
    expect(el.textContent).toBe('Missing page');
    expect(el.getAttribute('href')).toBe('#');
    expect(el.getAttribute('title') ?? '').not.toContain('Acme');
    restore();
    expect(el.textContent).toBe('Client Acme v Beta');
    expect(el.getAttribute('href')).toBe('#/page/secret');
    expect(el.getAttribute('title')).toBe('Open Client Acme v Beta');
  });

  it('refresh always stamps the stored id for the scrub, pageId stays resolved-only', () => {
    const pageLink = read('src/app/editor/PageLink.ts');
    expect(pageLink).toMatch(/dataset\.linkId/);
    expect(pageLink).toMatch(/dataset\.pageId = id \?\? ''/);
  });
});

describe('1712 P2 wikiLink anchor follows the masked target', () => {
  const doc: DocNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'pageLink',
            attrs: { id: 'secret', label: 'Client Acme v Beta', anchor: 'Settlement Terms' },
          },
        ],
      },
    ],
  };

  it('safe export drops anchor with a concealed/missing target', () => {
    const out = docToMarkdown(doc, { safeExport: true, titleOf: () => null });
    expect(out).not.toContain('Settlement Terms');
    expect(out).not.toContain('Acme');
    expect(out).toContain('[[Missing page]]');
  });

  it('visible target keeps its anchor; unsafe export unchanged', () => {
    expect(
      docToMarkdown(doc, { safeExport: true, titleOf: () => 'Client Acme v Beta' }),
    ).toContain('[[Client Acme v Beta#Settlement Terms]]');
    expect(docToMarkdown(doc, {})).toContain('#Settlement Terms');
  });
});

describe('1712 P2 emptyBase splice keeps non-text blocks', () => {
  it('refuses to replace an image-only doc', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [{ type: 'image', attrs: { fileId: 'attachments/x.png' } }],
    };
    expect(applyPlainTextChangeToDoc(doc, '', 'hello')).toBeNull();
  });

  it('refuses to replace horizontalRule + empty paragraph', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [{ type: 'horizontalRule' }, { type: 'paragraph', content: [] }],
    };
    expect(applyPlainTextChangeToDoc(doc, '', 'hello')).toBeNull();
  });

  it('still writes into a genuinely empty doc', () => {
    const doc: DocNode = { type: 'doc', content: [{ type: 'paragraph', content: [] }] };
    const out = applyPlainTextChangeToDoc(doc, '', 'hello');
    expect(out?.content?.[0]?.content?.[0]?.text).toBe('hello');
  });
});
