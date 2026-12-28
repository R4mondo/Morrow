// @vitest-environment happy-dom
// Patrol 1652 (kimi26): L2 queue 8-10.
// 8) S8 revision P2 bundle: whole-paragraph delete reject, inline
//    anchor first-occurrence variant, disjoint coalesce, hardcoded
//    candidate wording; author-badge forgery audited separately.
// 9) custom emoji import records disclosure (no session must not
//    block the decoration feature; a broken log fails closed).
// 10) export uncertain three: image alt / wikiLink target markup,
//    PDF print pageLink label, KaTeX trust.
import { readFileSync } from 'node:fs';
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { docToMarkdown } from '../core/markdown/serialize';
import type { DocNode } from '../core/model';
import { renderMathHtml } from '../app/mathExport';
import { anchorSpecs } from './inlineRevision';
import {
  applyPlainTextChangeToDoc,
  authorLabel,
  parseRevisions,
  plainText,
  rejectRevision,
  revisionFromTextChange,
} from './trackchanges';
import { applyRevisionDecision, applyTypingToState } from './typingRevision';
import type { DocRevisionState } from './revisionStore';

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8');
const TS = '2026-12-21T08:52:00.000Z';
const para = (text: string): DocNode => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});
const docOf = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });
const textsOf = (doc: DocNode): string[] =>
  (doc.content ?? []).map((block) =>
    (block.content ?? []).map((child) => child.text ?? '').join(''),
  );

describe('8a whole-paragraph delete: reject must restore the paragraph', () => {
  it('rejecting a whole-paragraph deletion writes the paragraph back', () => {
    const base = 'Alpha para.\nBeta para to delete.\nGamma para.';
    const next = 'Alpha para.\nGamma para.';
    const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
    const out = applyTypingToState(fresh, base, next, { author: 'You', ts: TS, baseVersion: 1 });
    expect(out.state.pending).not.toBeNull();
    const rev = parseRevisions(out.state.marked!)[0]!;
    const target = rejectRevision(out.state.marked!, rev.id).text;
    expect(target).toBe(base);
    // vault doc currently reads as `next` (deletion landed); reject
    // write-back must not refuse as unlocatable
    const restored = applyPlainTextChangeToDoc(docOf('Alpha para.', 'Gamma para.'), next, target);
    expect(restored).not.toBeNull();
    expect(textsOf(restored!)).toEqual(['Alpha para.', 'Beta para to delete.', 'Gamma para.']);
  });

  it('accepting a whole-paragraph deletion removes the paragraph node', () => {
    const base = 'Alpha para.\nBeta para to delete.\nGamma para.';
    const next = 'Alpha para.\nGamma para.';
    const out = applyPlainTextChangeToDoc(
      docOf('Alpha para.', 'Beta para to delete.', 'Gamma para.'),
      base,
      next,
    );
    expect(out).not.toBeNull();
    expect(textsOf(out!)).toEqual(['Alpha para.', 'Gamma para.']);
  });

  it('whole-paragraph insertion at the end / start also lands as a block', () => {
    const appended = applyPlainTextChangeToDoc(
      docOf('Alpha para.'),
      'Alpha para.',
      'Alpha para.\nNew closing para.',
    );
    expect(appended).not.toBeNull();
    expect(textsOf(appended!)).toEqual(['Alpha para.', 'New closing para.']);
    const prepended = applyPlainTextChangeToDoc(
      docOf('Alpha para.'),
      'Alpha para.',
      'New opening para.\nAlpha para.',
    );
    expect(prepended).not.toBeNull();
    expect(textsOf(prepended!)).toEqual(['New opening para.', 'Alpha para.']);
  });
});

describe('8b disjoint coalesce: two far-apart edits stay two decisions', () => {
  const base =
    'The claimant shall pay the deposit. The respondent must file submissions. Costs are reserved.';
  const step1 = base.replace('shall pay', 'must pay');
  const step2 = step1.replace('Costs are reserved', 'Costs follow the event');

  it('second disjoint edit does not swallow the unchanged middle', () => {
    const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
    const a = applyTypingToState(fresh, base, step1, { author: 'You', ts: TS, baseVersion: 1 });
    const b = applyTypingToState(a.state, step1, step2, { author: 'You', ts: TS, baseVersion: 2 });
    const revs = parseRevisions(b.state.marked!);
    expect(revs).toHaveLength(2);
    expect(revs[0]).toMatchObject({ deleted: 'shall', inserted: 'must' });
    expect(revs[1]!.deleted).toContain('reserved');
    expect(revs[1]!.deleted).not.toContain('respondent');
    expect(plainText(b.state.marked!, 'original')).toBe(base);
    expect(plainText(b.state.marked!, 'final')).toBe(step2);
    expect(b.state.pending!.revisionIds).toHaveLength(2);
    // the new disjoint revision is its own creation, logged
    expect(b.event?.kind).toBe('revision.created');
    expect(b.event?.revisionIds).toEqual([revs[1]!.id]);
  });

  it('rejecting only the first leaves the second pending and intact', () => {
    const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
    const a = applyTypingToState(fresh, base, step1, { author: 'You', ts: TS, baseVersion: 1 });
    const b = applyTypingToState(a.state, step1, step2, { author: 'You', ts: TS, baseVersion: 2 });
    const revs = parseRevisions(b.state.marked!);
    const decided = rejectRevision(b.state.marked!, revs[0]!.id);
    const outcome = applyRevisionDecision(b.state, decided.text, decided.event!);
    expect(outcome.action).toBe('persist');
    if (outcome.action !== 'persist') return;
    const remaining = parseRevisions(outcome.state.marked!);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(revs[1]!.id);
    expect(plainText(outcome.state.marked!, 'final')).toContain('shall pay');
    expect(plainText(outcome.state.marked!, 'final')).toContain('follow the event');
  });

  it('continued typing at the same spot still coalesces into one', () => {
    const fresh: DocRevisionState = { marked: null, pending: null, tracking: true };
    const a = applyTypingToState(fresh, base, step1, { author: 'You', ts: TS, baseVersion: 1 });
    const more = step1.replace('must pay', 'must promptly pay');
    const b = applyTypingToState(a.state, step1, more, { author: 'You', ts: TS, baseVersion: 2 });
    expect(parseRevisions(b.state.marked!)).toHaveLength(1);
    expect(b.event).toBeNull();
  });
});

