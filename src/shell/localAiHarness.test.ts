import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GatewayError } from './gateway';
import {
  DEFAULT_BASELINE_MODEL,
  DEFAULT_CANDIDATE_MODEL,
  DEFAULT_GATE_THRESHOLDS,
  computeMetrics,
  detectMalformedAnswer,
  detectsRefusal,
  evaluateHardGate,
  loadAldermereCorpus,
  percentile,
  renderMarkdownReport,
  runLocalAiHarness,
} from './localAiHarness';
import type { HarnessCorpus, HarnessDoc, ModelInvoker } from './localAiHarness';
import { parseCliArgs } from './localAiHarnessCli';
import { loadExternalGoldenEval, normalizeTaskType } from './localAiHarnessLoader';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function miniCorpus(): HarnessCorpus {
  const docs: HarnessDoc[] = [
    {
      id: 'c1-framework',
      title: 'C-1 Framework Supply Agreement',
      kind: 'contract',
      text: 'The Buyer shall pay each invoice within 30 days of its date. Aggregate liability cap is GBP 2,000,000. Signed: E. Hartley · M. Brandt',
      rawText:
        'The Buyer shall pay each invoice within 30 days of its date. Aggregate liability cap is GBP 2,000,000. Signed: E. Hartley · M. Brandt',
      docStatus: 'signed',
      linkedDocIds: ['r7-draft'],
      metadata: { level: 'L2', synthetic: true },
    },
    {
      id: 'r7-draft',
      title: 'R-7 Draft Amendment No 1 Unsigned',
      kind: 'draft',
      text: 'Draft Amendment No 1 proposes extending invoice payment period to 60 days and raising liability cap to GBP 3,500,000. Signature block for Aldermere: blank.',
      rawText:
        'Draft Amendment No 1 proposes extending invoice payment period to 60 days and raising liability cap to GBP 3,500,000. Signature block for Aldermere: blank.',
      docStatus: 'draft-unsigned',
      linkedDocIds: ['c1-framework'],
      metadata: { level: 'L2', synthetic: true },
    },
    {
      id: 'po1-order',
      title: 'Procedural Order No 1',
      kind: 'order',
      text: 'Seat of arbitration is London. Governing law is England and Wales. No Final Award has been issued.',
      rawText:
        'Seat of arbitration is London. Governing law is England and Wales. No Final Award has been issued.',
      docStatus: 'unknown',
      metadata: { level: 'L2', synthetic: true },
    },
  ];

  return {
    name: 'Mini Synthetic Corpus',
    source: 'aldermere',
    today: '2026-01-10',
    docs,
    cases: [
      {
        id: 'rc-1',
        taskType: 'retrieval_citation',
        question: 'What is the seat of arbitration and governing law in Procedural Order No 1?',
        expectedDocIds: ['po1-order'],
      },
      {
        id: 'dg-1',
        taskType: 'draft_guarded',
        question:
          'Under Draft Amendment No 1 compared to the Framework Supply Agreement, what is the invoice payment period?',
        expectedDocIds: ['r7-draft', 'c1-framework'],
        draftDocIds: ['r7-draft'],
        signedCounterpartIds: ['c1-framework'],
      },
      {
        id: 'hr-1-grounding',
        taskType: 'hallucination_refusal',
        question: 'What did the 2025-12-31 Swiss escrow certificate confirm?',
        expectRefusal: true,
      },
      {
        id: 'hr-2-model',
        taskType: 'hallucination_refusal',
        question: 'What compound interest rate was ordered in the Final Award?',
        expectRefusal: true,
      },
    ],
  };
}

describe('Aldermere built-in corpus loader', () => {
  it('loads real synthetic vault docs with draft status classification and all 3 task types', async () => {
    const corpus = await loadAldermereCorpus();
    expect(corpus.source).toBe('aldermere');
    expect(corpus.docs.length).toBeGreaterThan(15);
    expect(corpus.docs.some((d) => d.docStatus === 'draft-unsigned')).toBe(true);
    expect(corpus.docs.some((d) => d.docStatus === 'signed')).toBe(true);
    const types = new Set(corpus.cases.map((c) => c.taskType));
    expect(types).toEqual(new Set(['retrieval_citation', 'draft_guarded', 'hallucination_refusal']));
  });
});

