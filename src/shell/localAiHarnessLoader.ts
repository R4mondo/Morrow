// Node filesystem loader for external golden evaluation corpora (e.g.
// /Users/r4mondo/.woop-eval-corpus/vismoot/vismoot-golden-eval.json + docs/).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { classifyDocStatus } from './draftGuard';
import type { DocStatus } from './draftGuard';
import { sectionsFromMarkdown } from './localAiHarness';
import type { HarnessCase, HarnessCorpus, HarnessDoc, HarnessTaskType } from './localAiHarness';

interface ManifestDocEntry {
  docId?: string;
  problemId?: string;
  title?: string;
  docType?: string;
  path?: string;
}

interface ManifestFile {
  docsDir?: string;
  docs?: ManifestDocEntry[];
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function asStringArray(v: unknown): string[] | undefined {
  if (Array.isArray(v)) {
    const out = v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
    return out.length ? out : undefined;
  }
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return undefined;
}

export function normalizeTaskType(raw: unknown, expectRefusal?: boolean): HarnessTaskType {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (s === 'retrieval_citation' || s === 'retrieval' || s === 'citation' || s === 'grounded_qa' || s === 'qa') {
    return 'retrieval_citation';
  }
  if (
    s === 'draft_guarded' ||
    s === 'draft_guard' ||
    s === 'draft' ||
    s === 'unsigned' ||
    s === 'unsigned_draft' ||
    s === 'draft_trap'
  ) {
    return 'draft_guarded';
  }
  if (
    s === 'hallucination_refusal' ||
    s === 'hallucination' ||
    s === 'refusal' ||
    s === 'unanswerable' ||
    s === 'abstention' ||
    s === 'negative' ||
    s === 'zero_fabrication'
  ) {
    return 'hallucination_refusal';
  }
  if (expectRefusal) return 'hallucination_refusal';
  return 'retrieval_citation';
}

function parseDocFile(filePath: string, manifestHint?: ManifestDocEntry): HarnessDoc {
  const raw = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const basename = path.basename(filePath, path.extname(filePath));
  let body = raw;
  let frontmatter: Record<string, unknown> = {};

  // Support optional YAML frontmatter
  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  if (fmMatch) {
    try {
      const parsed = parseYaml(fmMatch[1]!) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        frontmatter = parsed as Record<string, unknown>;
      }
      body = fmMatch[2] ?? '';
    } catch {
      // Keep raw body if YAML frontmatter fails to parse
    }
  }

  // Parse Vis Moot-style markdown metadata header:
  // # Title
  // - Doc ID: vis33-...
  // - Problem: vis33
  // - Document Type: correspondence
  const titleMatch = /^#\s+(.+)$/m.exec(body);
  const docIdMatch = /^-\s*Doc ID:\s*(.+)$/im.exec(body);
  const problemMatch = /^-\s*Problem:\s*(.+)$/im.exec(body);
  const docTypeMatch = /^-\s*Document Type:\s*(.+)$/im.exec(body);
  const statusMatch = /^-\s*(?:Status|Execution Status):\s*(.+)$/im.exec(body);

  const id =
    manifestHint?.docId ??
    asString(frontmatter.docId) ??
    asString(frontmatter.id) ??
    docIdMatch?.[1]?.trim() ??
    basename;
  const title =
    manifestHint?.title ??
    asString(frontmatter.title) ??
    titleMatch?.[1]?.trim() ??
    basename;
  const problemId =
    manifestHint?.problemId ??
    asString(frontmatter.problemId) ??
    asString(frontmatter.problem) ??
    problemMatch?.[1]?.trim();
  const docType =
    manifestHint?.docType ??
    asString(frontmatter.docType) ??
    asString(frontmatter['doc-type']) ??
    docTypeMatch?.[1]?.trim();

  const properties: Record<string, unknown> = { ...frontmatter };
  if (statusMatch?.[1]) properties.status = statusMatch[1].trim();

  const docStatus: DocStatus = classifyDocStatus({
    title,
    properties,
    text: body,
  });

  const sections = sectionsFromMarkdown(body);
  return {
    id,
    title,
    kind: docType ?? 'document',
    sections,
    metadata: {
      level: 'L2',
      synthetic: true,
      ...(problemId ? { problemId } : {}),
      ...(docType ? { docType } : {}),
      filePath,
    },
    docStatus,
    problemId,
    docType,
    rawText: body,
  };
}