describe('8c inline anchor: no first-occurrence / cross-block phantom', () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  it('a needle formed across a block boundary does not steal the anchor', async () => {
    const { createExtensions } = await import('../app/editor/extensions');
    const { revisionDecorationsKey, setRevisionAnchors } = await import(
      '../app/editor/revisionDecorations'
    );
    // editor text concatenated without separators reads
    // "shall remit now.The respondent shall pay." — a phantom first
    // "shall" spanning paragraphs 1-2. The edited shall is in para 3.
    const base = 'sh\nall remit now.\nThe respondent may pay.';
    const next = 'sh\nall remit now.\nThe respondent shall pay.';
    const r = revisionFromTextChange(base, next, 'You', { id: 'r1', ts: TS });
    if (!r.ok) throw new Error(r.error);
    const rev = parseRevisions(r.text)[0]!;
    editor = new Editor({
      element: document.createElement('div'),
      extensions: createExtensions({
        onBlockMenu: () => {},
        resolvePage: () => null,
        openTag: () => {},
        createChild: () => null,
        openDate: () => {},
        pages: () => [],
        findPages: () => [],
        createPage: () => null,
        renderEmbed: () => {},
      } as never),
      content: { type: 'doc', content: next.split('\n').map(para) } as never,
    });
    setRevisionAnchors(editor, anchorSpecs(r.text, rev, 'user'));
    const found = revisionDecorationsKey.getState(editor.state)?.decorations.find() ?? [];
    expect(found).toHaveLength(1);
    expect(editor.state.doc.textBetween(found[0]!.from, found[0]!.to)).toBe('shall');
    expect(editor.state.doc.resolve(found[0]!.from).index(0)).toBe(2);
  });
});

