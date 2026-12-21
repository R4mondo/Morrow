// wave9: Morrow-side file egress (.ics, canvas PNG, attachment
// download, backup, page/all-markdown/site exports) used to save with
// no disclosure record at all — only the Whoop shell's own exports
// were two-phase recorded (wave8). Every Morrow save now goes through
// the same recordedExport: the intent line is appended and awaited
// before the save dialog, so a broken/unwritable log means nothing
// leaves (fail-closed), and the outcome line records saved vs
// cancelled. The summary names only the export kind, never the
// filename: filenames carry page titles, and at L3 (every unmarked
// page) titles are withheld from the exported log (wave8). Backup
// stays a faithful vault copy — recorded here, never stripped.
import { disclosureLogForSession, recordedExport } from '../../shell/disclosure';
import type { DisclosureLog } from '../../shell/disclosure';
import { toast } from '../ui';
import { getSession } from '../workspace';
import { saveFile } from './files';

export interface RecordedSaveDeps {
  /** export kind for the log line, e.g. 'calendar (.ics)'; never a title */
  label?: string;
  log?: DisclosureLog;
  save?: (name: string, content: BlobPart, type: string) => Promise<boolean>;
  notify?: (message: string) => void;
  /**
   * outcome word when the save returns false; default 'cancelled'
   * (a save dialog the user backed out of). Egress with no cancel
   * path — automatic backup — passes 'failed' (口径5, kimi26).
   */
  failureWord?: string;
  /**
   * Patrol 1652: decoration-only imports (custom emoji) may run
   * before/without a workspace session — no session means no log to
   * record into and must not block the feature. A session whose log
   * is broken still fails closed; only the absent-session case is
   * optional.
   */
  optionalLog?: boolean;
  /** overrides for the two user notices, when "export" is the wrong noun */
  notices?: {
    blocked?: (error: unknown) => string;
    outcomeUnrecorded?: string;
  };
}

// B6: the same per-session instance the shell and assistant use —
// a second instance serialised only through Web Locks, and where
// locks are unavailable concurrent appends could silently drop a line
function morrowLog(): DisclosureLog {
  return disclosureLogForSession(getSession());
}

const extensionOf = (name: string) => {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return match ? `file (.${match[1]!.toLowerCase()})` : 'file';
};

/**
 * Two-phase recorded save. Resolves whether the file was saved.
 * Intent-append failure: nothing is saved and the user is told.
 * Outcome-append failure: the file may exist, the intent line proves
 * the egress, and the user is told that too.
 */
export async function recordedSaveFile(
  name: string,
  content: BlobPart,
  type: string,
  deps: RecordedSaveDeps = {},
): Promise<boolean> {
  return recordedEgress(deps.label ?? extensionOf(name), () => (deps.save ?? saveFile)(name, content, type), deps);
}

/** Same two-phase record for egress that is not a saveFile (PDF print, clipboard). */
export async function recordedEgress(
  label: string,
  save: () => Promise<boolean>,
  deps: RecordedSaveDeps = {},
): Promise<boolean> {
  const notify = deps.notify ?? ((message: string) => toast(message, { tone: 'error' }));
  try {
    const result = await recordedExport(
      deps.log ?? morrowLog(),
      `Export started (Morrow): ${label} (filename withheld)`,
      // a throwing save is a failed/cancelled save, never an intent failure
      async () => save().catch(() => false),
      (saved) =>
        saved
          ? `Export saved (Morrow): ${label} (filename withheld)`
          : `Export ${deps.failureWord ?? 'cancelled'} (Morrow): ${label} (filename withheld)`,
    );
    if (!result.outcomeRecorded)
      notify(
        deps.notices?.outcomeUnrecorded ??
          'The file was saved, but the export outcome could not be recorded — the export intent line is in the disclosure log.',
      );
    return result.saved;
  } catch (error) {
    notify(
      deps.notices?.blocked?.(error) ??
        `Export blocked: the disclosure intent line could not be recorded (${error instanceof Error ? error.message : String(error)}). Nothing was exported.`,
    );
    return false;
  }
}

/**
 * Patrol 0952-11: the old Morrow import entrances (markdown/archive,
 * backup restore, csv, .ics, attachment store) recorded nothing —
 * what entered the vault, and when, left no disclosure trace, unlike
 * the shell's exhibit import. Same two-phase discipline as egress:
 * the intent line is appended and awaited before anything is read
 * into the vault, so an unwritable log imports nothing
 * (fail-closed); the outcome line carries counts only, never a
 * filename or title (imported material is unmarked/L3 until the
 * user classifies it). `run` resolves a counts-only detail string,
 * or null when nothing was imported (cancelled/empty); a throw
 * records outcome=failed and rethrows for the caller's own notice.
 */
export async function recordedImport(
  label: string,
  run: () => Promise<string | null>,
  deps: RecordedSaveDeps = {},
): Promise<string | null> {
  let log: DisclosureLog;
  try {
    log = deps.log ?? morrowLog();
  } catch (error) {
    if (deps.optionalLog && !deps.log) return run();
    throw error;
  }
  const notify = deps.notify ?? ((message: string) => toast(message, { tone: 'error' }));
  try {
    await log.append('user', 'import', `Import started (Morrow): ${label} (source names withheld)`);
  } catch (error) {
    throw new Error(
      `Import blocked: the disclosure intent line could not be recorded (${error instanceof Error ? error.message : String(error)}). Nothing was imported.`,
      { cause: error },
    );
  }
  let detail: string | null;
  try {
    detail = await run();
  } catch (error) {
    try {
      await log.append('user', 'import', `Import failed (Morrow): ${label} (source names withheld)`);
    } catch {
      notify('The import failed, and its outcome could not be recorded — the import intent line is in the disclosure log.');
    }
    throw error;
  }
  try {
    await log.append(
      'user',
      'import',
      detail === null
        ? `Import finished, nothing imported (Morrow): ${label} (source names withheld)`
        : `Import finished (Morrow): ${label} — ${detail} (source names withheld)`,
    );
  } catch {
    notify('The import finished, but its outcome could not be recorded — the import intent line is in the disclosure log.');
  }
  return detail;
}

/**
 * Patrol 1012: copy exits (link, block link with page title, AI
 * answer, citation title) wrote the clipboard with no record, while
 * attachment-image copy was two-phase recorded. Clipboard is egress:
 * intent first, a broken log copies nothing, outcome saved/failed.
 * The summary names only the copy kind, never the copied text.
 */
export async function recordedCopy(
  label: string,
  copy: () => Promise<boolean>,
  deps: RecordedSaveDeps = {},
): Promise<boolean> {
  const notify = deps.notify ?? ((message: string) => toast(message, { tone: 'error' }));
  try {
    const result = await recordedExport(
      deps.log ?? morrowLog(),
      `Copy started (Morrow): ${label} (copied text withheld)`,
      async () => copy().catch(() => false),
      (copied) =>
        copied
          ? `Copy finished (Morrow): ${label} (copied text withheld)`
          : `Copy failed (Morrow): ${label} (copied text withheld)`,
    );
    if (!result.outcomeRecorded)
      notify('Copied, but the copy outcome could not be recorded — the copy intent line is in the disclosure log.');
    return result.saved;
  } catch (error) {
    notify(
      `Copy blocked: the disclosure intent line could not be recorded (${error instanceof Error ? error.message : String(error)}). Nothing was copied.`,
    );
    return false;
  }
}
