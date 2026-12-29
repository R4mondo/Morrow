// M1 lane ⑤ acceptance: hybrid retrieval over a small synthetic corpus.
// Exact account/date/amount/exhibit matching must beat generic keyword
// hits, citations must resolve to a paragraph/line/field in the
// original, and a question the record cannot answer must come back
// "Not established in the available record" — never dressed-up hits.
import { describe, expect, it } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import {
  HybridRetriever,
  NOT_ESTABLISHED,
  answerGrounding,
  docsFromWorkspace,
  extractEntities,
  tokenize,
  type RetrievalDoc,
} from './retrieval';

const DOCS: RetrievalDoc[] = [
  {
    id: 'c03',
    title: 'C-03 Email — revised payment instructions',
    kind: 'document',
    text: [
      'From: accounts@vostrel.example\nTo: Miriam Hart\nDate: 14 February 2025',
      'Please remit future payments to our new bank account 4021 7788 9034 2210 with immediate effect. The previous account should no longer be used.',
      'This change was first communicated to Miriam Hart in this email.',
    ].join('\n\n'),
  },
  {
    id: 'c07',
    title: 'C-07 Invoice 118',
    kind: 'document',
    text: 'Invoice 118 for GBP 1,250,000 is payable to bank account 7710 2204 8819 3302 within thirty days of issue.',
  },
  {
    id: 'c12',
    title: 'C-12 Witness statement of Miriam Hart',
    kind: 'document',
    sections: [
      { anchor: 'Payment process', text: 'I received revised payment instructions in February 2025 and forwarded them to the finance team without checking the beneficiary.' },
      { anchor: 'Verification', text: 'No one telephoned Vostrel Automation GmbH to verify the change of bank details before payment was released.' },
    ],
  },
  {
    id: 'chron1',
    title: '2025-02-14 Revised payment instructions received',
    kind: 'chronology',
    fields: {
      date: '2025-02-14',
      party: 'Miriam Hart',
      amount: '£1250000',
      source: '[[C-03 Email — revised payment instructions]]',
      status: 'Disputed',
    },
    text: 'Revised payment instructions received by email.',
  },
  {
    id: 'zh1',
    title: '付款记录说明',
    kind: 'document',
    text: '财务部门于2025年2月20日向新账户付款，金额为125万元。此前从未使用过该收款账户。',
  },
  {
    id: 'proc',
    title: 'Procedural Order No 2',
    kind: 'document',
    text: 'The hearing is listed in London. Each party shall file its skeleton argument fourteen days before the hearing.',
  },
];

const retriever = () => new HybridRetriever(DOCS);

describe('tokenize / extractEntities', () => {
  it('tokenises Chinese as bigrams and keeps exhibit codes findable', () => {
    expect(tokenize('收款账户变更')).toContain('账户');
    expect(tokenize('收款账户变更')).toContain('变更');
    expect(tokenize('see C-03')).toContain('c3');
    expect(tokenize('The bank account')).toEqual(['bank', 'account']);
  });

  it('normalises dates, amounts and exhibits across formats', () => {
    const values = extractEntities('On 14 Feb 2025, GBP 1,250,000 under Exhibit C-3').map(
      (e) => `${e.kind}:${e.value}`,
    );
    expect(values).toContain('date:2025-02-14');
    expect(values).toContain('amount:GBP:1250000');
    expect(values).toContain('exhibit:C3');
    expect(extractEntities('2025年2月14日')[0]?.value).toBe('2025-02-14');
    expect(extractEntities('14/02/2025')[0]?.value).toBe('2025-02-14');
    expect(extractEntities('金额125万元')[0]?.value).toBe('CNY:1250000');
  });
});

describe('HybridRetriever exact matching', () => {
  it('exact account number ranks its document first with a citable locator', async () => {
    const hits = await retriever().search('Which document mentions bank account 4021 7788 9034 2210?');
    expect(hits[0]?.docId).toBe('c03');
    expect(hits[0]?.matchedEntities).toContain('account:4021778890342210');
    expect(hits[0]?.snippet).toContain('4021 7788 9034 2210');
    expect(hits[0]?.locator.kind).toBe('paragraph');
    expect(hits[0]?.locator.paragraph).toBe(2);
    expect(hits[0]?.breakdown.entity).toBeGreaterThan(0);
  });

  it('date asked in words matches the ISO chronology field, weighted over prose', async () => {
    const hits = await retriever().search('What happened on 14 February 2025?');
    expect(hits[0]?.docId).toBe('chron1');
    expect(hits[0]?.matchedEntities).toContain('date:2025-02-14');
    expect(hits[0]?.locator).toEqual({ kind: 'field', field: 'date' });
    expect(hits[0]?.breakdown.fieldWeight).toBeGreaterThan(1);
  });

  it('amount in another format matches, and exhibit C3 finds C-03', async () => {
    const byAmount = await retriever().search('Where is £1250000 recorded?');
    expect(byAmount.map((h) => h.docId)).toContain('c07');
    expect(byAmount[0]?.matchedEntities).toContain('amount:GBP:1250000');

    const byExhibit = await retriever().search('What does C3 say about payment?');
    expect(byExhibit[0]?.docId).toBe('c03');
    expect(byExhibit[0]?.matchedEntities).toContain('exhibit:C3');
  });

  it('person name and quoted wording match exactly', async () => {
    const hits = await retriever().search('Did Miriam Hart verify the "change of bank details"?');
    expect(hits[0]?.docId).toBe('c12');
    expect(hits[0]?.matchedEntities).toContain('name:miriam hart');
    expect(hits[0]?.matchedEntities).toContain('phrase:change of bank details');
    expect(hits[0]?.locator.anchor).toBe('Verification');
  });

  it('Chinese question retrieves the Chinese record and expands to English sources', async () => {
    const hits = await retriever().search('收款账户是什么时候变更的？');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map((h) => h.docId)).toContain('zh1');
    // synonym expansion （账户 -> bank account/beneficiary) reaches C-03 too
    expect(hits.map((h) => h.docId)).toContain('c03');
  });

  it('title match outweighs a passing body mention', async () => {
    const r = new HybridRetriever([
      { id: 'body', title: 'Correspondence bundle', text: 'A long bundle that mentions the hearing once among many other procedural matters and directions.' },
      { id: 'titled', title: 'Hearing timetable', text: 'Directions for the parties.' },
    ]);
    const hits = await r.search('hearing');
    expect(hits[0]?.docId).toBe('titled');
    expect(hits[0]?.breakdown.title).toBeGreaterThan(0);
  });

  it('email header lines cite by line number', async () => {
    const hits = await retriever().search('accounts@vostrel.example sender');
    const header = hits.find((h) => h.docId === 'c03');
    expect(header?.locator.kind).toBe('line');
    expect(header?.locator.line).toBe(1);
  });
});

