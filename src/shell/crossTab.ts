// Cross-tab conflict notice (demo-closure policy 2, 2026-12-20).
//
// Storage is last-write-wins across tabs (IndexedDB put, no CAS).
// The approved policy keeps that semantics but makes it explicit:
// every tab broadcasts its saves on a BroadcastChannel, and a tab
// that hears another tab save shows a persistent banner instead of
// silently overwriting / being overwritten. Pure message helpers
// here; Shell owns the channel + banner.

export interface TabMessage {
  tabId: string;
  at: number;
}

export const CROSS_TAB_CHANNEL = 'whoop-vault-writes';

export function makeTabMessage(tabId: string, at: number): TabMessage {
  return { tabId, at };
}

export function parseTabMessage(raw: unknown): TabMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<TabMessage>;
  if (typeof m.tabId !== 'string' || !m.tabId) return null;
  if (typeof m.at !== 'number' || !Number.isFinite(m.at)) return null;
  return { tabId: m.tabId, at: m.at };
}

/** Banner text when another tab saved, else null. */
export function crossTabWarning(ownTabId: string, raw: unknown): string | null {
  const msg = parseTabMessage(raw);
  if (!msg || msg.tabId === ownTabId) return null;
  return 'This vault was changed in another tab. Edits are last write wins — saving here will overwrite that tab\u2019s version.';
}
