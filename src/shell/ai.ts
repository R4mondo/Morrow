// Whoop Whoop AI layer, minimum viable (Day 4 of the one-week plan).
//
// One entry point, two backends behind the same capsule:
//   Demo  — a cloud chat endpoint (OpenAI-compatible), synthetic data only.
//           No key is bundled or asked for: the endpoint/model come from
//           build-time env (VITE_WHOOP_CLOUD_ENDPOINT / _MODEL) and any
//           credential belongs to that endpoint's own deployment. When no
//           endpoint is configured the answer is a deterministic local
//           retrieval extract, labelled as such — never dressed up as a
//           model answer.
//   Local — Ollama on the user's machine (VITE_WHOOP_OLLAMA_ENDPOINT,
//           default http://localhost:11434; _MODEL default llama3.1).
//           If Ollama is not running the failure is reported honestly.
//
// Guardrails, in order, for every question:
//   1. Retrieve passages from the vault first. No passage, no answer —
//      the layer refuses rather than inventing.
//   2. Every model call goes through gateway.chatCompletion, the one
//      egress door: the level handed to it is the highest classification
//      of the retrieved passages, the quoted passage (if any) and the
//      question itself. L3 never goes to the cloud, with no synthetic
//      exception: synthetic demo material is classified L2 per page
//      (frontmatter `synthetic: true`, no explicit L3), and one synthetic
//      page releases only itself, never the whole vault.
//   3. Every call appends two disclosure lines (ai.ask intent, ai.result)
//      to the append-only hash-chained log, whatever the outcome —
//      answered, fallback, blocked, or failed. If the intent line cannot
//      be written, no model call is made at all.
//   4. Answers carry their sources (page + paragraph anchor) structurally,
//      not only if the model remembers to cite.
import { linksInDoc } from '../core/links';
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { daysUntil, docText, dueToday, fmtDate, livePages, nextMilestone, overdue, pageByTitle, propLabel, rowsOfTitle, stripDatePrefix } from './data';
import type { DisclosureLog } from './disclosure';
import { GatewayError, chatCompletion, highestLevel } from './gateway';
import type { ProviderConfig } from './gateway';

export type AiMode = 'demo' | 'local';
export type DataLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface AiConfig {
  cloudEndpoint: string; // '' = not configured -> labelled retrieval fallback
  cloudModel: string;
  ollamaEndpoint: string;
  ollamaModel: string;
}

export function readAiConfig(env: Record<string, string | undefined> = import.meta.env): AiConfig {
  return {
    cloudEndpoint: (env.VITE_WHOOP_CLOUD_ENDPOINT ?? '').replace(/\/$/, ''),
    cloudModel: env.VITE_WHOOP_CLOUD_MODEL ?? 'demo-model',
    ollamaEndpoint: (env.VITE_WHOOP_OLLAMA_ENDPOINT ?? 'http://localhost:11434').replace(/\/$/, ''),
    ollamaModel: env.VITE_WHOOP_OLLAMA_MODEL ?? 'llama3.1',
  };
}

export interface Passage {
  pageId: string;
  title: string;
  anchor: string; // heading text or paragraph number within the page
  text: string;
  level: DataLevel;
  synthetic: boolean;
  score: number;
}

export type AskStatus = 'answered' | 'fallback' | 'blocked' | 'no-source' | 'unavailable';

export interface AskResult {
  status: AskStatus;
  mode: AiMode;
  /** one honest line about where the answer came from, shown under it */
  provenance: string;
  answer: string;
  sources: Passage[];
}

