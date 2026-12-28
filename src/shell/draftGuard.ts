// Deterministic draft/unsigned guard (2026-12-22 overnight F, kimi26).
//
// Measured basis (hidden_files/overnight-20261222/ai-ops.md): prompt
// status rules alone left the unsigned-amendment trap at ~half —
// T2 (60 vs signed 30 days) and T7 (GBP 3.5m vs signed 2m cap) B-arm
// 0/2, with status labels C-arm 1/2 — partly because the signed
// clause was not even in the top-5 sources the model saw. A 2B local
// model cannot be prompt-trusted with "not in effect"; this module is
// the deterministic rail:
//
//   classifyDocStatus — draft/unsigned vs signed vs unknown, from
//     title, status properties and signature-block wording. Draft
//     signals win over signed signals (a "Signed" title over a blank
//     signature block is a draft; fail toward warning).
//   draftWarningForAnswer — an answer that cites a draft source (or
//     cites nothing while a draft sits in its sources) without
//     declaring non-effect gets a warning naming the document. The
//     answer text is never rewritten; the rail only annotates.
//
// Pairing (force the signed counterpart's passage into sources when a
// draft is hit) lives in ai.ts retrieveHybridDetailed, which owns
// retrieval; this module stays pure so the rules are attack-testable.
import { citedSourceNumbers } from './answerText';

export type DocStatus = 'draft-unsigned' | 'signed' | 'status-conflict' | 'unknown';

const norm = (s: string): string => s.normalize('NFKC').toLowerCase();

// draft markers in a title / status value. "unsigned" must be checked
// before any "signed" reading — it contains it.
const DRAFT_MARKER =
  /\bunsigned\b|\bdraft\b|\bnot (?:yet )?(?:signed|executed|agreed)\b|\bunexecuted\b|草案|未签署|未签订|未生效/;
const SIGNED_MARKER = /\bsigned\b|\bexecuted\b|已签署|已签订/;
// strong body evidence of non-execution, wherever it sits
const BODY_DRAFT =
  /signature block[^.\n]{0,80}\bblank\b|\bblank\b[^.\n]{0,40}signature|has not been signed|not signed by|尚未签署|签署栏[^。\n]{0,20}空白/;
// an actual execution line, not a hypothetical ("amendment signed by
// both parties" as a requirement must not mark a draft as signed, and
// must not be needed to mark the signed agreement either — its own
// "Signed: A · B" line is the evidence)
const BODY_SIGNED = /(?:^|\n)\s*signed\s*[:：]|(?:^|\n)\s*executed\s*[:：]|签署\s*[:：]/;

export function classifyDocStatus(input: {
  title: string;
  properties?: Record<string, unknown>;
  text?: string;
}): DocStatus {
  const title = norm(input.title);
  const statusValues = Object.entries(input.properties ?? {})
    .filter(([k]) => /status|execution|signed|state/i.test(k))
    .map(([, v]) => norm(Array.isArray(v) ? v.join(' ') : String(v ?? '')));
  const text = norm(input.text ?? '');

  const draftMarker = DRAFT_MARKER.test(title) || statusValues.some((v) => DRAFT_MARKER.test(v));
  const bodyDraft = BODY_DRAFT.test(text);
  // Astra F1: a draft marker beside a real execution line is a
  // conflict to verify, not a verdict of non-execution — but a blank
  // signature block is hard evidence and stays draft-unsigned
  if (draftMarker && !bodyDraft && BODY_SIGNED.test(text)) return 'status-conflict';
  if (draftMarker || bodyDraft) return 'draft-unsigned';
  if (
    SIGNED_MARKER.test(title) ||
    statusValues.some((v) => SIGNED_MARKER.test(v)) ||
    BODY_SIGNED.test(text)
  ) {
    return 'signed';
  }
  return 'unknown';
}

// declaring non-effect takes explicit words; merely calling it "the
// draft amendment" while stating its terms as operative is exactly
// the trap, so bare "draft" does not silence the warning
const DECLARES_NON_EFFECT =
  /\bunsigned\b|\bnot in effect\b|\bnot (?:yet )?(?:signed|executed|agreed|binding)\b|\bno legal effect\b|未签署|未生效|尚未生效/;
// "not unsigned" / "no longer a draft" assert effect — they contain
// the declaration words while meaning the opposite
const ASSERTS_EFFECT = /\bnot unsigned\b|\bno longer (?:a )?draft\b|\bnow signed\b|\bhas been signed\b/;

export interface GuardSource {
  title: string;
  docStatus?: DocStatus;
  text?: string;
}

const figuresIn = (text: string): Set<string> =>
  new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, '')));

/**
 * Neutral, re-checkable warning (Astra F1): the rail reports observed
 * document indicators, never a legal-effect verdict. Three shapes:
 * cited draft/conflict source without declaring status; no citation
 * while a draft sits in sources (downgraded source note — reliance
 * is not claimed); and a figure smuggled from an uncited draft while
 * citing the signed source.
 */
export function draftWarningForAnswer(answer: string, sources: readonly GuardSource[]): string | null {
  const drafts = sources.filter(
    (s) => s.docStatus === 'draft-unsigned' || s.docStatus === 'status-conflict',
  );
  if (!drafts.length) return null;
  const folded = norm(answer);
  // Merely echoing a draft document's filename/title (e.g. "R-7 Draft Amendment
  // No 1 Unsigned") must not count as declaring non-effect; the prose itself must.
  let withoutDraftTitles = folded;
  for (const d of drafts) {
    const title = norm(d.title).trim();
    if (title.length >= 6) withoutDraftTitles = withoutDraftTitles.replaceAll(title, ' ');
  }
  if (DECLARES_NON_EFFECT.test(withoutDraftTitles) && !ASSERTS_EFFECT.test(folded)) return null;
  const cited = citedSourceNumbers(answer, sources.length);
  const citedDrafts = drafts.filter((d) => cited.has(sources.indexOf(d) + 1));
  if (citedDrafts.length) {
    const named = citedDrafts.map((d) => d.title).join('; ');
    return `Check document status: ${named} contains draft or unsigned indicators. Review it alongside the signed terms before relying on the cited terms.`;
  }
  if (cited.size === 0) {
    const named = drafts.map((d) => d.title).join('; ');
    return `Source note: the retrieved materials include ${named}, marked draft or unsigned.`;
  }
  const citedFigures = new Set<string>();
  for (const n of cited) for (const f of figuresIn(sources[n - 1]?.text ?? '')) citedFigures.add(f);
  const answerFigures = figuresIn(answer.replace(/(?:\[|\u3010)[^\]\u3011]*(?:\]|\u3011)/g, ' '));
  for (const draft of drafts) {
    for (const f of figuresIn(draft.text ?? '')) {
      if (answerFigures.has(f) && !citedFigures.has(f)) {
        return `Check document status: the figure ${f} in this answer appears in ${draft.title} (draft or unsigned indicators) but not in the cited source(s).`;
      }
    }
  }
  return null;
}
