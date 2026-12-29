// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { RevisionBar } from './RevisionBar';
import {
  acceptAllRevisions,
  applyPlainTextChangeToDoc,
  acceptRevision,
  applySuggestion,
  colorForAuthor,
  hasRevisions,
  parseRevisions,
  parseSegments,
  plainText,
  rejectAllRevisions,
  rejectRevision,
} from './trackchanges';
import type { RevisionEvent } from './trackchanges';
import { hashText, parseRevisionStore, serializeRevisionStore } from './revisionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARA =
  '18. Vostrel requested a change of bank details. The Tribunal notes the payment was made on 3 March.';

function suggested() {
  const r = applySuggestion(PARA, 'Vostrel requested', 'An email purporting to be from Vostrel requested', 'AI (Demo)', {
    id: 'r-ai-1',
    ts: '2026-12-16T15:49:00.000Z',
    source: 'ai',
    note: 'Attribution is disputed; the email, not Vostrel, is established.',
  });
  if (!r.ok) throw new Error(`setup failed: ${r.error}`);
  return r;
}

describe('applySuggestion', () => {
  it('lands an AI suggestion as one replace revision with author, time and note', () => {
    const r = suggested();
    expect(r.revisions).toHaveLength(1);
    const rev = r.revisions[0]!;
    expect(rev).toMatchObject({
      id: 'r-ai-1',
      kind: 'replace',
      deleted: 'Vostrel requested',
      inserted: 'An email purporting to be from Vostrel requested',
      author: 'AI (Demo)',
      source: 'ai',
      ts: '2026-12-16T15:49:00.000Z',
      note: 'Attribution is disputed; the email, not Vostrel, is established.',
    });
    expect(r.text).toContain('{--[');
    expect(r.text).toContain('{++[');
    expect(r.event.kind).toBe('revision.suggested');
    expect(r.event.actor).toBe('ai');
    expect(r.event.summary).toContain('Vostrel requested');
    // offsets point at the markup in the new text
    expect(r.text.slice(rev.start, rev.start + 3)).toBe('{--');
    expect(r.text.slice(rev.end - 3, rev.end)).toBe('++}');
  });

  it('accepting restores clean final text; rejecting restores the original', () => {
    const r = suggested();
    expect(acceptRevision(r.text, 'r-ai-1').text).toBe(
      '18. An email purporting to be from Vostrel requested a change of bank details. The Tribunal notes the payment was made on 3 March.',
    );
    expect(rejectRevision(r.text, 'r-ai-1').text).toBe(PARA);
  });

  it('pure insertion needs an anchor; pure deletion needs no replacement', () => {
    expect(applySuggestion(PARA, '', 'without prejudice ', 'Raymond')).toEqual({
      ok: false,
      error: 'anchor-required',
    });
    const ins = applySuggestion(PARA, '', 'Allegedly, ', 'Raymond', { at: 4, id: 'r-ins' });
    if (!ins.ok) throw new Error(ins.error);
    expect(ins.revisions[0]).toMatchObject({ kind: 'insert', inserted: 'Allegedly, ' });
    expect(plainText(ins.text)).toBe(`18. Allegedly, ${PARA.slice(4)}`);
    expect(plainText(ins.text, 'original')).toBe(PARA);

    const del = applySuggestion(PARA, ' on 3 March', '', 'Raymond', { id: 'r-del' });
    if (!del.ok) throw new Error(del.error);
    expect(del.revisions[0]).toMatchObject({ kind: 'delete', deleted: ' on 3 March' });
    expect(plainText(del.text)).toBe(PARA.replace(' on 3 March', ''));
    expect(plainText(del.text, 'original')).toBe(PARA);
  });

  it('refuses ambiguous, missing, no-op and empty suggestions', () => {
    const twice = 'Vostrel wrote. Vostrel paid.';
    expect(applySuggestion(twice, 'Vostrel', 'The respondent', 'AI')).toEqual({
      ok: false,
      error: 'ambiguous',
      count: 2,
    });
    expect(applySuggestion(PARA, 'Aldermere requested', 'x', 'AI')).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(applySuggestion(PARA, 'Vostrel', 'Vostrel', 'AI')).toEqual({ ok: false, error: 'no-op' });
    expect(applySuggestion(PARA, '', '', 'AI', { at: 0 })).toEqual({ ok: false, error: 'empty' });
    expect(applySuggestion(twice, 'Vostrel', 'It', 'AI', { occurrence: 3 })).toMatchObject({
      ok: false,
      error: 'occurrence-out-of-range',
      count: 2,
    });
  });

  it('occurrence picks one match; occurrence:all revises every match as separate decisions', () => {
    const twice = 'Vostrel wrote. Vostrel paid.';
    const second = applySuggestion(twice, 'Vostrel', 'It', 'AI', { occurrence: 2, id: 'r2' });
    if (!second.ok) throw new Error(second.error);
    expect(plainText(second.text)).toBe('Vostrel wrote. It paid.');

    const all = applySuggestion(twice, 'Vostrel', 'It', 'AI', { occurrence: 'all', id: 'rall' });
    if (!all.ok) throw new Error(all.error);
    expect(all.revisions.map((r) => r.id)).toEqual(['rall', 'rall-2']);
    // each is independently decidable
    const oneAccepted = acceptRevision(all.text, 'rall').text;
    expect(plainText(oneAccepted)).toBe('It wrote. It paid.');
    expect(plainText(oneAccepted, 'original')).toBe('It wrote. Vostrel paid.');
  });

  it('refuses to revise inside or across an existing revision', () => {
    const r = suggested();
    // wording that now lives only inside revision markup
    expect(applySuggestion(r.text, 'purporting to be from', 'x', 'Raymond')).toEqual({
      ok: false,
      error: 'overlap',
    });
    // spanning the markup boundary
    expect(applySuggestion(r.text, '18. {--', '19. {--', 'Raymond')).toEqual({
      ok: false,
      error: 'overlap',
    });
    // but a disjoint part of the same paragraph is fine
    const ok = applySuggestion(r.text, '3 March', '4 March', 'Raymond', { id: 'r-date' });
    if (!ok.ok) throw new Error(ok.error);
    expect(parseRevisions(ok.text)).toHaveLength(2);
  });

  it('rejects a duplicate explicit id', () => {
    const r = suggested();
    expect(applySuggestion(r.text, '3 March', '4 March', 'Raymond', { id: 'r-ai-1' })).toEqual({
      ok: false,
      error: 'duplicate-id',
    });
  });

  it('tracking off lands the edit directly but still emits a disclosure event', () => {
    const r = applySuggestion(PARA, 'Vostrel requested', 'An email requested', 'Raymond', {
      tracking: false,
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.text).toBe(PARA.replace('Vostrel requested', 'An email requested'));
    expect(r.revisions).toEqual([]);
    expect(hasRevisions(r.text)).toBe(false);
    expect(r.event.kind).toBe('revision.untracked-edit');
    expect(r.event.actor).toBe('user');
  });

  // 2026-12-20 attack: AI suggestion on a clean document whose wording
  // literally contains CriticMarkup. Unescaped surroundings were read
  // back as real revisions, so Accept-all/Reject-all swallowed the
  // literal markers (probe6). cleanBase = caller declares clean wording.
  it('cleanBase: literal markup surroundings survive every decision verbatim', () => {
    const bases = [
      'Clause {--draft--} stays. Payment overdue.',
      'Clause {++draft++} stays. Payment overdue.',
      'Clause {--draft stays. Payment overdue.',
      'Clause {++draft stays. Payment overdue.',
      'Clause {----} and {++++} stay. Payment overdue.',
      'Clause --} and ++} stay. Payment overdue.',
      'Path \\} and \\{ noted. Payment overdue.',
      'Clause \\{--draft--\\} stays. Payment overdue.',
      'Clause \\\\{--draft--} stays. Payment overdue.',
      'Path \\ Payment overdue.',
      'Payment overdue. Clause {--draft--} stays.',
    ];
    for (const base of bases) {
      const r = applySuggestion(base, 'overdue', 'late', 'AI', {
        source: 'ai',
        id: 'r-ai',
        cleanBase: true,
      });
      if (!r.ok) throw new Error(`${base}: ${r.error}`);
      const accepted = base.replace('overdue', 'late');
      expect(parseRevisions(r.text).map((x) => x.id)).toEqual(['r-ai']);
      expect(plainText(r.text, 'original')).toBe(base);
      expect(plainText(r.text, 'final')).toBe(accepted);
      expect(acceptRevision(r.text, 'r-ai').text).toBe(accepted);
      expect(rejectRevision(r.text, 'r-ai').text).toBe(base);
      expect(acceptAllRevisions(r.text).text).toBe(accepted);
      expect(rejectAllRevisions(r.text).text).toBe(base);
      // pending coherence: baseHash over the verbatim clean base must
      // survive a sidecar round-trip (reload must not drop the pending)
      const docs = {
        d: {
          marked: r.text,
          pending: {
            revisionIds: ['r-ai'],
            baseVersion: 1,
            baseHash: hashText(base),
            from: 'overdue',
            to: 'late',
            suggestedAt: '2026-12-20T00:00:00.000Z',
            origin: 'ai' as const,
          },
          tracking: true,
        },
      };
      expect(parseRevisionStore(serializeRevisionStore(docs))).toEqual(docs);
    }
  });

  it('cleanBase: find inside / equal to literal markup, insertion splitting markers', () => {
    const base = 'Clause {--draft--} stays.';
    const inside = applySuggestion(base, 'draft', 'final', 'AI', { id: 'r1', cleanBase: true });
    if (!inside.ok) throw new Error(inside.error);
    expect(acceptAllRevisions(inside.text).text).toBe('Clause {--final--} stays.');
    expect(rejectAllRevisions(inside.text).text).toBe(base);

    const whole = applySuggestion(base, '{--draft--}', 'final', 'AI', { id: 'r2', cleanBase: true });
    if (!whole.ok) throw new Error(whole.error);
    expect(acceptAllRevisions(whole.text).text).toBe('Clause final stays.');
    expect(rejectAllRevisions(whole.text).text).toBe(base);

    for (const at of [7, 8, 9, 10, 15, 16, 17]) {
      const ins = applySuggestion(base, '', 'X', 'AI', { at, id: 'r3', cleanBase: true });
      if (!ins.ok) throw new Error(ins.error);
      expect(acceptAllRevisions(ins.text).text).toBe(base.slice(0, at) + 'X' + base.slice(at));
      expect(rejectAllRevisions(ins.text).text).toBe(base);
    }
  });

  it('cleanBase tracking off lands verbatim; marked mode still treats markup as revisions', () => {
    const base = 'Clause {--draft--} stays. Payment overdue.';
    const off = applySuggestion(base, 'overdue', '{++late++}', 'AI', {
      tracking: false,
      cleanBase: true,
    });
    if (!off.ok) throw new Error(off.error);
    expect(off.text).toBe('Clause {--draft--} stays. Payment {++late++}.');

    // without cleanBase the same wording is marked text: the hand-written
    // deletion is a real pending revision and stays one
    const marked = applySuggestion('alpha {--draft--} beta gamma', 'gamma', 'GAMMA', 'AI', {
      id: 'r9',
    });
    if (!marked.ok) throw new Error(marked.error);
    expect(parseRevisions(marked.text).map((x) => x.id)).toEqual(['rev-1', 'r9']);
  });
});

describe('parsing', () => {
  it('parses hand-written markup without metadata, with positional ids', () => {
    const revs = parseRevisions('The {--claimant--}{++respondent++} paid {++in full++}.');
    expect(revs).toHaveLength(3);
    // no shared id, so the adjacent pair stays two separate decisions
    expect(revs[0]).toMatchObject({ id: 'rev-1', idSynthetic: true, kind: 'delete', deleted: 'claimant' });
    expect(revs[1]).toMatchObject({ id: 'rev-2', kind: 'insert', inserted: 'respondent' });
    expect(revs[2]).toMatchObject({ id: 'rev-3', kind: 'insert', inserted: 'in full' });
    expect(parseRevisions('Paid {++in full++}.')[0]).toMatchObject({ kind: 'insert', inserted: 'in full' });
  });

  it('adjacent revisions by different authors are not merged', () => {
    const a = applySuggestion('alpha beta gamma', 'beta', 'BETA', 'Alice', { id: 'ra' });
    if (!a.ok) throw new Error(a.error);
    const b = applySuggestion(a.text, 'gamma', 'GAMMA', 'Bob', { id: 'rb' });
    if (!b.ok) throw new Error(b.error);
    expect(parseRevisions(b.text).map((r) => [r.id, r.author])).toEqual([
      ['ra', 'Alice'],
      ['rb', 'Bob'],
    ]);
  });

  it('unclosed and empty markers are not revisions, but final text fails closed', () => {
    // parse layer: never a revision, so accept/reject cannot swallow a draft
    expect(parseRevisions('a {--unclosed deletion')).toEqual([]);
    expect(parseRevisions('a {----} b {++++} c')).toEqual([]);
    // consumer layer (final = export/AI/search): an unclosed deletion
    // opener withholds the rest rather than leaking deleted wording
    expect(plainText('a {--unclosed deletion')).toBe('a ');
    expect(plainText('a {--报价')).toBe('a ');
    expect(plainText('a {----} b {++++} c')).toBe('a  b  c');
    // original view keeps the literal malformed text for the author to fix
    expect(plainText('a {--unclosed deletion', 'original')).toBe('a {--unclosed deletion');
  });

  it('final strips a deletion nested inside an insertion (W-05)', () => {
    const text = '{++[id=r2]见 {--和解金额 800 万--}++}';
    const out = plainText(text);
    expect(out).toBe('见 ');
    expect(out).not.toContain('和解金额');
    expect(out).not.toContain('{--');
    // deeper nesting and a nested insertion marker are stripped too
    expect(plainText('{++a {--b {++c++} d--} e++}')).toBe('a  e');
    expect(plainText('{++a {++b++} c++}')).toBe('a b c');
    expect(plainText('{--a {--b--} c--} d')).toBe(' d');
    // unclosed deletion inside a closed insertion: tail may extend past
    // the segment with no closer to resume at, so fail closed (wave2)
    expect(plainText('{++见 {--报价++} 后文')).toBe('见 ');
    // unclosed deletion in plain text withholds everything after it
    expect(plainText('x {--secret {++y++} z')).toBe('x ');
  });

  it('a bracket prefix that is not revision metadata is content, not meta (P2-2)', () => {
    // [redacted] was eaten as metadata, leaving an "empty" deletion that
    // leaked verbatim into final text
    expect(plainText('{--[redacted]--}')).toBe('');
    expect(parseRevisions('{--[redacted]--}')[0]).toMatchObject({
      kind: 'delete',
      deleted: '[redacted]',
    });
    expect(plainText('{++[see annex]new wording++}')).toBe('[see annex]new wording');
    // real metadata still parses as metadata
    expect(plainText('{--[id=r1]old--}{++[id=r1]new++}')).toBe('new');
  });

  it('generated insertions containing literal markup text survive final intact', () => {
    const tricky = 'see {--note--} and a--}b';
    const r = applySuggestion('Replace THIS please.', 'THIS', tricky, 'AI', { id: 'rt2', source: 'ai' });
    if (!r.ok) throw new Error(r.error);
    // markup() escapes the content, so final must not strip it as a
    // nested deletion — only unescaped hand-written nesting is stripped
    expect(plainText(r.text)).toBe(`Replace ${tricky} please.`);
  });

  it('nesting: first closing delimiter wins, inner opener is literal', () => {
    const text = 'x {--outer {++inner++} tail--} y';
    const revs = parseRevisions(text);
    expect(revs).toHaveLength(1);
    // the inner insertion markup is literal content of the deletion;
    // only the deletion's own '--}' closes it
    expect(revs[0]).toMatchObject({ kind: 'delete', deleted: 'outer {++inner++} tail' });
    expect(plainText(text)).toBe('x  y');
    expect(plainText(text, 'original')).toBe('x outer {++inner++} tail y');
  });

  it('escaped markers stay literal and read back unescaped', () => {
    const text = 'Write \\{--like this--} in the margin.';
    expect(parseRevisions(text)).toEqual([]);
    // no revisions: byte-for-byte identity, escapes untouched
    expect(plainText(text)).toBe(text);
    expect(parseSegments(text)).toEqual([
      { type: 'plain', text: 'Write {--like this--} in the margin.', start: 0, end: text.length },
    ]);
  });

  it('round-trips suggestion text containing markup-like characters', () => {
    const tricky = 'see {--note--} and a--}b and C:\\path\\{x}';
    const r = applySuggestion('Replace THIS please.', 'THIS', tricky, 'AI', { id: 'rt', source: 'ai' });
    if (!r.ok) throw new Error(r.error);
    expect(parseRevisions(r.text)[0]?.inserted).toBe(tricky);
    expect(acceptRevision(r.text, 'rt').text).toBe(`Replace ${tricky} please.`);
    expect(rejectRevision(r.text, 'rt').text).toBe('Replace THIS please.');
  });

  it('author names with metadata-hostile characters round-trip', () => {
    const r = applySuggestion('a b c', 'b', 'B', 'Dr. A; B=C ]x', { id: 'rm', note: 'why; because=so ]' });
    if (!r.ok) throw new Error(r.error);
    expect(r.revisions[0]?.author).toBe('Dr. A; B=C ]x');
    expect(r.revisions[0]?.note).toBe('why; because=so ]');
  });

  it('segments carry author colour identity and merge plain runs', () => {
    const r = suggested();
    const segs = parseSegments(r.text);
    expect(segs.map((s) => s.type)).toEqual(['plain', 'del', 'ins', 'plain']);
    expect(segs[1]).toMatchObject({ text: 'Vostrel requested', author: 'AI (Demo)', revisionId: 'r-ai-1' });
    expect(colorForAuthor('AI (Demo)')).toEqual(colorForAuthor('AI (Demo)'));
    expect(colorForAuthor(undefined).fg).toBeTruthy();
  });
});

describe('accept / reject', () => {
  function twoRevisions() {
    const a = applySuggestion(PARA, 'Vostrel requested', 'An email requested', 'AI (Demo)', {
      id: 'r1',
      source: 'ai',
    });
    if (!a.ok) throw new Error(a.error);
    const b = applySuggestion(a.text, '3 March', '4 March', 'Raymond', { id: 'r2' });
    if (!b.ok) throw new Error(b.error);
    return b.text;
  }

  it('single accept/reject leaves the other revision pending', () => {
    const text = twoRevisions();
    const accepted = acceptRevision(text, 'r1');
    expect(parseRevisions(accepted.text).map((r) => r.id)).toEqual(['r2']);
    expect(plainText(accepted.text)).toContain('An email requested');
    expect(accepted.event).toMatchObject({ kind: 'revision.accepted', actor: 'user', revisionIds: ['r1'] });
    expect(accepted.event?.summary).toContain('AI (Demo)');

    const rejected = rejectRevision(text, 'r2');
    expect(plainText(rejected.text)).toContain('3 March');
    expect(rejected.event?.kind).toBe('revision.rejected');
  });

  it('unknown id is a no-op with no event', () => {
    const text = twoRevisions();
    expect(acceptRevision(text, 'nope')).toEqual({ text, revision: null, event: null });
  });

  it('accept all / reject all resolve everything and log every id', () => {
    const text = twoRevisions();
    const all = acceptAllRevisions(text);
    expect(all.text).toBe(
      '18. An email requested a change of bank details. The Tribunal notes the payment was made on 4 March.',
    );
    expect(all.event).toMatchObject({ kind: 'revision.accepted-all', revisionIds: ['r1', 'r2'] });

    const none = rejectAllRevisions(text);
    expect(none.text).toBe(PARA);
    expect(none.event?.kind).toBe('revision.rejected-all');

    expect(acceptAllRevisions(PARA)).toEqual({ text: PARA, revisions: [], event: null });
  });

  it('plainText final/original mirror Word No Markup / Original', () => {
    const text = twoRevisions();
    expect(plainText(text, 'final')).toContain('An email requested');
    expect(plainText(text, 'final')).toContain('4 March');
    expect(plainText(text, 'original')).toBe(PARA);
    expect(plainText(PARA)).toBe(PARA);
  });
});

describe('RevisionBar', () => {
  function renderBar(initial: string) {
    const events: RevisionEvent[] = [];
    const changes: string[] = [];
    function Harness() {
      const [text, setText] = useState(initial);
      return createElement(RevisionBar, {
        text,
        onChange: (next: string) => {
          changes.push(next);
          setText(next);
        },
        onRevisionEvent: (e: RevisionEvent) => events.push(e),
      });
    }
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Harness)));
    const click = (el: Element | null | undefined) => {
      if (!el) throw new Error('element not found');
      act(() => (el as HTMLElement).click());
    };
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
    return { host, events, changes, click, button, unmount: () => act(() => root.unmount()) };
  }

  it('lists revisions with strikethrough/underline, accepts one, logs the event', () => {
    const a = applySuggestion(PARA, 'Vostrel requested', 'An email requested', 'AI (Demo)', {
      id: 'r1',
      source: 'ai',
      note: 'Attribution is disputed.',
    });
    if (!a.ok) throw new Error(a.error);
    const b = applySuggestion(a.text, '3 March', '4 March', 'Raymond', { id: 'r2' });
    if (!b.ok) throw new Error(b.error);

    const bar = renderBar(b.text);
    expect(bar.host.querySelectorAll('.tc-item')).toHaveLength(2);
    expect(bar.host.querySelector('.tc-item del.tc-del')?.textContent).toBe('Vostrel requested');
    expect(bar.host.querySelector('.tc-item ins.tc-ins')?.textContent).toBe('An email requested');
    expect(bar.host.textContent).toContain('AI suggestion');
    expect(bar.host.textContent).toContain('Attribution is disputed.');
    // preview renders the markup too
    expect(bar.host.querySelector('.tc-preview del')?.textContent).toBe('Vostrel requested');

    bar.click(bar.button('Accept'));
    expect(bar.changes).toHaveLength(1);
    expect(parseRevisions(bar.changes[0]!).map((r) => r.id)).toEqual(['r2']);
    expect(bar.events.map((e) => e.kind)).toEqual(['revision.accepted']);
    expect(bar.host.querySelectorAll('.tc-item')).toHaveLength(1);
    bar.unmount();
  });

  it('accept all, tracking switch and display mode behave and log correctly', () => {
    const r = suggested();
    const bar = renderBar(r.text);

    // display mode: Original hides the insertion in the preview, no event
    const select = bar.host.querySelector('select')!;
    act(() => {
      select.value = 'original';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(bar.host.querySelector('.tc-preview')?.textContent).toContain('Vostrel requested');
    expect(bar.host.querySelector('.tc-preview')?.textContent).not.toContain('purporting');
    expect(bar.events).toEqual([]);

    // tracking switch: off is a disclosure event
    const sw = bar.host.querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    bar.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(bar.events.map((e) => e.kind)).toEqual(['revision.tracking-off']);

    bar.click(bar.button('Accept all'));
    expect(bar.changes.at(-1)).toContain('An email purporting to be from Vostrel requested');
    expect(hasRevisions(bar.changes.at(-1)!)).toBe(false);
    expect(bar.events.map((e) => e.kind)).toEqual(['revision.tracking-off', 'revision.accepted-all']);
    expect(bar.host.textContent).toContain('No pending revisions.');
    bar.unmount();
  });

  it('reject all restores the original wording', () => {
    const r = suggested();
    const bar = renderBar(r.text);
    bar.click(bar.button('Reject all'));
    expect(bar.changes.at(-1)).toBe(PARA);
    expect(bar.events.at(-1)?.kind).toBe('revision.rejected-all');
    bar.unmount();
  });
});