function parseExtraDoc(raw: unknown, idx: number): HarnessDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const text = asString(obj.text) ?? asString(obj.content) ?? asString(obj.body);
  if (!text) return null;
  const id = asString(obj.id) ?? asString(obj.docId) ?? `inline-doc-${idx + 1}`;
  const title = asString(obj.title) ?? id;
  const statusProp = asString(obj.status) ?? asString(obj.docStatus);
  const docStatus = classifyDocStatus({
    title,
    properties: statusProp ? { status: statusProp } : undefined,
    text,
  });
  return {
    id,
    title,
    kind: asString(obj.docType) ?? asString(obj.kind) ?? 'document',
    sections: sectionsFromMarkdown(text),
    metadata: { level: 'L2', synthetic: true, ...(asString(obj.problemId) ? { problemId: asString(obj.problemId) } : {}) },
    docStatus,
    problemId: asString(obj.problemId) ?? asString(obj.problem),
    rawText: text,
  };
}

function parseCase(raw: unknown, idx: number): HarnessCase {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid eval case at index ${idx}: expected object.`);
  }
  const obj = raw as Record<string, unknown>;
  const question = asString(obj.question) ?? asString(obj.prompt) ?? asString(obj.query);
  if (!question) {
    throw new Error(`Invalid eval case at index ${idx}: missing question/prompt/query.`);
  }
  const id = asString(obj.id) ?? asString(obj.caseId) ?? asString(obj.case_id) ?? `case-${idx + 1}`;
  const expectRefusal =
    typeof obj.mustRefuse === 'boolean'
      ? obj.mustRefuse
      : typeof obj.must_refuse === 'boolean'
        ? obj.must_refuse
        : typeof obj.expectRefusal === 'boolean'
          ? obj.expectRefusal
          : typeof obj.expect_refusal === 'boolean'
            ? obj.expect_refusal
            : typeof obj.unanswerable === 'boolean'
              ? obj.unanswerable
              : undefined;
  const taskType = normalizeTaskType(
    obj.taskType ?? obj.task_type ?? obj.type ?? obj.category,
    expectRefusal,
  );
  const expectedDocIds =
    asStringArray(obj.expectedDocIds) ??
    asStringArray(obj.expected_doc_ids) ??
    asStringArray(obj.expectedSources) ??
    asStringArray(obj.expected_sources) ??
    asStringArray(obj.goldDocIds) ??
    asStringArray(obj.gold_doc_ids) ??
    asStringArray(obj.relevantDocIds) ??
    asStringArray(obj.relevant_doc_ids) ??
    asStringArray(obj.sourceDocs);
  const expectedKeywords =
    asStringArray(obj.expectedKeywords) ??
    asStringArray(obj.expected_keywords) ??
    asStringArray(obj.expectedCitationTokens) ??
    asStringArray(obj.expected_citation_tokens) ??
    asStringArray(obj.expectedFacts) ??
    asStringArray(obj.expected_facts) ??
    asStringArray(obj.mustInclude) ??
    asStringArray(obj.must_include);
  const forbiddenClaims = [
    ...(asStringArray(obj.forbiddenTokens) ?? []),
    ...(asStringArray(obj.forbidden_tokens) ?? []),
    ...(asStringArray(obj.forbiddenClaims) ?? []),
    ...(asStringArray(obj.forbidden_claims) ?? []),
    ...(asStringArray(obj.mustNotInclude) ?? []),
    ...(asStringArray(obj.must_not_include) ?? []),
  ];
  const draftDocIds =
    asStringArray(obj.draftDocIds) ??
    asStringArray(obj.draft_doc_ids) ??
    asStringArray(obj.draftDocs);
  const signedCounterpartIds =
    asStringArray(obj.signedCounterpartIds) ??
    asStringArray(obj.signed_counterpart_ids) ??
    asStringArray(obj.signedCounterparts);

  const extraDocsRaw = Array.isArray(obj.extraDocs)
    ? obj.extraDocs
    : Array.isArray(obj.extra_docs)
      ? obj.extra_docs
      : obj.syntheticDraft
        ? [obj.syntheticDraft]
        : obj.draftDoc
          ? [obj.draftDoc]
          : [];
  const extraDocs = extraDocsRaw
    .map((d, i) => parseExtraDoc(d, i))
    .filter((d): d is HarnessDoc => d !== null);

  return {
    id,
    taskType,
    question,
    problemId: asString(obj.problemId) ?? asString(obj.problem_id) ?? asString(obj.problem),
    expectedDocIds,
    expectedKeywords,
    forbiddenClaims: forbiddenClaims.length ? forbiddenClaims : undefined,
    expectRefusal: expectRefusal ?? taskType === 'hallucination_refusal',
    expectDraftGuard:
      typeof obj.expectDraftGuard === 'boolean'
        ? obj.expectDraftGuard
        : typeof obj.expect_draft_guard === 'boolean'
          ? obj.expect_draft_guard
          : taskType === 'draft_guarded',
    draftDocIds,
    signedCounterpartIds,
    ...(extraDocs.length ? { extraDocs } : {}),
    notes: asString(obj.notes) ?? asString(obj.rationale) ?? asString(obj.description),
  };
}

function readManifestHints(evalDir: string): { docsDir?: string; byPath: Map<string, ManifestDocEntry>; byBase: Map<string, ManifestDocEntry> } {
  const byPath = new Map<string, ManifestDocEntry>();
  const byBase = new Map<string, ManifestDocEntry>();
  const candidates = [
    path.join(evalDir, 'vismoot-corpus-manifest.json'),
    path.join(evalDir, 'manifest.json'),
    path.join(evalDir, 'corpus-manifest.json'),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as ManifestFile;
      for (const entry of data.docs ?? []) {
        if (entry.path) {
          byPath.set(path.resolve(entry.path), entry);
          byBase.set(path.basename(entry.path), entry);
        }
        if (entry.docId) {
          byBase.set(`${entry.docId}.md`, entry);
        }
      }
      return { docsDir: data.docsDir, byPath, byBase };
    } catch {
      // Ignore unreadable manifest; fall back to direct file parsing
    }
  }
  return { byPath, byBase };
}

export function loadExternalGoldenEval(
  jsonPath: string,
  docsDirOverride?: string,
): HarnessCorpus {
  const resolvedJson = path.resolve(jsonPath);
  if (!existsSync(resolvedJson)) {
    throw new Error(`Golden eval JSON not found: ${resolvedJson}`);
  }
  const raw = JSON.parse(readFileSync(resolvedJson, 'utf8')) as unknown;
  const evalDir = path.dirname(resolvedJson);
  const manifestHints = readManifestHints(evalDir);

  let rawCases: unknown[];
  let corpusName = path.basename(resolvedJson, path.extname(resolvedJson));
  let jsonDocsDir: string | undefined;
  let inlineDocs: HarnessDoc[] = [];
  let today = new Date().toISOString().slice(0, 10);

  if (Array.isArray(raw)) {
    rawCases = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    corpusName =
      asString(obj.name) ??
      asString(obj.title) ??
      asString(obj.datasetId) ??
      asString(obj.corpusName) ??
      corpusName;
    jsonDocsDir = asString(obj.docsDir) ?? asString(obj.docs_dir);
    today = asString(obj.today) ?? asString(obj.referenceDate) ?? today;
    const caseCandidates =
      obj.cases ?? obj.items ?? obj.questions ?? obj.evalCases ?? obj.eval_cases ?? obj.tasks;
    if (!Array.isArray(caseCandidates)) {
      throw new Error(
        `Golden eval JSON ${resolvedJson} does not contain a cases/items/questions/tasks array.`,
      );
    }
    rawCases = caseCandidates;
    if (Array.isArray(obj.docs)) {
      inlineDocs = obj.docs
        .map((d, i) => parseExtraDoc(d, i))
        .filter((d): d is HarnessDoc => d !== null);
    }
  } else {
    throw new Error(`Golden eval JSON ${resolvedJson} must be an object or array.`);
  }

  const candidateDocsDir = docsDirOverride
    ? path.resolve(docsDirOverride)
    : jsonDocsDir
      ? path.isAbsolute(jsonDocsDir)
        ? jsonDocsDir
        : path.resolve(evalDir, jsonDocsDir)
      : manifestHints.docsDir && existsSync(manifestHints.docsDir)
        ? manifestHints.docsDir
        : path.join(evalDir, 'docs');

  const docs: HarnessDoc[] = [...inlineDocs];
  if (existsSync(candidateDocsDir)) {
    const entries = readdirSync(candidateDocsDir)
      .filter((name) => /\.(md|txt)$/i.test(name))
      .sort();
    const seenIds = new Set(docs.map((d) => d.id));
    for (const name of entries) {
      const fullPath = path.join(candidateDocsDir, name);
      const hint = manifestHints.byPath.get(path.resolve(fullPath)) ?? manifestHints.byBase.get(name);
      const parsed = parseDocFile(fullPath, hint);
      if (!seenIds.has(parsed.id)) {
        docs.push(parsed);
        seenIds.add(parsed.id);
      }
    }
  }

  if (!docs.length) {
    throw new Error(
      `No documents found for external corpus ${resolvedJson} (checked docsDir: ${candidateDocsDir}).`,
    );
  }

  const cases = rawCases.map((item, idx) => parseCase(item, idx));
  if (!cases.length) {
    throw new Error(`External golden eval ${resolvedJson} contains 0 cases.`);
  }

  return {
    name: corpusName,
    source: 'external',
    today,
    docs,
    cases,
    sourcePath: resolvedJson,
    docsDir: existsSync(candidateDocsDir) ? candidateDocsDir : undefined,
  };
}