/** explicit classification from frontmatter/tags, or null when unmarked */
export function explicitLevel(page: PageMeta): DataLevel | null {
  const raw = String(page.extra.classification ?? page.properties.classification ?? '')
    .trim()
    .toUpperCase();
  if (raw === 'L0' || raw === 'L1' || raw === 'L2' || raw === 'L3') return raw;
  // an explicit classification we cannot parse fails closed, even on a
  // synthetic page (GLM re-review residual): never downgrade to L2
  if (raw) return 'L3';
  const tag = page.tags.map((t) => t.trim().toLowerCase()).find((t) => /^l[0-3]$/.test(t));
  if (tag) return tag.toUpperCase() as DataLevel;
  return null;
}

/** classification from frontmatter/tags; unmarked case material is L3 */
export function pageLevel(page: PageMeta): DataLevel {
  return explicitLevel(page) ?? 'L3';
}

/** a page is synthetic only when it says so itself in frontmatter */
export function pageIsSynthetic(page: PageMeta): boolean {
  return page.extra.synthetic === true || String(page.extra.synthetic ?? '').trim().toLowerCase() === 'true';
}

/**
 * The classification a page's material carries out of the vault.
 * Synthetic demo material is L2 (M0 decision), but only page by page:
 * a page flagged `synthetic: true` with no explicit classification is
 * L2; an explicit classification always wins (explicit L3 stays L3
 * even on a synthetic page); anything unmarked is L3. One synthetic
 * page in a real vault therefore releases only its own passages.
 */
export function effectiveLevel(page: PageMeta): DataLevel {
  const explicit = explicitLevel(page);
  if (explicit) return explicit;
  return pageIsSynthetic(page) ? 'L2' : 'L3';
}

/**
 * A vault is synthetic only when every live page is itself flagged
 * synthetic — a whole-vault declaration, page by page. One flagged
 * page, or a Home page merely mentioning "synthetic data only", does
 * not make the vault synthetic. Canvas pages carry no frontmatter and
 * are excluded here; they are never retrieved, and a quote from one
 * classifies as L3 (see quoteLevel).
 */
export function vaultIsSynthetic(state: WorkspaceState): boolean {
  const pages = livePages(state).filter((p) => p.kind !== 'canvas');
  return pages.length > 0 && pages.every((p) => pageIsSynthetic(p));
}

const STOP = new Set(
  'the a an and or of to in on for with is are was were be by at from as it its this that what when who whom which how why did does do is are there their they he she we you i me my our your his her not no yes if but so than then into about over under between'.split(' '),
);

export function queryTerms(question: string): string[] {
  return [...new Set(question.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? [])].filter(
    (t) => t.length > 2 && !STOP.has(t),
  );
}

interface Block {
  anchor: string;
  text: string;
}

