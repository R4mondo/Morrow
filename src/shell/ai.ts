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
//   2. L3 passages never go to the cloud. The one exception is a vault
//      marked synthetic (the Aldermere demo case), which is allowed and
//      stated in the disclosure line and on screen.
//   3. Every call appends two disclosure lines (ai.ask intent, ai.result)
//      to the append-only hash-chained log, whatever the outcome —
//      answered, fallback, blocked, or failed.
//   4. Answers carry their sources (page + paragraph anchor) structurally,
//      not only if the model remembers to cite.
import { linksInDoc } from '../core/links';
import { displayTitle } from '../core/model';
import type { DocNode, PageMeta, WorkspaceState } from '../core/model';
import { daysUntil, docText, dueToday, fmtDate, livePages, nextMilestone, overdue, pageByTitle, propLabel, rowsOfTitle, stripDatePrefix } from './data';
import type { DisclosureLog } from './disclosure';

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

/** classification from frontmatter/tags; unmarked case material is L3 */
export function pageLevel(page: PageMeta): DataLevel {
  const raw = String(page.extra.classification ?? page.properties.classification ?? '').toUpperCase();
  if (raw === 'L0' || raw === 'L1' || raw === 'L2' || raw === 'L3') return raw;
  const tag = page.tags.map((t) => t.toLowerCase()).find((t) => /^l[0-3]$/.test(t));
  if (tag) return tag.toUpperCase() as DataLevel;
  return 'L3';
}

/**
 * A vault is synthetic only when it says so itself: a page flagged
 * `synthetic: true` in frontmatter, or the Home page stating
 * "Synthetic data only" (the Aldermere demo case). Anything else is
 * treated as real case material.
 */
export function vaultIsSynthetic(state: WorkspaceState): boolean {
  const pages = livePages(state);
  if (pages.some((p) => p.extra.synthetic === true || String(p.extra.synthetic).toLowerCase() === 'true')) return true;
  const home = pageByTitle(state, 'Home');
  return !!home && /synthetic data only/i.test(docText(state.docs[home.id]));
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
  const synthetic = vaultIsSynthetic(state);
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
          level: pageLevel(page),
          synthetic,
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

/** L3 passages that must not leave the machine in Demo (cloud) mode */
export function cloudBlocked(mode: AiMode, sources: Passage[]): Passage[] {
  if (mode !== 'demo') return [];
  return sources.filter((p) => p.level === 'L3' && !p.synthetic);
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

const timeout = (): AbortSignal | undefined =>
  typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(10_000) : undefined;

async function callCloud(config: AiConfig, question: string, sources: Passage[], fetchImpl: FetchImpl): Promise<string> {
  const res = await fetchImpl(`${config.cloudEndpoint}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: timeout(),
    body: JSON.stringify({
      model: config.cloudModel,
      messages: [
        { role: 'system', content: systemPrompt(sources) },
        { role: 'user', content: question },
      ],
    }),
  });
  if (!res.ok) throw new Error(`cloud endpoint returned ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('cloud endpoint returned an empty answer');
  return text;
}

async function callOllama(config: AiConfig, question: string, sources: Passage[], fetchImpl: FetchImpl): Promise<string> {
  const res = await fetchImpl(`${config.ollamaEndpoint}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: timeout(),
    body: JSON.stringify({
      model: config.ollamaModel,
      stream: false,
      messages: [
        { role: 'system', content: systemPrompt(sources) },
        { role: 'user', content: question },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
  const body = (await res.json()) as { message?: { content?: string } };
  const text = body.message?.content?.trim();
  if (!text) throw new Error('Ollama returned an empty answer');
  return text;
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
}): Promise<AskResult> {
  const { state, question, mode, log } = opts;
  const config = opts.config ?? readAiConfig();
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const modeLabel = mode === 'demo' ? 'Demo (cloud)' : 'Local (Ollama)';
  const sources = retrieve(state, question);
  const blocked = cloudBlocked(mode, sources);
  const syntheticNote = sources.some((p) => p.synthetic) ? ' · synthetic demo data' : '';

  // intent line first: even a blocked or failed call is on the record
  await log.append(
    'ai',
    'ai.ask',
    `${modeLabel}: "${clip(question)}" · ${sources.length} source(s) retrieved` +
      (sources.length ? ` [${sources.map((p) => p.title).join('; ')}]` : '') +
      syntheticNote,
  );

  const finish = async (result: AskResult, logSummary: string): Promise<AskResult> => {
    await log.append('ai', 'ai.result', logSummary);
    return result;
  };

  if (blocked.length) {
    const titles = [...new Set(blocked.map((p) => p.title))].join('; ');
    return finish(
      {
        status: 'blocked',
        mode,
        provenance: 'Blocked before any cloud call — L3 material stays on this machine. Switch to Local.',
        answer: `Not sent to the cloud: ${blocked.length} retrieved passage(s) are classified L3 (${titles}). Local mode can answer from them without anything leaving this machine.`,
        sources: [],
      },
      `${modeLabel}: BLOCKED, ${blocked.length} L3 passage(s) not sent to cloud [${titles}]`,
    );
  }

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

  if (mode === 'demo' && !config.cloudEndpoint) {
    return finish(
      {
        status: 'fallback',
        mode,
        provenance: 'Demo · synthetic data only · no cloud endpoint configured — local retrieval extract, not a model answer.',
        answer: fallbackAnswer(sources),
        sources,
      },
      `Demo (cloud): no endpoint configured, local retrieval extract returned · sources [${sourceList}]${syntheticNote}`,
    );
  }

  try {
    const answer =
      mode === 'demo'
        ? await callCloud(config, question, sources, fetchImpl)
        : await callOllama(config, question, sources, fetchImpl);
    const provider = mode === 'demo' ? `cloud model ${config.cloudModel}` : `Ollama ${config.ollamaModel} on this machine`;
    return finish(
      {
        status: 'answered',
        mode,
        provenance:
          mode === 'demo'
            ? `Demo · synthetic data only · answered by ${provider}.`
            : `Local · answered by ${provider}; nothing left this machine.`,
        answer,
        sources,
      },
      `${modeLabel}: answered by ${provider} · sources [${sourceList}]${syntheticNote}`,
    );
  } catch (error) {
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
