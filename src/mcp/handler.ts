// S1 (kimi26): the one wrapper every MCP tool/resource/prompt
// handler runs through — switch re-checked, vault reloaded (no
// stale read surface), and a disclosure line appended before
// anything leaves or changes. If the intent line cannot be
// written, nothing is returned and nothing is mutated (the askAi /
// recordedExport口径). Blocked calls are recorded best-effort with
// a withheld summary: nothing left, so a log failure there does not
// mask the original refusal.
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

/** a read: compute, record, only then hand the result to the caller */
export async function recordedRead<T>(
  vault: McpVaultManager,
  kind: string,
  run: () => Recorded<T> | Promise<Recorded<T>>,
): Promise<T> {
  await vault.prepare();
  let recorded: Recorded<T>;
  try {
    recorded = await run();
  } catch (error) {
    await vault
      .record(kind, 'L3', '', `MCP ${kind}: refused (details withheld)`)
      .catch(() => {});
    throw error;
  }
  await vault.record(kind, recorded.level, recorded.full, recorded.withheld);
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
  await vault.prepare();
  const planned = intent();
  await vault.record(kind, planned.level, planned.full, planned.withheld);
  let value: T;
  try {
    value = await run();
  } catch (error) {
    await vault
      .record(kind, 'L3', '', `MCP ${kind}: refused or failed (details withheld)`)
      .catch(() => {});
    throw error;
  }
  const done = outcome(value);
  try {
    await vault.record(kind, done.level, done.full, done.withheld);
  } catch {
    throw new Error(
      `MCP ${kind} was applied and its intent was recorded, but the outcome ` +
        'disclosure line could not be written. Check the disclosure log in Morrow.',
    );
  }
  return value;
}