function docBlocks(doc: DocNode | undefined): Block[] {
  const blocks: Block[] = [];
  let heading = '';
  let n = 0;
  const walk = (node: DocNode) => {
    if (node.type === 'heading') {
      heading = docText(node).trim();
      return;
    }
    if (node.type === 'paragraph' || node.type === 'listItem') {
      const text = docText(node).replace(/\s+/g, ' ').trim();
      if (text) blocks.push({ anchor: heading || `¶${++n}`, text });
      return;
    }
    node.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return blocks;
}

/** deterministic keyword retrieval over vault pages; no embeddings, no model */
export function retrieve(state: WorkspaceState, question: string, limit = 5): Passage[] {
  const terms = queryTerms(question);
  if (!terms.length) return [];
  const found: Passage[] = [];
  for (const page of livePages(state)) {
    if (page.kind === 'canvas') continue;
    const title = displayTitle(page);
    const titleHits = terms.filter((t) => title.toLowerCase().includes(t)).length;
    // database rows carry their facts in properties, not only in the body
    const props = Object.entries(page.properties)
      .filter(([, v]) => v !== null && v !== '' && v !== false)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
      .join(' · ');
    const blocks = docBlocks(state.docs[page.id]);
    if (props) blocks.unshift({ anchor: 'properties', text: `${title} — ${props}` });
    for (const block of blocks) {
      const hay = block.text.toLowerCase();
      let score = titleHits * 3;
      for (const t of terms) {
        let at = hay.indexOf(t);
        while (at !== -1) {
          score += 1;
          at = hay.indexOf(t, at + t.length);
        }
      }
      if (score > titleHits * 3 || (titleHits > 0 && block.anchor === 'properties')) {
        found.push({
          pageId: page.id,
          title,
          anchor: block.anchor,
          text: block.text.slice(0, 600),
          level: effectiveLevel(page),
          synthetic: pageIsSynthetic(page),
          score,
        });
      }
    }
  }
  // best passage per page first, then fill by score, so one long page
  // cannot crowd out every other source
  found.sort((a, b) => b.score - a.score);
  const picked: Passage[] = [];
  const seen = new Set<string>();
  for (const p of found) {
    if (picked.length >= limit) break;
    if (!seen.has(p.pageId)) {
      picked.push(p);
      seen.add(p.pageId);
    }
  }
  for (const p of found) {
    if (picked.length >= limit) break;
    if (!picked.includes(p)) picked.push(p);
  }
  return picked.sort((a, b) => b.score - a.score);
}

/** L3 passages that must not leave the machine in Demo (cloud) mode.
 *  No synthetic exception: synthetic material is already L2 via
 *  effectiveLevel, so anything still L3 stays on this machine. */
export function cloudBlocked(mode: AiMode, sources: Passage[]): Passage[] {
  if (mode !== 'demo') return [];
  return sources.filter((p) => p.level === 'L3');
}

function systemPrompt(sources: Passage[]): string {
  const numbered = sources.map((p, i) => `[${i + 1}] ${p.title} (${p.anchor}): ${p.text}`).join('\n\n');
  return [
    'You answer questions about one arbitration case vault, for the tribunal.',
    'Use only the numbered sources below. Cite every factual claim with its',
    'source number like [1]. If the sources do not answer the question, say',
    'so plainly. Never invent facts, dates, amounts or citations.',
    '',
    numbered,
  ].join('\n');
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

/** a passage the user selected and quoted into the question (Select & Ask) */
export interface AskQuote {
  text: string;
  pageId?: string;
  sourceTitle?: string;
  anchor?: string;
}

/**
 * Classification of a quoted passage. The quote travels inside the
 * question, so it is classified by its source page — and a quote whose
 * origin cannot be resolved (no pageId, page gone) is L3: unknown
 * provenance never leaves the machine.
 */
export function quoteLevel(state: WorkspaceState, quote?: AskQuote): DataLevel | null {
  if (!quote?.text.trim()) return null;
  const page = quote.pageId ? state.pages[quote.pageId] : undefined;
  if (!page || page.trashedAt !== null) return 'L3';
  return effectiveLevel(page);
}

const normaliseWords = (text: string): string[] =>
  text.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? [];

/**
 * Classification of the user's own question text. A question that
 * verbatim-quotes five or more consecutive words (or eight CJK
 * characters) from an L3 page is L3
 * material however it was typed; anything else is L1 (the retrieved
 * passages and any quote carry their own, usually higher, levels).
 * This catches pasted case text, not paraphrase — the disclosure line
 * records the level so the residual risk stays visible.
 */
export function questionLevel(state: WorkspaceState, question: string): DataLevel {
  const words = normaliseWords(question);
  const SHINGLE = 5;
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE <= words.length; i++) shingles.add(words.slice(i, i + SHINGLE).join(' '));
  // CJK text has no word boundaries: match verbatim 8-character windows
  const cjk = (text: string) => (text.match(/[\u3400-\u9fff]/g) ?? []).join('');
  const qCjk = cjk(question);
  const cjkWindows = new Set<string>();
  for (let i = 0; i + 8 <= qCjk.length; i++) cjkWindows.add(qCjk.slice(i, i + 8));
  if (shingles.size === 0 && cjkWindows.size === 0) return 'L1';
  for (const page of livePages(state)) {
    if (effectiveLevel(page) !== 'L3') continue;
    const body = docText(state.docs[page.id]);
    const props = Object.values(page.properties).filter((v) => typeof v === 'string').join(' ');
    const hay = normaliseWords(`${body} ${props}`).join(' ');
    for (const shingle of shingles) if (hay.includes(shingle)) return 'L3';
    if (cjkWindows.size) {
      const hayCjk = cjk(`${body} ${props}`);
      for (const w of cjkWindows) if (hayCjk.includes(w)) return 'L3';
    }
  }
  return 'L1';
}

/** fold a quoted passage into the question text sent to the model */
export function composeQuestion(question: string, quote?: AskQuote): string {
  const q = question.trim();
  if (!quote?.text.trim()) return q;
  const where = quote.sourceTitle
    ? ` from "${quote.sourceTitle}"${quote.anchor ? ` (${quote.anchor})` : ''}`
    : '';
  const passage = quote.text.trim().replace(/\s+/g, ' ').slice(0, 600);
  return q
    ? `About this passage${where}: "${passage}"\n\n${q}`
    : `Explain this passage${where} and flag anything that needs checking: "${passage}"`;
}

function providerFor(mode: AiMode, config: AiConfig): ProviderConfig {
  return mode === 'demo'
    ? { id: 'demo-cloud', kind: 'custom', label: 'Demo cloud', baseUrl: config.cloudEndpoint, model: config.cloudModel }
    : { id: 'ollama', kind: 'ollama', label: 'Ollama', baseUrl: config.ollamaEndpoint, model: config.ollamaModel };
}

const cleanExtract = (text: string) => text.replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1').replace(/\s+/g, ' ').trim();

/**
 * One passage as a short quote. Database-row "properties" blocks are raw
 * frontmatter (date: … · party: … · source: [[…]]); dumping them verbatim
 * reads as unfinished, so they become a compact fact line instead, and
 * body passages are clipped to the first sentences.
 */
export function extractQuote(p: Passage): string {
  if (p.anchor === 'properties') {
    const facts = cleanExtract(p.text)
      .replace(/^.*? — /, '')
      .split(' · ')
      .map((kv) => {
        const [key, ...rest] = kv.split(': ');
        const value = rest.join(': ');
        if (key === 'amount' && /^\d+$/.test(value)) return `£${Number(value).toLocaleString('en-GB')}`;
        if (key === 'date' || key === 'due') return fmtDate(value);
        if (key === 'source') return ''; // the source chip already links it
        return value.charAt(0).toUpperCase() + value.slice(1);
      })
      .filter(Boolean);
    return facts.join(' · ');
  }
  const text = cleanExtract(p.text);
  if (text.length <= 280) return text;
  const cut = text.slice(0, 280);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('." '));
  return `${stop > 120 ? cut.slice(0, stop + 1) : cut.trim()}…`;
}

