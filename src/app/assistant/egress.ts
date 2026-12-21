// 2026-12-21 (kimi26) P0-1: the desktop assistant was a second egress
// door beside the shell right rail, with no classification, no
// synthetic root and no disclosure accounting — tool results, the
// highlighted selection, page pictures and the whole saved history
// went to whichever provider was configured. This module is the one
// verdict every assistant surface (chat assembly, tools, selection,
// vision) shares, at the shell's口径:
//
//   L3            never leaves the machine (unmarked = L3).
//   L2            remote only as synthetic demo material, and only
//                 when the WHOLE vault is synthetic (effectiveLevel's
//                 root, W-03); real L2 has no review sheet here, so
//                 it is withheld like L3.
//   L0/L1         may go remote.
//   loopback      a local endpoint may receive every level; locality
//                 is decided by the endpoint URL, never the provider
//                 name (custom pointed at a remote host is remote,
//                 openai pointed at 127.0.0.1 is local). Anthropic's
//                 endpoint is fixed in Rust and always remote.
//   unknown       anything unparseable — endpoint, level, saved
//                 history binding — fails closed as remote / L3.
import type { PageMeta, Snapshot, WorkspaceState } from '../../core/model';
import { assembledLevel, effectiveLevel, vaultIsSynthetic } from '../../shell/ai';
import type { DataLevel } from '../../shell/ai';
import { highestLevel, isLoopbackUrl, normalizeLevel } from '../../shell/gateway';

export type { DataLevel };
export { highestLevel, normalizeLevel };

export interface AssistantEndpoint {
  provider: string;
  baseUrl: string;
}

/** the endpoint identity a saved history is bound to */
export function endpointKey(endpoint: AssistantEndpoint): string {
  // anthropic ignores baseUrl in Rust (fixed api.anthropic.com), so a
  // stale baseUrl value must not mint a "different" endpoint
  return endpoint.provider === 'anthropic'
    ? 'anthropic|https://api.anthropic.com/v1'
    : `${endpoint.provider}|${endpoint.baseUrl.replace(/\/+$/, '')}`;
}

export function assistantLocality(endpoint: AssistantEndpoint): 'local' | 'remote' {
  if (endpoint.provider === 'anthropic') return 'remote';
  return isLoopbackUrl(endpoint.baseUrl) ? 'local' : 'remote';
}

export function endpointHost(endpoint: AssistantEndpoint): string {
  if (endpoint.provider === 'anthropic') return 'api.anthropic.com';
  try {
    return new URL(endpoint.baseUrl).host;
  } catch {
    return endpoint.baseUrl || 'no endpoint';
  }
}

/** may material at this level go to a remote provider at all? */
export function remoteAllowed(level: unknown, state: WorkspaceState): boolean {
  const clean = normalizeLevel(level);
  if (clean === 'L0' || clean === 'L1') return true;
  // L2 remote is the synthetic-demo release only, rooted in the whole
  // vault — the same root effectiveLevel uses, never a page's own flag
  return clean === 'L2' && vaultIsSynthetic(state);
}

/**
 * The level a page's material carries into the assistant, or null when
 * the page must not reach a model at any locality: encrypted and
 * unreadable pages are withheld whole (title included), matching
 * search/read/vision's existing guards.
 */
export function pageModelLevel(
  page: PageMeta,
  state: WorkspaceState,
  unreadable: ReadonlySet<string>,
): DataLevel | null {
  if (page.encrypted || unreadable.has(page.id)) return null;
  return effectiveLevel(page, state);
}

/** may this page's material be shown to the model at this locality? */
export function pageVisibleToModel(
  page: PageMeta,
  state: WorkspaceState,
  unreadable: ReadonlySet<string>,
  remote: boolean,
): boolean {
  const level = pageModelLevel(page, state, unreadable);
  if (level === null) return false;
  return !remote || remoteAllowed(level, state);
}

export interface HistoryBinding {
  /** highest level known to be inside the saved history; null = pre-fix/unbound */
  level: DataLevel | null;
  /** endpointKey the history was built against; null = pre-fix/unbound */
  endpoint: string | null;
}

/**
 * A saved history may only be resent to the endpoint it was built
 * against, and remotely only when everything known to be inside it is
 * remote-allowed. Pre-fix history carries no binding (level/endpoint
 * null): it may contain whole L3 pages read locally, so it is never
 * reusable — the caller clears it and says so. Same-endpoint local
 * reuse of a bound history is fine at any level.
 */
export function historyUsable(
  binding: HistoryBinding,
  currentEndpoint: string,
  remote: boolean,
  state: WorkspaceState,
): boolean {
  if (binding.endpoint === null || binding.level === null) return false;
  if (binding.endpoint !== currentEndpoint) return false;
  return !remote || remoteAllowed(binding.level, state);
}

/**
 * Level of assembled model-bound text: the base verdict raised by the
 * shell's carrier scan, so an L1 page quoting L3 verbatim (or carrying
 * it base64/hex-encoded) does not launder it at L1.
 */
export function contentLevel(
  state: WorkspaceState,
  base: DataLevel,
  text: string,
  history: readonly Snapshot[] | null = [],
  unreadable: ReadonlySet<string> = new Set(),
): DataLevel {
  // patrol 1152 P1: deleted wording in history carrier-scans here
  // too; null history (load failed) fails closed at L3
  if (history === null) return 'L3';
  return highestLevel([base, assembledLevel(state, [text], history, unreadable)]);
}

/** generic withheld text: carries no title, id or content of the page */
export function withheldText(level: DataLevel): string {
  return (
    `Withheld: that material is classified ${level} and was not sent to the remote model. ` +
    'L3 never leaves this machine and real L2 needs a local model too. ' +
    'Ask the user to switch to a local model, or work from lower-classified pages.'
  );
}
