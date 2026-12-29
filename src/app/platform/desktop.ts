import { tauriBridge } from './tauri';
import { gatedVaultApi } from './vaultGate';

export interface CloudFolder {
  provider: string;
  path: string;
}

export interface DesktopVaultApi {
  state(): Promise<{
    current: string | null;
    recent: Array<{ path: string; name: string; exists: boolean }>;
  }>;
  choose(start?: string): Promise<string | null>;
  // the folders cloud apps sync on this computer, and the one the open vault is in
  cloud(): Promise<{ folders: CloudFolder[]; inside: CloudFolder | null }>;
  copyInto(dir: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  createDefault(): Promise<string>;
  select(dir: string): Promise<{ ok: boolean; error?: string }>;
  forget(dir: string): Promise<void>;
  // the vaults known to morrow in the order to list them
  reorder?(order: string[]): Promise<void>;
  open(): Promise<{ ok: boolean; root: string | null }>;
  close(): Promise<void>;
  scan(): Promise<unknown>;
  apply(ops: unknown): Promise<unknown>;
  readText(path: string): Promise<string | null>;
  readBytes(path: string): Promise<Uint8Array | null>;
  // patrol 1732 P2: bounded prefix read for stored-name headers
  readBytesPrefix?(path: string, maxBytes: number): Promise<Uint8Array | null>;
  createFile(path: string, data: ArrayBuffer): Promise<void>;
  // writes over a file that is already there, such as a pdf highlighted in morrow
  replaceFile?(path: string, data: ArrayBuffer): Promise<void>;
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<Array<{ path: string; size: number; mtime: number }>>;
  reveal(path?: string): Promise<void>;
  openFile(path: string): Promise<boolean>;
  openLink?(href: string, pagePath: string | null): Promise<boolean>;
  copyImage(path: string): Promise<boolean>;
  onChanges(listener: (changes: unknown) => void): () => void;
  manifest(): Promise<Record<string, string>>;
  // which of these paths sync leaves alone, by this vault's .morrowignore or another computer's
  syncIgnored?(other: string, paths: string[]): Promise<string[]>;
  identity(): Promise<{ id: string; name: string }>;
  // the name the open vault shows, kept in the vault. an empty one goes back to the folder's name
  rename?(name: string): Promise<{ name: string }>;
  readSynced(path: string): Promise<string | null>;
  writeSynced(
    path: string,
    data: string,
    expect: string | null,
  ): Promise<{ ok: boolean; code?: string; message?: string }>;
  prepareCopy(dir: string, vaultId: string): Promise<{ ok: boolean; error?: string }>;
  syncBase(peerId: string): Promise<Record<string, string>>;
  saveSyncBase(peerId: string, files: Record<string, string>): Promise<void>;
}

export interface SyncPeer {
  id: string;
  name: string;
  online: boolean;
  reachable: boolean;
  lastSync: number | null;
  // heard on the network just now, and the version of morrow it said it runs. 1.x never says
  seen?: boolean;
  version?: string | null;
}

export interface SyncStatus {
  enabled: boolean;
  name: string;
  deviceId: string;
  version?: string;
  // where another computer can reach this one, typed in there when the two can't find each other
  addresses?: string[];
  port?: number;
  pairingCode: string | null;
  peers: SyncPeer[];
  // computers nearby waiting to be paired
  waiting: Array<{ id: string; name: string; address: string; port: number; version?: string | null }>;
}

export type SyncEvent =
  | { type: 'pull-requested'; peerId: string }
  | { type: 'paired'; peerId: string; name: string }
  | { type: 'changed' };

export interface DesktopSyncApi {
  status(): Promise<SyncStatus>;
  enable(enabled: boolean): Promise<void>;
  setName(name: string): Promise<void>;
  startPairing(): Promise<string>;
  stopPairing(): Promise<void>;
  pair(
    target: { id?: string; address: string; port?: number },
    code: string,
  ): Promise<{ ok: boolean; error?: string; name?: string }>;
  forget(id: string): Promise<void>;
  request(peerId: string, payload: Record<string, unknown>): Promise<unknown>;
  mark(peerId: string): Promise<void>;
  onEvent(listener: (event: SyncEvent) => void): () => void;
}

export type AssistantProviderId = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'groq' | 'custom';

export interface AssistantSettings {
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  hasKey: boolean;
  keyStorage: 'system' | 'session';
  providers: Array<{
    id: AssistantProviderId;
    label: string;
    baseUrl: string;
    needsKey: boolean;
    defaultModel: string;
    keyUrl: string;
  }>;
}

export interface AssistantToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// a picture sent to the assistant, its bytes in base64
export interface AssistantImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  data: string;
}