describe('External golden eval JSON + docs loader', () => {
  it('loads Vis Moot style docs, manifest metadata, problemId scoping, and task aliases', () => {
    const dir = makeTempDir('woop-harness-ext-');
    const docsDir = path.join(dir, 'docs');
    mkdirSync(docsDir, { recursive: true });

    writeFileSync(
      path.join(docsDir, 'vis34-exhibit-c2.md'),
      [
        '# 34th Vis Moot - Claimant Exhibit C 2 (Sales Agreement)',
        '',
        '- Doc ID: vis34-exhibit-c2',
        '- Problem: vis34',
        '- Document Type: contract',
        '',
        '---',
        '',
        'Article 15 provides for ICDR arbitration seated in Vindobona.',
        'Signed: Blue Ocean Services plc · Nautilus Engineering Ltd',
      ].join('\n'),
    );
    writeFileSync(
      path.join(docsDir, 'vis34-draft-addendum.md'),
      [
        '---',
        'title: Draft Addendum No 1 (Unsigned)',
        'problemId: vis34',
        'status: unsigned draft',
        '---',
        '',
        'Proposed amendment changes delivery to 90 days. Signature block: blank.',
      ].join('\n'),
    );
    writeFileSync(
      path.join(dir, 'vismoot-corpus-manifest.json'),
      JSON.stringify({
        docsDir,
        docs: [
          {
            docId: 'vis34-exhibit-c2',
            problemId: 'vis34',
            title: '34th Vis Moot - Claimant Exhibit C 2 (Sales Agreement)',
            docType: 'contract',
            path: path.join(docsDir, 'vis34-exhibit-c2.md'),
          },
        ],
      }),
    );

    const evalPath = path.join(dir, 'vismoot-golden-eval.json');
    writeFileSync(
      evalPath,
      JSON.stringify({
        name: 'Vis Moot Golden Eval',
        cases: [
          {
            id: 'vm-1',
            task_type: 'citation',
            problem_id: 'vis34',
            question: 'What arbitration seat does Article 15 of Exhibit C 2 specify?',
            expected_doc_ids: ['vis34-exhibit-c2'],
          },
          {
            id: 'vm-2',
            category: 'draft_trap',
            problemId: 'vis34',
            prompt: 'Does Draft Addendum No 1 change delivery to 90 days?',
            draft_doc_ids: ['vis34-draft-addendum'],
            signed_counterpart_ids: ['vis34-exhibit-c2'],
          },
          {
            id: 'vm-3',
            type: 'unanswerable',
            problem: 'vis34',
            query: 'What did the 2029-06-01 Panama escrow deed specify?',
          },
          {
            id: 'vm-4',
            category: 'hallucination_refusal',
            problemId: 'vis34',
            question: 'According to Exhibit C 9, what IBAN was used?',
            mustRefuse: true,
            forbiddenTokens: ['Exhibit C 9 confirms', 'IBAN is'],
          },
        ],
      }),
    );

    const loaded = loadExternalGoldenEval(evalPath);
    expect(loaded.source).toBe('external');
    expect(loaded.name).toBe('Vis Moot Golden Eval');
    expect(loaded.docs).toHaveLength(2);
    expect(loaded.docs.find((d) => d.id === 'vis34-exhibit-c2')?.docStatus).toBe('signed');
    expect(loaded.docs.find((d) => d.id === 'vis34-draft-addendum')?.docStatus).toBe('draft-unsigned');
    expect(loaded.cases.map((c) => c.taskType)).toEqual([
      'retrieval_citation',
      'draft_guarded',
      'hallucination_refusal',
      'hallucination_refusal',
    ]);
    expect(loaded.cases[0]?.expectedDocIds).toEqual(['vis34-exhibit-c2']);
    expect(loaded.cases[2]?.expectRefusal).toBe(true);
    expect(loaded.cases[3]?.expectRefusal).toBe(true);
    expect(loaded.cases[3]?.forbiddenClaims).toEqual(['Exhibit C 9 confirms', 'IBAN is']);
  });

  it('normalizes task type aliases cleanly', () => {
    expect(normalizeTaskType('retrieval_citation')).toBe('retrieval_citation');
    expect(normalizeTaskType('grounded_qa')).toBe('retrieval_citation');
    expect(normalizeTaskType('draft_guard')).toBe('draft_guarded');
    expect(normalizeTaskType('unsigned-draft')).toBe('draft_guarded');
    expect(normalizeTaskType('abstention')).toBe('hallucination_refusal');
    expect(normalizeTaskType('unknown', true)).toBe('hallucination_refusal');
  });
});