describe('applyPlainTextChangeToDoc (revision write-back)', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Award' }] },
      { type: 'paragraph', content: [{ type: 'text', text: PARA }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Costs reserved.' }] }] },
        ],
      },
    ],
  };

  it('replaces only the changed span, preserving structure', () => {
    const next = PARA.replace('Vostrel requested', 'An email purporting to be from Vostrel requested');
    const out = applyPlainTextChangeToDoc(doc, `Award\n${PARA}\nCosts reserved.`, `Award\n${next}\nCosts reserved.`);
    expect(out).not.toBeNull();
    expect(out!.content![0]!.type).toBe('heading');
    expect(out!.content![1]!.content![0]!.text).toBe(next);
    expect(out!.content![2]!.type).toBe('bulletList');
    // original doc untouched
    expect((doc.content[1] as { content: { text: string }[] }).content[0]!.text).toBe(PARA);
  });

  it('refuses ambiguous and unanchored changes', () => {
    const dup = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'same words here' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'same words here' }] },
      ],
    };
    expect(applyPlainTextChangeToDoc(dup, 'same words here\nsame words here', 'other words here\nsame words here')).toBeNull();
    expect(applyPlainTextChangeToDoc(doc, PARA, `${PARA} Extra sentence.`)).not.toBeNull();
    expect(applyPlainTextChangeToDoc(doc, 'not in the doc at all', 'changed entirely')).toBeNull();
  });
});

describe('duplicate revision ids', () => {
  it('uniquifies later duplicates so accept targets the clicked revision', () => {
    const text =
      'A {--[id=dup]one--}{++[id=dup]1++} B {--[id=dup]two--}{++[id=dup]2++} C';
    const revs = parseRevisions(text);
    expect(revs.map((r) => r.id)).toEqual(['dup', 'dup#2']);
    const out = acceptRevision(text, 'dup#2');
    expect(out.revision?.deleted).toBe('two');
    // first revision untouched and still pending; second accepted
    expect(parseRevisions(out.text).map((r) => r.id)).toEqual(['dup']);
    expect(plainText(out.text, 'original')).toBe('A one B 2 C');
  });
});

describe('wave2 plainText segment-cut deletion tail (kimi26)', () => {
  it('withholds across segments', () => {
    expect(plainText('{++{--++}SECRET{++x++}--}')).not.toContain('SECRET');
    expect(plainText('{++a{--SECRET++}TAIL{++x++}--}')).toBe('a');
    expect(plainText('{++{--++}SECRET')).not.toContain('SECRET');
  });
});