export type AssistantTurnResult =
  | {
      ok: true;
      // the conversation as the provider keeps it, sent back unchanged with the next turn
      history: unknown[];
      text: string;
      toolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }>;
      stop: 'done' | 'tools' | 'refusal' | 'length';
      model: string;
      // what was searched for on the web during the turn, by the provider itself
      searches?: string[];
    }
  | { ok: false; error: string };

// the optional assistant, its key never leaves the main process
export interface DesktopAssistantApi {
  settings(): Promise<AssistantSettings>;
  configure(patch: {
    provider?: AssistantProviderId;
    model?: string;
    baseUrl?: string;
    key?: string | null;
  }): Promise<AssistantSettings>;
  models(): Promise<{ ok: boolean; models: string[]; error?: string }>;
  turn(request: {
    id: string;
    history: unknown[];
    add:
      | { kind: 'user'; text: string; images?: AssistantImage[] }
      | {
          kind: 'tools';
          results: Array<{ id: string; content: string; isError: boolean }>;
          text?: string;
          images?: AssistantImage[];
        };
    system: string;
    tools: AssistantToolSpec[];
    options?: { webSearch?: boolean; reasoning?: boolean };
    /** P0-1 (kimi26): classification verdict for everything in this
     *  turn (history included); the native side re-checks it against
     *  the endpoint it will actually call and refuses above-level
     *  remote sends even if this layer is bypassed */
    egress: { level: 'L0' | 'L1' | 'L2' | 'L3'; synthetic: boolean };
  }): Promise<AssistantTurnResult>;
  cancel(id: string): Promise<void>;
}

export interface UpdateInfo {
  version: string;
  notes: string;
  url: string;
  // windows installs and linux appimages update themselves, the rest open the release page
  installable: boolean;
}

export interface DesktopUpdatesApi {
  check(): Promise<{ ok: true; update: UpdateInfo | null } | { ok: false; error: string }>;
  install(): Promise<{ ok: true } | { ok: false; error: string }>;
  onProgress(listener: (share: number) => void): () => void;
}

export interface McpLaunch {
  command: string;
  script: string;
  available: boolean;
}

export interface DesktopMcpApi {
  launch(): Promise<McpLaunch>;
  setEnabled(enabled: boolean): Promise<boolean>;
  isEnabled(): Promise<boolean>;
}

export interface BackgroundSettings {
  launchAtStartup: boolean;
  startMinimized: boolean;
  quickCapture: boolean;
}