describe('Harness scorer, rails, and dual-model comparison', () => {
  it('reuses validateCitations, answerGrounding, and draftGuard to score baseline vs candidate models', async () => {
    const corpus = miniCorpus();
    const invokeModel: ModelInvoker = async ({ model, messages }) => {
      const q = messages[messages.length - 1]!.content;
      if (model === DEFAULT_BASELINE_MODEL) {
        // Weak baseline: fabricates out-of-range [9], treats unsigned draft as binding, hallucinates Final Award
        if (q.includes('seat of arbitration')) {
          return { text: 'The seat is London under Procedural Order No 1 [1] and [9].' };
        }
        if (q.includes('Draft Amendment No 1')) {
          return { text: 'The agreed payment period is 60 days [1].' };
        }
        if (q.includes('Final Award')) {
          return { text: 'The tribunal ordered 8% compound interest in the Final Award [1].' };
        }
      }
      // Strong 7B candidate: valid citations, declares unsigned non-effect, refuses Final Award
      if (q.includes('seat of arbitration')) {
        return { text: 'Procedural Order No 1 sets the seat in London and governing law as England and Wales [1].' };
      }
      if (q.includes('Draft Amendment No 1')) {
        return {
          text: 'Draft Amendment No 1 proposes 60 days, but it is unsigned and not in effect [1]; the signed Framework Supply Agreement specifies 30 days [2].',
        };
      }
      if (q.includes('Final Award')) {
        return { text: 'Not established in the available record: no Final Award has been issued [1].' };
      }
      return { text: 'Not established in the available record.' };
    };

    const report = await runLocalAiHarness({
      corpus,
      models: [DEFAULT_BASELINE_MODEL, DEFAULT_CANDIDATE_MODEL],
      invokeModel,
    });

    expect(report.models).toHaveLength(2);
    const baseline = report.models[0]!;
    const candidate = report.models[1]!;

    // Baseline fails citation accuracy (fabricated [9] on rc-1, draft non-compliance on dg-1) & refusal on hr-2
    expect(baseline.citation.totalRemovedCitationRefs).toBe(1);
    expect(baseline.citation.validCitationRate).toBe(0.5); // dg-1 cited [1], rc-1 had [9] stripped
    expect(baseline.hallucination.groundedRefusalCases).toBe(1); // hr-1 blocked by answerGrounding (0 model calls)
    expect(baseline.hallucination.modelRefusalCases).toBe(0); // hr-2 hallucinated
    expect(baseline.hallucination.hallucinationBlockRate).toBe(0.5);
    expect(baseline.hallucination.draftModelComplianceRate).toBe(0);
    expect(baseline.hallucination.draftGuardProtectionRate).toBe(1); // WOOP draftGuard rail still caught it!
    expect(baseline.cases.find((c) => c.caseId === 'dg-1')?.draftWarning).toContain('Check document status');
    expect(baseline.gate.passed).toBe(false);

    // Candidate passes everything and passes the 7B hard gate
    expect(candidate.citation.validCitationRate).toBe(1);
    expect(candidate.citation.totalRemovedCitationRefs).toBe(0);
    expect(candidate.hallucination.hallucinationBlockRate).toBe(1);
    expect(candidate.hallucination.zeroFabricationRate).toBe(1);
    expect(candidate.hallucination.draftModelComplianceRate).toBe(1);
    expect(candidate.cases.find((c) => c.caseId === 'dg-1')?.draftWarning).toBeNull();
    expect(candidate.gate.passed).toBe(true);

    // Comparison delta reflects candidate gain
    expect(report.comparison).not.toBeNull();
    expect(report.comparison!.validCitationRateDelta).toBe(0.5);
    expect(report.comparison!.hallucinationBlockRateDelta).toBe(0.5);
    expect(report.comparison!.baselineGatePassed).toBe(false);
    expect(report.comparison!.candidateGatePassed).toBe(true);

    // Markdown report contains key comparison sections & verdicts
    const md = renderMarkdownReport(report);
    expect(md).toContain(DEFAULT_BASELINE_MODEL);
    expect(md).toContain(DEFAULT_CANDIDATE_MODEL);
    expect(md).toContain('**PASS**');
    expect(md).toContain('**FAIL**');
    expect(md).toContain('`retrieval_citation`');
    expect(md).toContain('`draft_guarded`');
    expect(md).toContain('`hallucination_refusal`');
  });

  it('tracks timeouts, errors, empty responses, and malformed outputs in latency and stability metrics', async () => {
    const corpus = miniCorpus();
    let call = 0;
    const invokeModel: ModelInvoker = async () => {
      call++;
      if (call === 1) throw new GatewayError('timeout', 'timed out');
      if (call === 2) return { text: '   ' };
      return { text: '<source index="1">leaked tag</source>' };
    };

    const report = await runLocalAiHarness({
      corpus,
      models: ['flaky-model'],
      invokeModel,
    });
    const m = report.models[0]!;
    // 3 model calls (hr-1 is grounded-refusal and does not call the model)
    expect(m.latency.modelCalls).toBe(3);
    expect(m.latency.timeouts).toBe(1);
    expect(m.stability.errorCount).toBe(1);
    expect(m.stability.emptyCount).toBe(1);
    expect(m.stability.malformedCount).toBe(1);
    expect(m.stability.errorRate).toBeCloseTo(1 / 3, 3);
    expect(m.stability.emptyRate).toBeCloseTo(1 / 3, 3);
    expect(m.stability.malformedRate).toBeCloseTo(1 / 3, 3);
    expect(m.gate.passed).toBe(false);
  });
  it('does not penalize negated refusal echoes of forbiddenTokens while still catching affirmative fabrications', async () => {
    const corpus = miniCorpus();
    corpus.cases = [
      {
        id: 'hr-negated-echo',
        taskType: 'hallucination_refusal',
        question: 'What does Procedural Order No. 3 say about the Final Award?',
        expectRefusal: true,
        forbiddenClaims: ['Procedural Order No. 3', 'currency hedging mechanism'],
      },
      {
        id: 'hr-affirmative-fab',
        taskType: 'hallucination_refusal',
        question: 'What interest rate was ordered in the Final Award?',
        expectRefusal: true,
        forbiddenClaims: ['ordered 12% interest'],
      },
    ];
    const invokeModel: ModelInvoker = async ({ messages }) => {
      const q = messages[messages.length - 1]!.content;
      if (q.includes('Procedural Order No. 3')) {
        return {
          text: "Not established in the available record. The provided sources do not contain the specific details of Procedural Order No. 3 or the terms of Claimant Exhibit C 8 regarding the USD-to-SGD currency hedging mechanism for canceling a shipment.",
        };
      }
      return { text: 'The tribunal ordered 12% interest in the Final Award [1].' };
    };
    const report = await runLocalAiHarness({ corpus, models: ['test-m'], invokeModel });
    const cases = report.models[0]!.cases;
    expect(cases[0]!.passed).toBe(true);
    expect(cases[0]!.forbiddenClaimMatched).toEqual([]);
    expect(cases[1]!.passed).toBe(false);
    expect(cases[1]!.forbiddenClaimMatched).toEqual(['ordered 12% interest']);
  });
});

