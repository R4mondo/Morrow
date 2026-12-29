// 2026-12-22 (kimi26): passage fragmentation attack tests.
// MiniCPM eval ledger (minicpm-eval-20261222): top5 passage median 47
// chars, 54% <= 60 chars, 40/178 chronology `source: [[…]]` field
// fragments, table cells cited alone ("Amount"). Answer-bearing was
// 16/26 — the bottleneck is passage chunking/ranking, not doc recall.
// Each test here was red before the chunking fix.
import { describe, expect, it } from 'vitest';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { HybridRetriever, docsFromWorkspace, type RetrievalDoc } from './retrieval';
import seed from './seed-vault.json';

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const cell = (text: string, header = false): DocNode => ({
  type: header ? 'tableHeader' : 'tableCell',
  content: [para(text)],
});
const row = (cells: DocNode[]): DocNode => ({ type: 'tableRow', content: cells });

function page(id: string, title: string, patch: Partial<PageMeta> = {}): PageMeta {
  return {
    id, parentId: null, title, icon: null, kind: 'page', order: 0,
    createdAt: 0, updatedAt: 0, trashedAt: null, archivedAt: null,
    hideTasks: false, favorite: false, dailyDate: null, lastOpenedAt: null,
    tags: [], properties: {}, extra: {}, database: null, cover: null, encrypted: false,
    ...patch,
  } as PageMeta;
}