/** extractive answer: short quotes from the top passages, claims nothing more */
function fallbackAnswer(sources: Passage[]): string {
  return sources
    .slice(0, 3)
    .map((p, i) => `[${i + 1}] “${extractQuote(p)}”`)
    .join('\n\n');
}

const clip = (text: string, n = 120) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export async function askAi(opts: {
  state: WorkspaceState;
  question: string;
  mode: AiMode;
  log: DisclosureLog;
  config?: AiConfig;
  fetchImpl?: FetchImpl;
  /** Select & Ask passage; classified by its source page, never folded
   *  into the question unclassified */
  quote?: AskQuote;
}): Promise<AskResult> {
  const { state, mode, log } = opts;
  const config = opts.config ?? readAiConfig();
  const modeLabel = mode === 'demo' ? 'Demo (cloud)' : 'Local (Ollama)';
  const composed = composeQuestion(opts.question, opts.quote);
  const sources = retrieve(state, composed);
  const qLevel = quoteLevel(state, opts.quote);
  // the level of everything that would be sent: passages + quote + question
  const level = highestLevel([
    ...sources.map((p) => p.level),
    ...(qLevel ? [qLevel] : []),
    questionLevel(state, opts.question),
  ]);
  const allSynthetic = sources.length > 0 && sources.every((p) => p.synthetic);
  const syntheticNote = allSynthetic ? ' · synthetic demo data' : '';

  // intent line first: even a blocked or failed call is on the record,
  // and if this append fails the error propagates before any model call
  await log.append(
    'ai',
    'ai.ask',
    `${modeLabel}: "${clip(composed)}" · level ${level} · ${sources.length} source(s) retrieved` +
      (sources.length ? ` [${sources.map((p) => p.title).join('; ')}]` : '') +
      syntheticNote,
  );

  const finish = async (result: AskResult, logSummary: string): Promise<AskResult> => {
    await log.append('ai', 'ai.result', logSummary);
    return result;
  };

  if (!sources.length) {
    return finish(
      {
        status: 'no-source',
        mode,
        provenance: 'No matching passage in the vault — nothing invented.',
        answer: 'No passage in this vault matches that question, so there is nothing to answer from.',
        sources: [],
      },
      `${modeLabel}: no source in vault, no answer given`,
    );
  }

  const sourceList = sources.map((p) => `${p.title} (${p.anchor})`).join('; ');

  // no cloud endpoint configured: the extract is computed locally, so
  // nothing leaves the machine whatever the level — labelled as such
  if (mode === 'demo' && !config.cloudEndpoint) {
    return finish(
      {
        status: 'fallback',
        mode,
        provenance: allSynthetic
          ? 'Demo · synthetic data only · no cloud endpoint configured — local retrieval extract, not a model answer.'
          : 'Demo · no cloud endpoint configured — local retrieval extract, not a model answer. Nothing left this machine.',
        answer: fallbackAnswer(sources),
        sources,
      },
      `Demo (cloud): no endpoint configured, local retrieval extract returned · sources [${sourceList}]${syntheticNote}`,
    );
  }

  // L2 confirmation: the Demo capsule over all-synthetic material is the
  // disclosed per-send approval for synthetic L2. Real L2 material has
  // no review sheet yet, so it is not confirmed and the gateway refuses.
  const quotePage = opts.quote?.pageId ? state.pages[opts.quote.pageId] : undefined;
  const quoteSynthetic = !opts.quote?.text.trim() || (!!quotePage && pageIsSynthetic(quotePage));
  const confirmed = mode === 'demo' && allSynthetic && quoteSynthetic;

  try {
    const result = await chatCompletion({
      provider: providerFor(mode, config),
      messages: [
        { role: 'system', content: systemPrompt(sources) },
        { role: 'user', content: composed },
      ],
      level,
      confirmed,
      fetchImpl: opts.fetchImpl,
      timeoutMs: 10_000,
    });
    const provider =
      mode === 'demo' ? `cloud model ${config.cloudModel}` : `Ollama ${config.ollamaModel} on this machine`;
    return finish(
      {
        status: 'answered',
        mode,
        provenance:
          mode === 'demo'
            ? allSynthetic
              ? `Demo · synthetic data only · answered by ${provider}.`
              : `Demo · answered by ${provider}; L3 material is blocked before any cloud call.`
            : `Local · answered by ${provider}; nothing left this machine.`,
        answer: result.text,
        sources,
      },
      `${modeLabel}: answered by ${provider} · level ${level} · sources [${sourceList}]${syntheticNote}`,
    );
  } catch (error) {
    if (error instanceof GatewayError && (error.code === 'egress-blocked' || error.code === 'confirmation-required')) {
      const titles = [...new Set(sources.filter((p) => p.level === 'L3').map((p) => p.title))].join('; ');
      return finish(
        {
          status: 'blocked',
          mode,
          provenance:
            error.code === 'egress-blocked'
              ? 'Blocked before any cloud call — L3 material stays on this machine. Switch to Local.'
              : 'Blocked before any cloud call — L2 material needs a review-and-confirm step that is not available yet. Switch to Local.',
          answer:
            error.code === 'egress-blocked'
              ? level === 'L3'
                ? `Not sent to the cloud: this question carries L3 material${titles ? ` (${titles})` : ''}. Local mode can answer from it without anything leaving this machine.`
                : `Not sent: ${error.message} Local mode can answer without anything leaving this machine.`
              : 'Not sent to the cloud: this question carries L2 material that is not synthetic demo data, and there is no confirmation step for it yet. Local mode can answer without anything leaving this machine.',
          sources: [],
        },
        `${modeLabel}: BLOCKED (${error.code}), level ${level} not sent${titles ? ` [${titles}]` : ''}`,
      );
    }
    const why = error instanceof Error ? error.message : String(error);
    const hint =
      mode === 'local'
        ? `Ollama not reachable at ${config.ollamaEndpoint} (${why}). Start Ollama with model ${config.ollamaModel}, or switch to Demo. Sources found are listed below; no answer was generated.`
        : `Cloud endpoint unreachable (${why}). No answer was generated; sources found are listed below.`;
    return finish(
      {
        status: 'unavailable',
        mode,
        provenance: mode === 'local' ? 'Local · Ollama unreachable — unverified on this machine.' : 'Demo · cloud endpoint unreachable.',
        answer: hint,
        sources,
      },
      `${modeLabel}: FAILED (${why}), no answer generated · sources [${sourceList}]`,
    );
  }
}

