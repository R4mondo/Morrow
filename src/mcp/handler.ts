// S1 (kimi26): the one wrapper every MCP tool/resource/prompt
// handler runs through — switch re-checked, vault reloaded (no
// stale read surface), and a disclosure line appended before
// anything leaves or changes. If the intent line cannot be
// written, nothing is returned and nothing is mutated (the askAi /
// recordedExport口径). Blocked calls are recorded best-effort with
// a withheld summary: nothing left, so a log failure there does not
// mask the original refusal.
//
// Patrol 1152 P1/P2: prepare() used to run outside the recorded
// try — a switch-off attempt left no line, and prepare's reload
// wrote the registry before any disclosure line existed. Prepare
// now runs inside, its registry write deferred until the call's
// own line lands (vault.flushRegistry), and a disclosure failure
// is a typed error callers must not swallow into a placeholder.
import type { DataLevel } from '../shell/ai';
import type { McpVaultManager } from './vault';

export interface Recorded<T> {
  value: T;
  level: DataLevel;
  /** summary quoted in the log when the level allows it */
  full: string;
  /** summary used when titles/values must be withheld */
  withheld: string;
}

/** the disclosure line itself could not be written; fail closed */
export class DisclosureRecordError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DisclosureRecordError';
  }
}

async function recordOrThrow(
  vault: McpVaultManager,
  kind: string,
  level: DataLevel,
  full: string,
  withheld: string,
): Promise<void> {
  try {
    await vault.record(kind, level, full, withheld);
  } catch (error) {
    throw new DisclosureRecordError(
      `MCP ${kind} refused: the disclosure line could not be written ` +
        `(${error instanceof Error ? error.message : String(error)}). Nothing was disclosed or changed.`,
      { cause: error },
    );
  }
}

async function recordRefusal(vault: McpVaultManager, kind: string, what: string): Promise<void> {
  await vault.record(kind, 'L3', '', `MCP ${kind}: ${what} (details withheld)`).catch(() => {});
}

/** patrol 1412 P1: a registry flush failure after the disclosure
 * line landed is still a disclosure-surface failure — type it so
 * callers that rethrow DisclosureRecordError do not swallow it */
async function flushOrThrow(vault: McpVaultManager, kind: string): Promise<void> {
  try {
    await vault.flushRegistry();
  } catch (error) {
    throw new DisclosureRecordError(
      `MCP ${kind} was recorded, but the registry flush failed ` +
        `(${error instanceof Error ? error.message : String(error)}).`,
      { cause: error },
    );
  }
}

/** a read: compute, record, only then hand the result to the caller */
export async function recordedRead<T>(
  vault: McpVaultManager,
  kind: string,
  run: () => Recorded<T> | Promise<Recorded<T>>,
): Promise<T> {
  let recorded: Recorded<T>;
  try {
    await vault.prepare();
    recorded = await run();
  } catch (error) {
    await recordRefusal(vault, kind, 'refused');
    throw error;
  }
  await recordOrThrow(vault, kind, recorded.level, recorded.full, recorded.withheld);
  await flushOrThrow(vault, kind);
  return recorded.value;
}

/**
 * a mutation: intent line first, outcome line after. An outcome
 * line that cannot be written is surfaced, never silent — the
 * change landed and the intent line already proves the attempt.
 */
export async function recordedMutation<T>(
  vault: McpVaultManager,
  kind: string,
  intent: () => Omit<Recorded<never>, 'value'>,
  run: () => Promise<T>,
  outcome: (value: T) => Omit<Recorded<never>, 'value'>,
): Promise<T> {
  let planned: Omit<Recorded<never>, 'value'>;
  try {
    await vault.prepare();
    planned = intent();
  } catch (error) {
    await recordRefusal(vault, kind, 'refused');
    throw error;
  }
  await recordOrThrow(vault, kind, planned.level, planned.full, planned.withheld);
  await flushOrThrow(vault, kind);
  let value: T;
  try {
    value = await run();
  } catch (error) {
    await recordRefusal(vault, kind, 'refused or failed');
    throw error;
  }
  const done = outcome(value);
  try {
    await vault.record(kind, done.level, done.full, done.withheld);
  } catch {
    throw new DisclosureRecordError(
      `MCP ${kind} was applied and its intent was recorded, but the outcome ` +
        'disclosure line could not be written. Check the disclosure log in Morrow.',
    );
  }
  return value;
}