describe('8d hardcoded candidate wording stays in the synthetic demo', () => {
  it('wiring: candidates and the AI button are synthetic-only', () => {
    const shell = read('src/shell/Shell.tsx');
    expect(shell).toMatch(/candidates: synthetic \? REVISION_CANDIDATES : \[\]/);
    expect(shell).toMatch(/\{synthetic && !readOnly && \(\s*<button[^>]*onClick=\{suggest\}/s);
  });
});

describe('8e author badge forgery (security audit)', () => {
  it('author and AI source from markup are labelled unverified', () => {
    expect(authorLabel('Tribunal President')).toContain('(unverified)');
    const bar = read('src/shell/RevisionBar.tsx');
    expect(bar).toContain('AI suggestion (unverified)');
    const shell = read('src/shell/Shell.tsx');
    // shell margin: AI only from the sidecar-recorded origin, a
    // markup-claimed src=ai without it reads unverified
    expect(shell).toMatch(/pending\?\.origin === 'ai'/);
    expect(shell).toContain('AI (unverified)');
  });
});

describe('10 export uncertain', () => {
  it('image alt markup cannot break out on safe export', () => {
    const out = docToMarkdown(
      {
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: {
              src: 'https://example.com/a.png',
              alt: '<img src=x onerror=alert(1)>\n\n![track](https://evil.example/x.png)',
              caption: 'cap") ![track](https://evil.example/y.png)',
            },
          },
        ],
      },
      { safeExport: true },
    );
    expect(out).not.toContain('<img');
    expect(out).not.toContain('](https://evil.example');
    expect(out).not.toContain('!['.replace('![','![track]'));
    expect(out.trim().split('\n')).toHaveLength(1);
  });

  it('wikiLink target markup cannot break out on safe export', () => {
    const out = docToMarkdown(
      {
        type: 'doc',
        content: [
          para('see ') as DocNode,
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see ' },
              {
                type: 'pageLink',
                attrs: {
                  id: null,
                  label: 'Foo',
                  target: 'Foo\n\n![track](https://evil.example/x.png)\n\n# Injected',
                },
              },
            ],
          },
        ],
      },
      { safeExport: true },
    );
    expect(out).not.toContain('](https://evil.example');
    expect(out).not.toContain('\n# Injected');
    expect(out).not.toContain('![');
    expect(out.trim().split('\n')).toHaveLength(3); // two paragraphs + blank separator
  });

  it('PDF print scrub masks concealed pageLink labels, keeps alias/visible', async () => {
    const { scrubPrintPageLinks } = await import('../app/platform/printScrub');
    const root = document.createElement('div');
    root.innerHTML =
      '<p><a class="page-link" data-page-id="secret">Client Acme v Beta</a> ' +
      '<a class="page-link" data-page-id="secret" data-alias="1">the client</a> ' +
      '<a class="page-link" data-page-id="open">Open Matter</a> ' +
      '<a class="page-link" href="#/page/secret">Client Acme v Beta</a></p>';
    const restore = scrubPrintPageLinks(root, (id) => (id === 'open' ? 'Open Matter' : null));
    expect(root.textContent).not.toContain('Acme');
    expect(root.textContent).toContain('the client');
    expect(root.textContent).toContain('Open Matter');
    expect(root.textContent).toContain('Missing page');
    restore();
    expect(root.textContent).toContain('Client Acme v Beta');
  });

  it('wiring: print path scrubs, embed html conceals', () => {
    const operations = read('src/app/operations.ts');
    expect(operations).toMatch(/scrubPrintPageLinks\(/);
    const pageEditor = read('src/app/editor/PageEditor.tsx');
    expect(pageEditor).toMatch(/embedHtml[\s\S]{0,900}visibleTitleOf/);
  });

  it('KaTeX trust: href/html commands render inert, trust:false explicit', () => {
    for (const latex of [
      '\\href{https://evil.example/track}{click}',
      '\\htmlClass{evil}{x}',
      '\\includegraphics{https://evil.example/x.png}',
      '\\url{javascript:alert(1)}',
    ]) {
      const html = renderMathHtml(latex, false);
      expect(html).not.toContain('href=');
      expect(html).not.toContain('<img');
      // the latex source itself rides in the mathml annotation as
      // inert text; nothing loads or links it
      expect(html).not.toContain('class="evil"');
    }
    for (const path of [
      'src/app/mathExport.ts',
      'src/app/assistant/AssistantPanel.tsx',
      'src/app/editor/PageEditor.tsx',
      'src/app/editor/Extras.ts',
      'src/app/components/MathDialog.tsx',
      'src/app/components/SourceDialog.tsx',
    ]) {
      const source = read(path);
      const renders = source.match(/renderToString\(|katexOptions:/g) ?? [];
      const trusts = source.match(/trust: false/g) ?? [];
      expect(trusts.length, path).toBeGreaterThanOrEqual(renders.length);
    }
  });
});

// 9) custom emoji disclosure — desktop vault mocked, session absent
// first (decoration feature must not block), then a broken-log
// session (fail closed, nothing stored).
const emojiStore = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      list: async (folder: string) =>
        [...emojiStore.keys()]
          .filter((path) => path.startsWith(`${folder}/`))
          .map((path) => ({ path, size: emojiStore.get(path)?.length ?? 0, mtime: 1 })),
      readBytes: async (path: string) => emojiStore.get(path) ?? null,
      createFile: async (path: string, data: ArrayBuffer) => {
        if (emojiStore.has(path)) throw new Error('A file with that name already exists.');
        emojiStore.set(path, new Uint8Array(data));
      },
      apply: async () => {},
    },
  },
}));

describe('9 custom emoji import disclosure', () => {
  it('no session: adding still works (decoration feature unblocked)', async () => {
    (globalThis as { window?: unknown }).window ??= { dispatchEvent: () => true };
    const mod = await import('../app/customEmoji');
    const added = await mod.addCustomEmoji(new File(['png'], 'cat.png', { type: 'image/png' }));
    expect(added?.name).toBe('cat');
    expect(emojiStore.has('.morrow/emoji/cat.png')).toBe(true);
  });

  it('broken disclosure log: fail closed, nothing stored', async () => {
    const { setSession } = await import('../app/workspace');
    setSession({
      readMeta: async () => {
        throw new Error('log unreadable');
      },
      writeMeta: async () => {
        throw new Error('log unwritable');
      },
      getState: () => ({ pages: {} }),
      subscribe: () => () => {},
      unreadable: new Set(),
    } as never);
    const mod = await import('../app/customEmoji');
    await expect(
      mod.addCustomEmoji(new File(['png'], 'dog.png', { type: 'image/png' })),
    ).rejects.toThrow(/disclosure/i);
    expect(emojiStore.has('.morrow/emoji/dog.png')).toBe(false);
  });

  it('wiring: addCustomEmoji goes through recordedImport', () => {
    const source = read('src/app/customEmoji.ts');
    expect(source).toMatch(/recordedImport\(\s*'custom emoji import'/);
  });
});
