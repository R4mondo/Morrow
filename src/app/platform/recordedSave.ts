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
import {
  DISCLOSURE_ANCHOR_FILE,
  DISCLOSURE_FILE,
  DisclosureLog,
  recordedExport,
} from '../../shell/disclosure';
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
  /** overrides for the two user notices, when "export" is the wrong noun */
  notices?: {
    blocked?: (error: unknown) => string;
    outcomeUnrecorded?: string;
  };
}

// one log instance for the Morrow side; appends serialise across
// instances/tabs via Web Locks + the re-read retry in DisclosureLog
let sharedLog: DisclosureLog | null = null;
function morrowLog(): DisclosureLog {
  sharedLog ??= new DisclosureLog({
    read: () => getSession().readMeta(DISCLOSURE_FILE),
    write: (text) => getSession().writeMeta(DISCLOSURE_FILE, text),
    readAnchor: () => getSession().readMeta(DISCLOSURE_ANCHOR_FILE),
    writeAnchor: (text) => getSession().writeMeta(DISCLOSURE_ANCHOR_FILE, text),
  });
  return sharedLog;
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