export interface Reminder {
  label: string;
  screen: 'chronology' | 'timetable' | 'disclosure';
}

/** Today card reminders, computed from the vault each render — no canned data */
export function deriveReminders(state: WorkspaceState, today: Date): Reminder[] {
  const out: Reminder[] = [];
  const tt = rowsOfTitle(state, 'Timetable');
  const next = nextMilestone(tt, today);
  if (next) {
    const days = daysUntil(String(next.properties.due), today);
    out.push({
      label: `${stripDatePrefix(displayTitle(next))} in ${days} day${days === 1 ? '' : 's'} (${fmtDate(String(next.properties.due))})`,
      screen: 'timetable',
    });
  }
  const late = overdue(tt, today).length;
  if (late) out.push({ label: `${late} timetable item${late === 1 ? '' : 's'} overdue`, screen: 'timetable' });
  const due = dueToday(tt, today).length;
  if (due) out.push({ label: `${due} item${due === 1 ? '' : 's'} due today`, screen: 'timetable' });

  const chronParent = pageByTitle(state, 'Chronology');
  const chron = rowsOfTitle(state, 'Chronology');
  const disputed = chron.filter((r) => propLabel(r, chronParent, 'status') === 'Disputed').length;
  if (disputed) out.push({ label: `${disputed} disputed chronology events`, screen: 'chronology' });
  const toCheck = chron.filter((r) => propLabel(r, chronParent, 'status') === 'To check').length;
  if (toCheck) out.push({ label: `${toCheck} chronology event${toCheck === 1 ? '' : 's'} still to check`, screen: 'chronology' });
  const unsourced = chron.filter((r) => !String(r.properties.source ?? '').trim()).length;
  if (unsourced) out.push({ label: `${unsourced} chronology event${unsourced === 1 ? '' : 's'} without a source`, screen: 'chronology' });

  const live = new Set(livePages(state).map((p) => p.id));
  let broken = 0;
  for (const page of livePages(state)) {
    const doc = state.docs[page.id];
    if (!doc) continue;
    for (const link of linksInDoc(doc)) if (!live.has(link.targetId)) broken++;
  }
  if (broken) out.push({ label: `${broken} broken citation link${broken === 1 ? '' : 's'} in the vault`, screen: 'chronology' });
  return out;
}