export interface DesktopBridge {
  assistant?: DesktopAssistantApi;
  updates?: DesktopUpdatesApi;
  mcp?: DesktopMcpApi;
  vault?: DesktopVaultApi;
  sync?: DesktopSyncApi;
  platform: string;
  version: string;
  dataPath: string;
  onCommand(listener: (id: string) => void): () => void;
  onZoom?(listener: (percent: number) => void): () => void;
  // the colour of the page, for the window behind it
  setTheme(theme: 'light' | 'dark', color?: string): void;
  // the native window buttons of the electron versions, which took the colours under them
  paintTitleBar?(color: string, symbolColor: string): void;
  openExternal(url: string): Promise<void>;
  showDataFolder(): Promise<void>;
  writeAutoBackup(json: string): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  showBackupsFolder(): Promise<void>;
  notify?(title: string, body: string, pageId: string | null): void;
  exportPdf(name: string): Promise<{ ok: true; path: string } | { ok: false; error: string | null }>;
  exportPng?(
    name: string,
    area: { x: number; y: number; width: number; height: number },
  ): Promise<{ ok: true; path: string } | { ok: false; error: string | null }>;
  copyText(text: string): Promise<boolean> | void;
  copyRich?(text: string, html: string): Promise<boolean>;
  // pictures, sound and video copied in the file manager, which the web view only names
  clipboardFiles?(): Promise<File[]>;
  // a link or words another app shared with morrow on a phone, once
  takeShared?(): Promise<{ text: string | null; files: File[] }>;
  setSpellcheck?(enabled: boolean): void;
  // an .ics calendar by its address, https or webcal. Astra R3:
  // maxBytes is a receiving-stage hard ceiling — a native fetcher
  // must stream and stop past it, not buffer the whole body first.
  // In this (Whoop/Tauri) build no fetcher is registered at all
  // (src-tauri/src/lib.rs: calendar fetcher deliberately omitted,
  // tauri.ts provides no fetchCalendar), so remote ICS is
  // unreachable here; the ceiling binds any bridge that adds one,
  // and calendars.ts re-checks received bytes regardless.
  fetchCalendar?(url: string, maxBytes: number): Promise<string>;
  // a picture file another app put among the words it copied, by its file:// address
  readPastedPicture?(src: string): Promise<Uint8Array | null>;
  // the languages spelling is checked in: the ones picked, and the system's own for when none are
  spellLanguages?(): Promise<{ chosen: string[]; system: string[]; automatic: boolean; own?: boolean }>;
  // true when they only apply once morrow opens again
  setSpellLanguages?(languages: string[]): Promise<boolean>;
  // morrow's own spelling, where the web view checks one language only: the words no language picked knows,
  // what one might have meant, and a word to always take as right
  spellCheck?(words: string[]): Promise<{ wrong: string[]; missing: string[] }>;
  spellSuggest?(word: string): Promise<string[]>;
  spellAdd?(word: string): Promise<void>;
  // opening with the computer, perhaps minimized, and the quick capture box from any app
  backgroundSettings?(): Promise<BackgroundSettings>;
  setBackgroundSettings?(settings: BackgroundSettings): Promise<void>;
  // the quick capture box: a note from it, sent to the main window, and the box put away
  captureSubmit?(text: string): Promise<void>;
  hideCapture?(): Promise<void>;
  onCaptureText?(listener: (text: string) => void): () => void;
  // a file made in the app, saved where the person picks. the webview has no downloads of its own
  saveFile?(
    name: string,
    data: ArrayBuffer,
  ): Promise<{ ok: true; path: string } | { ok: false; error: string | null }>;
}

declare global {
  interface Window {
    morrow?: DesktopBridge;
  }
}

// the bridge morrow's native side gives the page, absent when running in a browser
export const desktop: DesktopBridge | null =
  typeof window !== 'undefined' ? (window.morrow ?? tauriBridge()) : null;
// patrol 1532 V1: every relative-path vault call in the app goes
// through this one object, so the switch seal covers direct
// callers (calendars, disclosure via the session bridge, …) too
if (desktop?.vault) desktop.vault = gatedVaultApi(desktop.vault);
if (desktop && typeof window !== 'undefined') window.morrow = desktop;

// a file in the open vault, or a picture or video elsewhere on the computer, as an address the page can load.
// the webviews of windows and android have no addresses of their own kind, there they look like a website on
// this computer
export function nativeFileUrl(kind: 'vault' | 'local', encodedPath: string): string {
  return desktop?.platform === 'win32' || desktop?.platform === 'android'
    ? `http://morrow-file.localhost/${kind}/${encodedPath}`
    : `morrow-file://localhost/${kind}/${encodedPath}`;
}

// a phone or tablet: no window to manage, and folders elsewhere on the device are not plain paths, so
// vaults live in the app's own storage and come from a computer over sync
export const isMobile = desktop?.platform === 'android' || desktop?.platform === 'ios';
// android can open a folder that is already on the phone, once it is allowed to read all files
export const canOpenFolders = !isMobile || desktop?.platform === 'android';

export const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(desktop?.platform === 'darwin' ? 'Mac' : navigator.platform);

type Rgba = [number, number, number, number];

// colours as css gives them: rgb() from computed styles, and the #hex the theme's variables are written in
function parseColor(value: string): Rgba | null {
  const text = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (short) return [...short.slice(1, 4).map((digit) => parseInt(digit + digit, 16)), 1] as Rgba;
  if (long) return [...long.slice(1, 4).map((pair) => parseInt(pair, 16)), 1] as Rgba;
  const match = /^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)$/.exec(text);
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] === undefined ? 1 : Number(match[4]),
  ];
}

