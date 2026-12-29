// CLI runner for WOOP Local AI Harness (v0).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ALL_TASK_TYPES,
  DEFAULT_BASELINE_MODEL,
  DEFAULT_CANDIDATE_MODEL,
  DEFAULT_GATE_THRESHOLDS,
  DEFAULT_HARNESS_ENDPOINT,
  DEFAULT_HARNESS_TIMEOUT_MS,
  loadAldermereCorpus,
  renderMarkdownReport,
  runLocalAiHarness,
} from './localAiHarness';
import type { GateThresholds, HarnessCorpus, HarnessTaskType } from './localAiHarness';
import { loadExternalGoldenEval } from './localAiHarnessLoader';

export interface ParsedCliArgs {
  corpus: string;
  docsDir?: string;
  models: string[];
  endpoint: string;
  timeoutMs: number;
  limit?: number;
  taskTypes?: HarnessTaskType[];
  gateThresholds: GateThresholds;
  outDir: string;
  outPrefix?: string;
  strictGate: boolean;
  gateTarget?: string;
  help: boolean;
}

const parseRate = (flag: string, raw: string): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`${flag} must be a number between 0 and 1 (got "${raw}").`);
  }
  return n;
};

const parsePositiveInt = (flag: string, raw: string): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${flag} must be a positive integer (got "${raw}").`);
  }
  return n;
};

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const args: ParsedCliArgs = {
    corpus: 'aldermere',
    models: [DEFAULT_BASELINE_MODEL, DEFAULT_CANDIDATE_MODEL],
    endpoint: process.env.VITE_WHOOP_OLLAMA_ENDPOINT || DEFAULT_HARNESS_ENDPOINT,
    timeoutMs: DEFAULT_HARNESS_TIMEOUT_MS,
    gateThresholds: { ...DEFAULT_GATE_THRESHOLDS },
    outDir: path.resolve('reports/local-ai-harness'),
    strictGate: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const next = () => {
      const val = argv[++i];
      if (val === undefined) throw new Error(`Missing value for ${token}`);
      return val;
    };
    switch (token) {
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--corpus':
        args.corpus = next();
        break;
      case '--docs-dir':
        args.docsDir = next();
        break;
      case '--models':
        args.models = next()
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
        if (!args.models.length) throw new Error('--models must contain at least one model name.');
        break;
      case '--endpoint':
        args.endpoint = next();
        break;
      case '--timeout-ms':
        args.timeoutMs = parsePositiveInt('--timeout-ms', next());
        break;
      case '--limit':
        args.limit = parsePositiveInt('--limit', next());
        break;
      case '--task-types': {
        const list = next()
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean) as HarnessTaskType[];
        for (const t of list) {
          if (!ALL_TASK_TYPES.includes(t)) {
            throw new Error(
              `Unknown task type "${t}". Expected one of: ${ALL_TASK_TYPES.join(', ')}`,
            );
          }
        }
        args.taskTypes = list;
        break;
      }
      case '--min-citation-accuracy':
        args.gateThresholds.minCitationAccuracy = parseRate('--min-citation-accuracy', next());
        break;
      case '--min-hallucination-block-rate':
        args.gateThresholds.minHallucinationBlockRate = parseRate(
          '--min-hallucination-block-rate',
          next(),
        );
        break;
      case '--max-error-rate':
        args.gateThresholds.maxErrorRate = parseRate('--max-error-rate', next());
        break;
      case '--max-p95-ms':
        args.gateThresholds.maxP95Ms = parsePositiveInt('--max-p95-ms', next());
        break;
      case '--max-timeouts': {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0) {
          throw new Error('--max-timeouts must be a non-negative integer.');
        }
        args.gateThresholds.maxTimeouts = n;
        break;
      }
      case '--out-dir':
        args.outDir = path.resolve(next());
        break;
      case '--out-prefix':
        args.outPrefix = next();
        break;
      case '--strict-gate':
        args.strictGate = true;
        break;
      case '--gate-target':
        args.gateTarget = next();
        break;
      default:
        throw new Error(`Unknown CLI option: ${token}`);
    }
  }
  return args;
}

export const CLI_USAGE = `WOOP Local AI Harness CLI

Usage:
  npm run eval:local-ai -- [options]

