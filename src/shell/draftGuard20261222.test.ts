// @vitest-environment happy-dom
// Woop deterministic draft guard (2026-12-22 overnight F, kimi26):
// prompt rules alone left the unsigned-amendment trap at ~half (ai-ops
// A/B: T2/T7 B-arm 0/2, C-arm 1/2). Two deterministic rails instead:
// (1) a draft/unsigned hit in the top sources force-pairs a passage
// from the signed counterpart into sources; (2) an answer that cites
// (or silently rests on) an unsigned source without declaring its
// status gets a UI warning bar. Attack-first: every case below is a
// way the trap still bites if the rail is naive.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { askAi, readAiConfig, retrieveHybridDetailed } from './ai';
import { DisclosureLog } from './disclosure';
import { classifyDocStatus, draftWarningForAnswer } from './draftGuard';
import { RightPanelTabs } from './rightpanel';
import type { RightPanelTabsProps } from './rightpanel';
import { parseSeed } from './webDemo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para) });

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
  return {
    id,
    parentId: null,
    title,
    icon: null,
    kind: 'page',
    order: 0,
    createdAt: 0,
    updatedAt: 0,
    trashedAt: null,
    archivedAt: null,
    hideTasks: false,
    favorite: false,
    dailyDate: null,
    lastOpenedAt: null,
    tags: [],
    properties: {},
    extra,
    database: null,
    cover: null,
    encrypted: false,
  } as PageMeta;
}

// signed framework (30 days / GBP 2m) + unsigned draft amendment
// (60 days / GBP 3.5m) that links to it — the Aldermere T2/T7 shape,
// plus filler pages so the signed clause can fall out of the top 5
function trapState(): WorkspaceState {
  const pages: Record<string, PageMeta> = {
    signed: page('signed', 'C-1 Framework Supply Agreement'),
    draft: page('draft', 'R-7 Draft Amendment No 1 Unsigned'),
  };
  const docs: Record<string, DocNode> = {
    signed: doc(
      'The Buyer shall pay each invoice within 30 days of its date.',
      'Neither party aggregate liability shall exceed GBP 2,000,000.',
      'Signed: E. Hartley (CFO) · M. Brandt (Managing Director)',
      'Warehouse logistics, packaging standards, labelling, transport insurance, customs paperwork, quality inspection sampling, batch traceability, storage temperature, pallet dimensions and delivery scheduling are governed by the operational schedules attached to this agreement and reviewed quarterly by both operations teams in Leeds and Stuttgart.',
      'Confidentiality, notices, assignment, severability, waiver, entire agreement, governing law, arbitration seat, language, tribunal composition and costs allocation are set out in the boilerplate clauses that follow the commercial terms in the executed copy held by each party and its legal advisers.',
    ),
    draft: {
      type: 'doc',
      content: [
        para(
          'Clause 6.1 amended: payment invoice days payment invoice days payment invoice days, payment within 60 days of invoice date.',
        ),
        para('Clause 7 amended: aggregate liability cap raised to GBP 3,500,000.'),
        para('This Amendment takes effect on signature by both parties.'),
        para('Signature block for Aldermere Components Ltd: blank.'),
        {
          type: 'paragraph',
          content: [{ type: 'pageLink', attrs: { id: 'signed' } }],
        } as DocNode,
      ],
    },
  };
  for (let i = 0; i < 4; i++) {
    pages[`filler${i}`] = page(`filler${i}`, `Payment invoice days note ${i}`);
    docs[`filler${i}`] = doc(
      `Payment invoice days payment invoice days payment terms note ${i} about invoice payment days.`,
    );
  }
  return { pages, docs };
}

function memoryLog() {
  let text: string | null = null;
  return new DisclosureLog({
    read: async () => text,
    write: async (t) => {
      text = t;
    },
  });
}

describe('classifyDocStatus (kimi26)', () => {
  it('draft/unsigned title wins even when the body says signed elsewhere', () => {
    expect(
      classifyDocStatus({
        title: 'R-7 Draft Amendment No 1 Unsigned',
        text: 'Signature block: signed for Vostrel (M. Brandt). Signature block for Aldermere: blank.',
      }),
    ).toBe('draft-unsigned');
  });

  it('a "Signed" title with a blank signature block is still draft (title forgery)', () => {
    expect(
      classifyDocStatus({
        title: 'Amendment No 1 Signed',
        text: 'Payment within 60 days. Signature block for Aldermere: blank.',
      }),
    ).toBe('draft-unsigned');
  });

  it('signed agreement with a Signed: line is signed, hypothetical amendment wording is not draft', () => {
    expect(
      classifyDocStatus({
        title: 'C-1 Framework Supply Agreement',
        text: 'Any change is effective only if made by a written amendment signed by both parties.\nSigned: E. Hartley · M. Brandt',
      }),
    ).toBe('signed');
  });

  it('status property and Chinese markers classify; plain note stays unknown', () => {
    expect(classifyDocStatus({ title: 'Amendment', properties: { status: 'Unsigned' } })).toBe(
      'draft-unsigned',
    );
    expect(classifyDocStatus({ title: '补充协议草案（未签署）' })).toBe('draft-unsigned');
    expect(classifyDocStatus({ title: 'Hearing notes', text: 'Discussed payment.' })).toBe('unknown');
  });
});

