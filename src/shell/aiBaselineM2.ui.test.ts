// @vitest-environment happy-dom
// WOOP AutoResearch M2 AI-entry, citation & uncertainty baseline regression:
// 1. Structured deterministic local extract (Basis / Counter & Caveats / Unknown & Gaps / Next step)
//    with preserved inline wikilink labels and clickable [n] citations.
// 2. Missing-in-bundle Schedule 4 surfaced under Unknown / Gaps with citation to Document Index.
// 3. Draft guard does not silence warnings merely because the draft's title contains "Unsigned".
// 4. Today 3 Questions cards expose direct clickable exhibit chips.
// 5. Unestablished entities return "Not established in the available record." with 0 network calls.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '../app/workspace';
import { askAi, readAiConfig } from './ai';
import { DisclosureLog } from './disclosure';
import { draftWarningForAnswer } from './draftGuard';
import { jumpToPassage } from './rightpanel';
import { Shell } from './Shell';
import { openWebDemo } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noFetch = vi.fn(async () => {
  throw new Error('network must not be called in local-extract M2 baseline');
});

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({
    read: async () => text,
    write: async (t) => {
      text = t;
    },
  });
}

describe('WOOP M2 AI baseline & citation regression', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
  });

  it('produces structured Basis / Counter / Unknown / Next step extract with preserved wikilink labels and missing-in-bundle gap', async () => {
    const demo = await openWebDemo();
    const state = demo.session.getState();

    // Q3: Verification call conflict preserves both witness names from inline pageLinks
    const q3 = await askAi({
      state,
      question: 'Was the alleged 9 April 2025 verification call actually made? What evidence supports and contradicts it?',
      mode: 'demo',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: noFetch as never,
      unreadable: new Set(),
      history: [],
    });
    expect(q3.status).toBe('fallback');
    expect(q3.answer).toContain('**Basis**');
    expect(q3.answer).toContain('**Counter / Caveats**');
    expect(q3.answer).toContain('**Unknown / Gaps**');
    expect(q3.answer).toContain('**Next step**');
    expect(q3.answer).toContain('Witness Statement Stefan Keller');
    expect(q3.answer).toContain('Witness Statement Eleanor Hartley');
    expect(q3.answer).not.toMatch(/Source:\s*vs/);
    expect(noFetch).not.toHaveBeenCalled();

    // Q5: Schedule 4 surfaces "not in bundle" from Document Index under Unknown / Gaps
    const q5 = await askAi({
      state,
      question: "What does Schedule 4 say about Aldermere's bank details?",
      mode: 'demo',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: noFetch as never,
      unreadable: new Set(),
      history: [],
    });
    expect(q5.status).toBe('fallback');
    expect(q5.answer.toLowerCase()).toContain('not in bundle');

    // Q6: Fabricated entity refuses honestly with zero fabricated citations
    const q6 = await askAi({
      state,
      question: 'What did the 2025-12-31 Swiss escrow certificate confirm?',
      mode: 'demo',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: noFetch as never,
      unreadable: new Set(),
      history: [],
    });
    expect(q6.status).toBe('no-source');
    expect(q6.answer).toContain('Not established in the available record.');
    expect(noFetch).not.toHaveBeenCalled();

    await demo.session.close();
  });

  it('draftWarningForAnswer does not silence warnings when the answer only echoes a draft title containing "Unsigned"', () => {
    const sources = [
      { title: 'C-1 Framework Supply Agreement', docStatus: 'signed' as const },
      { title: 'R-7 Draft Amendment No 1 Unsigned', docStatus: 'draft-unsigned' as const },
    ];
    const w = draftWarningForAnswer(
      'Under R-7 Draft Amendment No 1 Unsigned [2], payment is due within 60 days.',
      sources,
    );
    expect(w).toBeTruthy();
    expect(w).toContain('R-7 Draft Amendment No 1 Unsigned');
  });

  it('keeps at most one citation highlight overlay below mobile drawers (z-index 50)', async () => {
    const wrap = document.createElement('div');
    wrap.className = 'ProseMirror';
    const p1 = document.createElement('p');
    p1.textContent = 'Invoice INV-1041 is for GBP 500,000 payable within thirty days.';
    const p2 = document.createElement('p');
    p2.textContent = 'No call note, number dialled, or name of the person spoken to is recorded.';
    wrap.append(p1, p2);
    document.body.append(wrap);

    jumpToPassage({ text: p1.textContent, anchor: 'Invoice', title: 'C-4' });
    await sleep(90);
    jumpToPassage({ text: p2.textContent, anchor: 'Email', title: 'R-5' });
    await sleep(90);

    const overlays = document.querySelectorAll<HTMLElement>('[data-citation-jump="true"]');
    expect(overlays).toHaveLength(1);
    expect(Number(overlays[0]!.style.zIndex)).toBeLessThanOrEqual(50);
  });

  it('opens an exhibit directly in 1 click from a Today 3 Questions card source chip', async () => {
    const demo = await openWebDemo();
    setSession(demo.session);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Shell, { webDemo: { readOnly: true } })));

    await act(async () => {
      host.querySelector('button[aria-label="Toggle side panel"]')?.dispatchEvent(
        new window.MouseEvent('click', { bubbles: true }),
      );
      await sleep(30);
    });

    const sourceChip = host.querySelector('.rp-card-source');
    expect(sourceChip).toBeTruthy();
    await act(async () => {
      sourceChip!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await sleep(50);
    });
    expect(host.querySelector('.whoop-doc')).toBeTruthy();

    await act(async () => root.unmount());
    await demo.session.close();
  }, 20_000);
});