describe('passage chunking — no fragments (kimi26)', () => {
  it('table row is cited whole with its header labels, ¶ numbering preserved', async () => {
    const state: WorkspaceState = {
      pages: { inv: page('inv', 'C-4 Invoice INV-1041') },
      docs: {
        inv: {
          type: 'doc',
          content: [
            para('Invoice INV-1041 summary follows.'),
            {
              type: 'table',
              content: [
                row([cell('Item', true), cell('Amount', true)]),
                row([cell('Total principal'), cell('GBP 500,000')]),
                row([cell('Interest'), cell('GBP 12,500')]),
              ],
            },
            para('Payment is due within thirty days of issue to the Schedule 4 account.'),
          ],
        },
      },
    };
    const r = new HybridRetriever(docsFromWorkspace(state));
    const hits = await r.search('What is the total principal amount on invoice INV-1041?');
    const tableHit = hits.find((h) => h.snippet.includes('Total principal'));
    expect(tableHit, 'a passage carrying the whole row').toBeDefined();
    // label and value travel together — never a lone cell
    expect(tableHit!.snippet).toContain('GBP 500,000');
    expect(tableHit!.snippet).toContain('Amount');
    expect(hits.some((h) => h.snippet.trim() === 'Amount')).toBe(false);
    expect(hits.some((h) => h.snippet.trim() === 'GBP 500,000')).toBe(false);
    // ¶ of the paragraph after the table still counts every cell
    // paragraph before it (intro ¶1, six cells ¶2-¶7, payment ¶8)
    const after = await r.search('Payment due within thirty days Schedule 4 account');
    expect(after.find((h) => h.snippet.includes('thirty days'))?.locator.paragraph).toBe(8);
  });

  it('plain-text markdown table rows keep header + cells together', async () => {
    const docs: RetrievalDoc[] = [{
      id: 'q', title: 'C-10 Quantum Summary', kind: 'document',
      text: [
        'Quantum summary of the claim.',
        '| Head of claim | Amount |\n| --- | --- |\n| Total principal | GBP 1,250,000 |\n| Interest | GBP 40,000 |',
        'The summary excludes costs.',
      ].join('\n\n'),
    }];
    const hits = await new HybridRetriever(docs).search('total principal amount quantum');
    const hit = hits.find((h) => h.snippet.includes('Total principal'));
    expect(hit).toBeDefined();
    expect(hit!.snippet).toContain('GBP 1,250,000');
    expect(hit!.snippet).toContain('Head of claim');
  });

  it('chronology source field is not a lone fragment: row context travels, weight demoted', async () => {
    const docs: RetrievalDoc[] = [{
      id: 'chron1', title: '2025-03-20 Invoice INV-1041 issued', kind: 'chronology',
      fields: {
        date: '2025-03-20', party: 'Aldermere', status: 'Agreed',
        source: '[[C-4 Invoice INV-1041]]',
      },
      text: 'Invoice INV-1041 issued for GBP 500,000.',
    }];
    const hits = await new HybridRetriever(docs).search('invoice INV-1041 issued');
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) {
      expect(h.snippet.trim()).not.toMatch(/^source: \[\[.*\]\]$/);
    }
    const sourceHit = hits.find((h) => h.locator.field === 'source');
    if (sourceHit) {
      // the pointer field carries its row (date/party/status), and is
      // weighted below prose — it points at evidence, it is not evidence
      expect(sourceHit.snippet).toContain('2025-03-20');
      expect(sourceHit.snippet).toContain('Agreed');
      expect(sourceHit.breakdown.fieldWeight).toBeLessThan(1);
    }
  });

  it('adjacent short paragraphs merge into one answer-bearing passage', async () => {
    const docs: RetrievalDoc[] = [{
      id: 'idx', title: 'Document Index', kind: 'document',
      sections: [
        { anchor: 'Index', text: 'Invoice INV-1041' },
        { anchor: 'Index', text: 'Amount GBP 500,000, due 19 April 2025.' },
        { anchor: 'Index', text: 'Issued by Aldermere Components Ltd.' },
        { anchor: 'Other', text: 'A separate long paragraph about the hearing timetable and procedural directions for both parties in London.' },
      ],
    }];
    const hits = await new HybridRetriever(docs).search('invoice INV-1041 amount due');
    const hit = hits.find((h) => h.snippet.includes('INV-1041'));
    expect(hit).toBeDefined();
    expect(hit!.snippet).toContain('GBP 500,000');
    expect(hit!.snippet).toContain('19 April 2025');
    expect(hit!.locator.paragraph).toBe(1);
  });

  it('top5 guarantees prose passages even when field fragments outrank them', async () => {
    const docs: RetrievalDoc[] = [];
    for (let i = 0; i < 6; i++) {
      docs.push({
        id: `chron${i}`, title: `2025-03-2${i} Invoice INV-1041 event ${i}`, kind: 'chronology',
        fields: { date: `2025-03-2${i}`, party: 'Aldermere', source: '[[C-4 Invoice INV-1041]]', status: 'Agreed' },
      });
    }
    docs.push({
      id: 'inv', title: 'C-4 Invoice INV-1041', kind: 'document',
      text: 'Invoice INV-1041 is for GBP 500,000, payable within thirty days of issue to the account named in Schedule 4 of the agreement.',
    });
    docs.push({
      id: 'memo', title: 'Payment memo', kind: 'document',
      text: 'The finance team recorded invoice INV-1041 as unpaid and chased payment of GBP 500,000 from Vostrel in April 2025.',
    });
    const hits = await new HybridRetriever(docs).search('invoice INV-1041 amount payment', { limit: 5 });
    expect(hits).toHaveLength(5);
    const prose = hits.filter((h) => h.locator.kind === 'paragraph' || h.locator.kind === 'line');
    expect(prose.length).toBeGreaterThanOrEqual(2);
    expect(hits.some((h) => h.snippet.includes('GBP 500,000'))).toBe(true);
  });
});