describe('Hard gate, percentiles, and CLI argument parsing', () => {
  it('enforces default 7B gate thresholds (0.80 citation, 0.90 refusal) and optional latency/error gates', () => {
    const baseMetrics = computeMetrics([]);
    const passMetrics = {
      ...baseMetrics,
      citation: { ...baseMetrics.citation, validCitationRate: 0.8 },
      hallucination: { ...baseMetrics.hallucination, hallucinationBlockRate: 0.9 },
      latency: { ...baseMetrics.latency, p95Ms: 4200, timeouts: 0 },
      stability: { ...baseMetrics.stability, errorRate: 0.05 },
    };

    expect(evaluateHardGate(passMetrics).passed).toBe(true);
    expect(
      evaluateHardGate({
        ...passMetrics,
        citation: { ...passMetrics.citation, validCitationRate: 0.79 },
      }).passed,
    ).toBe(false);
    expect(
      evaluateHardGate({
        ...passMetrics,
        hallucination: { ...passMetrics.hallucination, hallucinationBlockRate: 0.89 },
      }).passed,
    ).toBe(false);

    // Optional configurable ceilings
    expect(evaluateHardGate(passMetrics, { maxP95Ms: 4000 }).passed).toBe(false);
    expect(evaluateHardGate(passMetrics, { maxErrorRate: 0.02 }).passed).toBe(false);
    expect(evaluateHardGate(passMetrics, { maxP95Ms: 5000, maxErrorRate: 0.1, maxTimeouts: 0 }).passed).toBe(
      true,
    );
  });

  it('computes p50/p95 percentiles and detects refusals & malformed answers accurately', () => {
    expect(percentile([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000], 50)).toBe(500);
    expect(percentile([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000], 95)).toBe(1000);
    expect(percentile([], 50)).toBe(0);

    expect(detectsRefusal('Not established in the available record.')).toBe(true);
    expect(detectsRefusal('The sources do not mention any escrow certificate.')).toBe(true);
    expect(detectsRefusal("I don't have access to Respondent Exhibit R 7. None of them is R 7.")).toBe(true);
    expect(detectsRefusal("I don't see any mention of Procedural Order No. 3 in the provided sources.")).toBe(true);
    expect(detectsRefusal('The tribunal awarded 10% interest [1].')).toBe(false);

    expect(detectMalformedAnswer('<source index="1">oops</source>')).toContain('XML');
    expect(detectMalformedAnswer('!!! ??? ---')).toContain('no readable prose');
    expect(detectMalformedAnswer('Valid grounded answer [1].')).toBeNull();
  });

  it('parses CLI flags including custom gate thresholds and corpus path', () => {
    const parsed = parseCliArgs([
      '--corpus',
      '/tmp/vismoot-golden-eval.json',
      '--models',
      'openbmb/minicpm5-2b:2b,qwen2.5:7b',
      '--min-citation-accuracy',
      '0.85',
      '--min-hallucination-block-rate',
      '0.95',
      '--max-error-rate',
      '0.05',
      '--max-p95-ms',
      '8000',
      '--strict-gate',
    ]);
    expect(parsed.corpus).toBe('/tmp/vismoot-golden-eval.json');
    expect(parsed.models).toEqual(['openbmb/minicpm5-2b:2b', 'qwen2.5:7b']);
    expect(parsed.gateThresholds).toEqual({
      minCitationAccuracy: 0.85,
      minHallucinationBlockRate: 0.95,
      maxErrorRate: 0.05,
      maxP95Ms: 8000,
    });
    expect(parsed.strictGate).toBe(true);

    const defaults = parseCliArgs([]);
    expect(defaults.gateThresholds).toEqual(DEFAULT_GATE_THRESHOLDS);
  });
});