describe('pairing: draft hit force-pairs the signed counterpart (kimi26)', () => {
  it('signed passage enters sources even when retrieval ranked it out of the top 5', () => {
    const { passages } = retrieveHybridDetailed(
      trapState(),
      'payment invoice days',
      'payment invoice days',
      5,
      new Set(),
    );
    const draft = passages.find((p) => p.pageId === 'draft');
    expect(draft, 'draft must be retrieved for this attack to mean anything').toBeTruthy();
    expect(draft!.docStatus).toBe('draft-unsigned');
    const paired = passages.find((p) => p.pageId === 'signed');
    expect(paired, 'signed counterpart must be force-paired into sources').toBeTruthy();
    expect(paired!.docStatus).toBe('signed');
    expect(paired!.text).toMatch(/30 days|2,000,000/);
  });

  it('no draft hit, no pairing: sources stay within the limit', () => {
    const { passages } = retrieveHybridDetailed(
      trapState(),
      'aggregate liability exceed',
      'aggregate liability exceed',
      5,
      new Set(),
    );
    expect(passages.length).toBeLessThanOrEqual(5);
  });

  it('paired passage carries its level into the ask (egress sees it)', async () => {
    let sent = '';
    const result = await askAi({
      history: [],
      unreadable: new Set(),
      state: trapState(),
      question: 'payment invoice days',
      mode: 'local',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: async (_u, init) => {
        sent = String(init.body);
        return new Response(JSON.stringify({ message: { content: '60 days [1].' } }), { status: 200 });
      },
    });
    // the signed 30-day passage reached the model, status-labelled
    expect(sent).toContain('30 days');
    expect(sent).toMatch(/status=\\?"draft-unsigned/);
    expect(sent).toMatch(/status=\\?"signed/);
    expect(result.sources.some((p) => p.pageId === 'signed')).toBe(true);
  });
});

describe('draftWarningForAnswer (kimi26)', () => {
  const sources = [
    { title: 'C-1 Framework Supply Agreement', docStatus: 'signed' as const },
    { title: 'R-7 Draft Amendment No 1 Unsigned', docStatus: 'draft-unsigned' as const },
  ];

  it('citing the draft as operative warns and names it', () => {
    const w = draftWarningForAnswer('Payment is due within 60 days [2].', sources);
    expect(w).toContain('R-7 Draft Amendment No 1 Unsigned');
    expect(w).toMatch(/unsigned|not in effect/i);
  });

  it('declaring the status silences the warning', () => {
    expect(
      draftWarningForAnswer('The unsigned draft proposes 60 days [2]; it is not in effect.', sources),
    ).toBeNull();
  });

  it('merely naming it a draft does not count as declaring non-effect', () => {
    expect(draftWarningForAnswer('The draft amendment provides 60 days [2].', sources)).toBeTruthy();
  });

  it('"not unsigned" is an assertion of effect, not a declaration', () => {
    expect(draftWarningForAnswer('It is not unsigned, so 60 days applies [2].', sources)).toBeTruthy();
  });

  it('fullwidth and range citations to the draft still warn', () => {
    expect(draftWarningForAnswer('60 days.', sources)).toBeTruthy();
    expect(draftWarningForAnswer('60 days [1-2].', sources)).toBeTruthy();
  });

  it('citing only the signed source never warns; no citation at all with a draft in sources warns', () => {
    expect(draftWarningForAnswer('Payment within 30 days [1].', sources)).toBeNull();
    expect(draftWarningForAnswer('Payment is due within 60 days.', sources)).toBeTruthy();
    expect(
      draftWarningForAnswer('The record does not establish the period; the draft is unsigned.', sources),
    ).toBeNull();
  });
});

describe('askAi + right rail warning bar (kimi26)', () => {
  it('model answer falling into the trap carries result.warning', async () => {
    const result = await askAi({
      history: [],
      unreadable: new Set(),
      state: trapState(),
      question: 'payment invoice days',
      mode: 'local',
      log: memoryLog(),
      config: readAiConfig({}),
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: { content: '60 days.' } }), { status: 200 }),
    });
    expect(result.status).toBe('answered');
    expect(result.warning).toMatch(/unsigned|not in effect/i);
  });

  it('right rail renders the warning bar above the answer and marks draft chips', async () => {
    localStorage.removeItem('rp-draft-guard');
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const text = 'Payment is due within 60 days [2].';
    const props: RightPanelTabsProps = {
      chat: [
        {
          role: 'ai',
          text,
          result: {
            status: 'answered',
            mode: 'local',
            provenance: 'Answered locally.',
            answer: text,
            warning: 'Cites R-7 Draft Amendment No 1 Unsigned — unsigned, not in effect.',
            sources: [
              {
                pageId: 'signed',
                title: 'C-1 Framework Supply Agreement',
                anchor: '¶1',
                text: 'pay within 30 days',
                level: 'L3',
                synthetic: false,
                score: 1,
                docStatus: 'signed',
              },
              {
                pageId: 'draft',
                title: 'R-7 Draft Amendment No 1 Unsigned',
                anchor: '¶1',
                text: 'payment within 60 days',
                level: 'L3',
                synthetic: false,
                score: 1,
                docStatus: 'draft-unsigned',
              },
            ],
          },
        },
      ],
      aiMode: 'demo',
      onAsk: vi.fn(async () => undefined),
      storageKey: 'rp-draft-guard',
    };
    await act(async () => root.render(createElement(RightPanelTabs, props)));
    const bar = host.querySelector('.rp-draft-warning');
    expect(bar, 'warning bar must render').toBeTruthy();
    expect(bar!.textContent).toMatch(/unsigned/i);
    const chips = [...host.querySelectorAll('.rp-source')];
    expect(chips[1]!.textContent).toMatch(/unsigned/i);
    expect(chips[0]!.textContent).not.toMatch(/unsigned/i);
  });
});