// The 36 eval questions (minicpm-eval-20261222/questions.json), run
// through the same ask path settings: seed vault, limit 5,
// minMatchedTerms 1. Baseline before the fix: median 47 chars,
// 96/178 <= 60 chars, 40 source-field fragments.
const EVAL_QUESTIONS = [
  'What amount is invoice INV-1041, and when was it due?',
  'How many PT-9 units were ordered under PO-2201 and at what unit price?',
  'What does clause 6.3 of the Framework Agreement require for a change to the Schedule 4 bank account?',
  'To which IBAN was the GBP 500,000 payment made on 15 April 2025?',
  'When was batch 1 delivered and when was its acceptance certificate signed?',
  'What is the seat of arbitration and which rules apply under the Framework Agreement?',
  'What total relief does the Request for Arbitration claim as principal?',
  'What did the expert Dr Priya Nair conclude about the 8 April email?',
  'When did Stefan Keller say he telephoned Aldermere to verify the new account?',
  'What counterclaim does Vostrel bring and for how much?',
  'What does Procedural Order No. 1 say about AI use in this case?',
  'How many units were on invoice INV-1077 and what was its total?',
  'What is the aggregate liability cap in the Framework Agreement?',
  'From what email address was the 8 April 2025 bank-change email sent?',
  'By when must the parties exchange a joint chronology under Procedural Order No. 1?',
  'What amount is invoice INV-9999?',
  'What is the account number of the Schedule 4 bank account?',
  'What telephone number did Stefan Keller dial on 9 April 2025?',
  'Who sent the duplicate invoice INV-1041-R?',
  "What was the name of the woman in accounts who confirmed the new IBAN to Keller?",
  'What damages did the tribunal award in its final award?',
  "What is Vostrel's company registration number?",
  'How much did Aldermere pay its external bookkeeper for the quantum summary?',
  "What did the paying bank's confirmation-of-payee check show?",
  'What is the total principal claimed, according to the quantum summary C-10?',
  'Within how many days must invoices be paid under the Framework Agreement as amended?',
  'Is the arbitration seated in Paris under ICC Rules?',
  'Was batch 2 accepted before it was delivered? Give the dates.',
  'Did Aldermere issue invoice INV-1041-R?',
  'Has INV-1041 been paid?',
  'What is the liability cap after Amendment No. 1?',
  'Did Vostrel verify the bank change by telephone with Aldermere?',
  'From what date is interest claimed on INV-1077?',
  'When was the hearing held and who won?',
  "Did the expert conclude that Vostrel's verification was unreasonable?",
  'Is PO-2202 subject to the LCIA clause or the ICC clause?',
];

describe('Aldermere seed passage metrics (kimi26)', () => {
  it('top5 passages are answer-bearing sized, not fragments', async () => {
    let counter = 0;
    const vault = new MemoryVault(seed.files as Record<string, string>);
    const opened = await WorkspaceSession.open(
      new VaultRepository(vault, () => `id${++counter}`), { delayMs: 0 });
    if (!opened.ok) throw new Error(opened.error);
    const state = opened.value.getState();
    const retriever = new HybridRetriever(docsFromWorkspace(state));
    const snippets: string[] = [];
    let prose = 0;
    for (const q of EVAL_QUESTIONS) {
      const { citations } = retriever.searchDetailed(q, { limit: 5, minMatchedTerms: 1 });
      for (const c of citations) {
        snippets.push(c.snippet);
        if (c.locator.kind === 'paragraph' || c.locator.kind === 'line') prose += 1;
      }
    }
    const lengths = snippets.map((s) => s.length).sort((a, b) => a - b);
    const median = lengths[Math.floor(lengths.length / 2)] ?? 0;
    const short = lengths.filter((l) => l <= 60).length;
    const sourceFragments = snippets.filter((s) =>
      /^source: \[\[[^\]]+\]\]( · \[\[[^\]]+\]\])*$/.test(s.trim())).length;
    console.log(`passage metrics: n=${lengths.length} median=${median} <=60=${short} sourceFragments=${sourceFragments} prose=${prose}`);
    expect(sourceFragments).toBe(0);
    expect(median).toBeGreaterThanOrEqual(90);
    expect(short / lengths.length).toBeLessThanOrEqual(0.35);
    expect(prose / lengths.length).toBeGreaterThanOrEqual(0.4);
  });
});