function over(top: Rgba, below: Rgba): Rgba {
  const mix = (index: number) => top[index]! * top[3] + below[index]! * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

function hex([r, g, b]: Rgba): string {
  return `#${[r, g, b].map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

// the colour the app shows right under the window's own buttons, with any dialog's scrim left out
function colorUnderButtons(): Rgba {
  const root = getComputedStyle(document.documentElement);
  const layers: Rgba[] = [];
  for (const element of document.elementsFromPoint(window.innerWidth - 4, 4)) {
    if (element.closest('.dialog-backdrop, [role="dialog"]')) continue;
    const color = parseColor(getComputedStyle(element).backgroundColor);
    if (!color || color[3] === 0) continue;
    layers.push(color);
    if (color[3] === 1) break;
  }
  const base = parseColor(root.getPropertyValue('--bg')) ?? [255, 255, 255, 1];
  return layers.reduceRight<Rgba>((below, top) => over(top, below), [base[0], base[1], base[2], 1]);
}

// the window's own buttons match the bar they sit in, and darken with the rest of the window while a
// dialog is open. they are only repainted when their colour really changes, windows redraws them each time
// dialogs whose scrim has finished fading in
let dialogsOpen = 0;
let painted = '';
let frame = 0;
function paintTitleBar(): void {
  if (!desktop?.paintTitleBar || desktop.platform === 'darwin' || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const root = getComputedStyle(document.documentElement);
    let color = colorUnderButtons();
    let symbols = parseColor(root.getPropertyValue('--text-muted')) ?? [107, 102, 93, 1];
    const scrim = dialogsOpen > 0 ? parseColor(root.getPropertyValue('--scrim')) : null;
    if (scrim) {
      color = over(scrim, color);
      symbols = over(scrim, symbols);
    }
    const key = `${hex(color)} ${hex(symbols)}`;
    if (key === painted) return;
    painted = key;
    desktop?.paintTitleBar?.(hex(color), hex(symbols));
  });
}

let watching = false;
// repaints when the theme changes or the bar under the buttons does, such as tabs appearing
export function watchTitleBar(): void {
  if (watching || !desktop?.paintTitleBar || desktop.platform === 'darwin') return;
  watching = true;
  new MutationObserver(paintTitleBar).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'style'],
    childList: true,
    subtree: true,
  });
  window.addEventListener('resize', paintTitleBar);
  paintTitleBar();
}

// the scrim fades in, so the buttons darken once it has, rather than a moment before the rest of the window
const SCRIM_FADE_MS = 120;
export function dialogOpened(): () => void {
  let state: 'fading' | 'dim' | 'closed' = 'fading';
  setTimeout(() => {
    if (state !== 'fading') return;
    state = 'dim';
    dialogsOpen++;
    paintTitleBar();
  }, SCRIM_FADE_MS);
  return () => {
    if (state === 'dim') dialogsOpen--;
    state = 'closed';
    paintTitleBar();
  };
}

// the desktop app copies through the native side, which works whether or not the window has focus. the web
// clipboard needs a focused page, so it is only the fallback
export async function copyText(text: string): Promise<boolean> {
  try {
    if (desktop?.copyText && (await desktop.copyText(text)) !== false) return true;
  } catch {
    // falls back to the web clipboard
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// S11: the disclosure label for an external open — scheme and host
// only; path, query and mailto address/subject can carry case wording
// and never enter the exported log
export function externalLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'mailto:'
      ? 'external link (mailto)'
      : `external link (${parsed.protocol}//${parsed.host})`;
  } catch {
    return 'external link';
  }
}

// S11: an external link is egress — the full URL (which can carry
// case wording in its path/query) leaves to the browser/mail client.
// Confirm showing exactly what will open, record the intent in the
// disclosure log, and only then open; a broken log opens nothing.
export function openExternal(url: string): void {
  if (!/^(https?:|mailto:)/i.test(url)) return;
  if (typeof window !== 'undefined' && !window.confirm(`Open this link outside Morrow?\n\n${url}`))
    return;
  // 1352r: popup blockers only honour window.open inside the click
  // gesture, and the disclosure record is async — claim a blank tab
  // now (no URL leaves yet) and navigate it only after the record
  // lands; a refused record closes it. Desktop and mailto keep the
  // direct path (no tab to claim).
  const tab =
    !desktop && /^https?:/i.test(url) && typeof window !== 'undefined'
      ? window.open('', '_blank')
      : null;
  if (tab) tab.opener = null;
  void (async () => {
    const { recordedEgress } = await import('./recordedSave');
    const opened = await recordedEgress(externalLinkLabel(url), async () => {
      if (desktop) await desktop.openExternal(url);
      else if (tab) tab.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    });
    if (!opened) tab?.close();
  })();
}