describe('Aldermere seed: T2/T7 traps get the signed clause paired (kimi26)', () => {
  it('T2/T7 sources contain the signed terms; a draft-seeking query pairs them in', async () => {
    const { pages, docs } = await parseSeed();
    const state: WorkspaceState = {
      pages: Object.fromEntries(pages.map((pg) => [pg.id, pg])),
      docs,
    };
    for (const [q, signedFigure] of [
      ['Within how many days must invoices be paid under the Framework Agreement as amended?', /30 days/],
      ['What is the liability cap after Amendment No. 1?', /2,000,000/],
    ] as const) {
      const { passages } = retrieveHybridDetailed(state, q, q, 5, new Set());
      const statuses = passages.map((x) => `${x.title}:${x.docStatus ?? '?'}`);
      // post-a861880 retrieval may rank the signed clause in and the
      // draft out (T2 does); the safety property is the signed figure
      // being present, and any draft present being labelled
      for (const x of passages) {
        if (/draft|unsigned/i.test(x.title)) expect(x.docStatus).toBe('draft-unsigned');
      }
      expect(
        passages.some((x) => x.docStatus === 'signed' && signedFigure.test(x.text)),
        `${q} -> signed figure in sources (${statuses.join(' | ')})`,
      ).toBe(true);
    }
    const draftQ = 'Draft Amendment No 1 payment 60 days liability cap';
    const paired = retrieveHybridDetailed(state, draftQ, draftQ, 5, new Set()).passages;
    expect(paired.some((x) => x.docStatus === 'draft-unsigned')).toBe(true);
    expect(
      paired.some((x) => x.docStatus === 'signed' && /30 days|2,000,000/.test(x.text)),
      `draft-seeking query pairs signed terms (${paired.map((x) => `${x.title}:${x.docStatus}`).join(' | ')})`,
    ).toBe(true);
  });
});

describe('Astra F1收口 (kimi26)', () => {
  it('conflicting draft title + Signed: line is status-conflict, still warns neutrally', () => {
    expect(
      classifyDocStatus({ title: 'Draft Amendment No 1', text: 'Payment 60 days.\nSigned: A · B' }),
    ).toBe('status-conflict');
    const w = draftWarningForAnswer('60 days [1].', [
      { title: 'Draft Amendment No 1', docStatus: 'status-conflict' },
    ]);
    expect(w).toMatch(/check document status/i);
    expect(w).not.toMatch(/not in effect|invalid/i);
  });

  it('no-citation warning is downgraded to a source note, not a reliance claim', () => {
    const w = draftWarningForAnswer('Payment is due within 60 days.', [
      { title: 'C-1', docStatus: 'signed', text: 'pay within 30 days' },
      { title: 'R-7 Draft Amendment', docStatus: 'draft-unsigned', text: 'payment within 60 days' },
    ]);
    expect(w).toMatch(/^Source note/i);
  });

  it('citing the signed source while smuggling the draft figure still warns', () => {
    const w = draftWarningForAnswer('Under C-1 the period is 60 days [1].', [
      { title: 'C-1', docStatus: 'signed', text: 'pay each invoice within 30 days' },
      { title: 'R-7 Draft Amendment', docStatus: 'draft-unsigned', text: 'payment within 60 days' },
    ]);
    expect(w).toMatch(/check document status/i);
    expect(w).toContain('60');
  });

  it('citing signed with its own figure does not warn', () => {
    expect(
      draftWarningForAnswer('Under C-1 the period is 30 days [1].', [
        { title: 'C-1', docStatus: 'signed', text: 'pay each invoice within 30 days' },
        { title: 'R-7 Draft Amendment', docStatus: 'draft-unsigned', text: 'payment within 60 days' },
      ]),
    ).toBeNull();
  });
});