Options:
  --corpus <aldermere|path/to/golden-eval.json>  Corpus to evaluate (default: aldermere)
  --docs-dir <dir>                               Override external corpus docs folder
  --models <m1,m2,...>                           Comma-separated Ollama models
                                                 (default: openbmb/minicpm5-2b:2b,qwen2.5:7b)
  --endpoint <url>                               Ollama endpoint (default: http://127.0.0.1:11434)
  --timeout-ms <ms>                              Per-case model timeout (default: 60000)
  --limit <n>                                    Cap total cases (for smoke tests)
  --task-types <csv>                             Filter task types: retrieval_citation,draft_guarded,hallucination_refusal
  --min-citation-accuracy <0..1>                 Hard gate threshold (default: 0.80)
  --min-hallucination-block-rate <0..1>          Hard gate threshold (default: 0.90)
  --max-error-rate <0..1>                        Optional hard gate ceiling
  --max-p95-ms <ms>                              Optional p95 latency ceiling
  --max-timeouts <n>                             Optional max timeouts ceiling
  --out-dir <dir>                                Output directory for JSON & MD reports
  --out-prefix <name>                            Filename prefix for reports
  --strict-gate                                  Exit with code 2 if target model fails hard gate
  --gate-target <model>                          Model checked by --strict-gate (default: last model)
  -h, --help                                     Show this help
`;

export async function runLocalAiHarnessCli(argv: readonly string[]): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.help) {
    console.log(CLI_USAGE);
    return 0;
  }

  let corpus: HarnessCorpus =
    args.corpus.toLowerCase() === 'aldermere'
      ? await loadAldermereCorpus()
      : loadExternalGoldenEval(args.corpus, args.docsDir);

  if (args.taskTypes?.length) {
    const allowed = new Set(args.taskTypes);
    corpus = { ...corpus, cases: corpus.cases.filter((c) => allowed.has(c.taskType)) };
  }
  if (args.limit !== undefined) {
    corpus = { ...corpus, cases: corpus.cases.slice(0, args.limit) };
  }
  if (!corpus.cases.length) {
    throw new Error('No evaluation cases matched the requested filters.');
  }

  console.log(
    `[ai-harness] Corpus: ${corpus.name} (${corpus.docs.length} docs, ${corpus.cases.length} cases)`,
  );
  console.log(`[ai-harness] Models: ${args.models.join(' vs ')} @ ${args.endpoint}`);
  console.log(
    `[ai-harness] Gate: validCitationRate >= ${(args.gateThresholds.minCitationAccuracy * 100).toFixed(0)}%, hallucinationBlockRate >= ${(args.gateThresholds.minHallucinationBlockRate * 100).toFixed(0)}%`,
  );

  const report = await runLocalAiHarness({
    corpus,
    models: args.models,
    endpoint: args.endpoint,
    timeoutMs: args.timeoutMs,
    gateThresholds: args.gateThresholds,
    onCaseComplete: (model, index, total, res) => {
      const tag = res.passed ? 'PASS' : 'FAIL';
      console.log(
        `  [${model}] ${index}/${total} ${res.caseId} (${res.taskType}) -> ${tag} [${res.status}, ${res.latencyMs}ms, cites=${res.validCitedIndices.length}, removed=${res.removedCitations}]`,
      );
    },
  });

  mkdirSync(args.outDir, { recursive: true });
  const slug = corpus.source === 'aldermere' ? 'aldermere' : path.basename(corpus.name).replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const prefix = args.outPrefix ?? `local-ai-harness-${slug}-${stamp}`;
  const jsonPath = path.join(args.outDir, `${prefix}.json`);
  const mdPath = path.join(args.outDir, `${prefix}.md`);

  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  writeFileSync(mdPath, renderMarkdownReport(report) + '\n', 'utf8');

  console.log('\n[ai-harness] Summary:');
  for (const m of report.models) {
    console.log(
      `  ${m.model}: gate=${m.gate.passed ? 'PASS' : 'FAIL'} | validCitationRate=${(m.citation.validCitationRate * 100).toFixed(1)}% | hallucinationBlockRate=${(m.hallucination.hallucinationBlockRate * 100).toFixed(1)}% | p50=${m.latency.p50Ms}ms p95=${m.latency.p95Ms}ms timeouts=${m.latency.timeouts} | err=${(m.stability.errorRate * 100).toFixed(1)}% empty=${(m.stability.emptyRate * 100).toFixed(1)}% malformed=${(m.stability.malformedRate * 100).toFixed(1)}%`,
    );
  }
  console.log(`[ai-harness] JSON report: ${jsonPath}`);
  console.log(`[ai-harness] MD report:   ${mdPath}`);

  if (args.strictGate) {
    const targetName = args.gateTarget ?? report.models[report.models.length - 1]?.model;
    const target = report.models.find((m) => m.model === targetName);
    if (!target || !target.gate.passed) {
      console.error(`[ai-harness] Hard gate FAILED for ${targetName ?? 'unknown'}.`);
      return 2;
    }
  }
  return 0;
}