describe('answerGrounding — no basis, no answer', () => {
  it('unanswerable question returns no hits and Not established', async () => {
    const question = 'Was a satellite launch licence ever granted to either party?';
    const hits = await retriever().search(question);
    expect(hits).toEqual([]);
    const grounding = answerGrounding(question, hits);
    expect(grounding.notEstablished).toBe(true);
    expect(grounding.reason).toBe('no-results');
    expect(grounding.message).toBe(NOT_ESTABLISHED);
  });

  it('generic hits do not establish a different account number', async () => {
    const question = 'Was payment made to bank account 9999 8888 7777 6666?';
    const hits = await retriever().search(question);
    expect(hits.length).toBeGreaterThan(0); // bank/payment prose matches…
    const grounding = answerGrounding(question, hits);
    expect(grounding.notEstablished).toBe(true); // …but that account is nowhere
    expect(grounding.reason).toBe('unmatched-entity');
    expect(grounding.missingEntities).toContain('account:9999888877776666');
    expect(grounding.message).toBe('Not established in the available record.');
  });

  it('matched exact entities ground the answer', async () => {
    const question = 'What happened on 14 February 2025?';
    const grounding = answerGrounding(question, await retriever().search(question));
    expect(grounding.notEstablished).toBe(false);
    expect(grounding.reason).toBe('grounded');
    expect(grounding.citations.length).toBeGreaterThan(0);
  });
});

describe('docsFromWorkspace adapter', () => {
  const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const page = (id: string, title: string, patch: Partial<PageMeta> = {}): PageMeta =>
    ({
      id, parentId: null, title, icon: null, kind: 'page', order: 0,
      createdAt: 0, updatedAt: 0, trashedAt: null, archivedAt: null,
      hideTasks: false, favorite: false, dailyDate: null, lastOpenedAt: null,
      tags: [], properties: {}, extra: {}, database: null, cover: null, encrypted: false,
      ...patch,
    }) as PageMeta;

  it('chronology rows become structured docs; classification passes through', async () => {
    const state: WorkspaceState = {
      pages: {
        chron: page('chron', 'Chronology', { kind: 'database' }),
        row: page('row', '2025-02-14 Payment diverted', {
          parentId: 'chron',
          properties: { date: '2025-02-14', amount: 1250000, status: 'disputed' },
        }),
        mail: page('mail', 'C-03 Email'),
      },
      docs: {
        row: { type: 'doc', content: [para('Payment diverted to the new account.')] },
        mail: { type: 'doc', content: [{ type: 'heading', content: [{ type: 'text', text: 'Instructions' }] }, para('Use bank account 4021 7788 9034 2210.')] },
      },
    };
    const docs = docsFromWorkspace(state, (p) => ({ level: p.id === 'mail' ? 'L3' : 'L1', synthetic: true }));
    const row = docs.find((d) => d.id === 'row');
    expect(row?.kind).toBe('chronology');
    expect(row?.fields?.date).toBe('2025-02-14');

    const hits = await new HybridRetriever(docs).search('account 4021 7788 9034 2210');
    expect(hits[0]?.docId).toBe('mail');
    expect(hits[0]?.locator.anchor).toBe('Instructions');
    expect(hits[0]?.metadata).toMatchObject({ level: 'L3', synthetic: false }); // wave7: classify cannot forge synthetic
  });

  it('metadata always carries a level, even without a classify callback', () => {
    const state: WorkspaceState = {
      pages: {
        secret: page('secret', 'Settlement Note'),
        demo: page('demo', 'Demo Invoice', { extra: { synthetic: true } }),
        pub: page('pub', 'Order', { extra: { classification: 'L1' } }),
      },
      docs: {},
    };
    const docs = docsFromWorkspace(state);
    expect(docs.find((d) => d.id === 'secret')?.metadata).toMatchObject({ level: 'L3', synthetic: false });
    // W-03: synthetic flag inside a mixed (real) vault does not downgrade
    expect(docs.find((d) => d.id === 'demo')?.metadata).toMatchObject({ level: 'L3', synthetic: true });
    expect(docs.find((d) => d.id === 'pub')?.metadata).toMatchObject({ level: 'L1' });
    // a classify callback cannot blank the level out
    const blanked = docsFromWorkspace(state, () => ({ level: undefined }));
    expect(blanked.find((d) => d.id === 'secret')?.metadata?.level).toBe('L3');
  });
});

describe('wave4 amount regex bound', () => {
  it('long digit run without currency does not backtrack quadratically', () => {
    const started = Date.now();
    expect(extractEntities('9'.repeat(40_000))).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(extractEntities('GBP 1,250,000').some((e) => e.kind === 'amount')).toBe(true);
  });
});
