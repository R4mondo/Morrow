import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/source-serif-4/index.css';
import '@fontsource-variable/source-serif-4/wght-italic.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import './app/styles/tokens.css';
import './app/styles/app.css';
import './app/styles/editor.css';
import './app/styles/features.css';
import './app/styles/color.css';
import './app/styles/palettes.css';
import './app/styles/blocks.css';
import 'katex/dist/katex.min.css';
import { StrictMode, Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from './app/platform/desktop';
import { resolvedTheme, getPreferences } from './app/platform/preferences';

// The two shells and the desktop-only boot helpers are lazy chunks: the web
// demo's first screen should not pay for the old shell, and the desktop app
// should not pay for the demo seed. Only the branch taken is downloaded.
const App = lazy(() => import('./app/App').then((m) => ({ default: m.App })));
const Shell = lazy(() => import('./shell/Shell').then((m) => ({ default: m.Shell })));
const VaultChooser = lazy(() =>
  import('./app/components/VaultChooser').then((m) => ({ default: m.VaultChooser })),
);
const QuickCaptureWindow = lazy(() =>
  import('./app/components/QuickCaptureWindow').then((m) => ({ default: m.QuickCaptureWindow })),
);
const Logo = lazy(() => import('./app/components/primitives').then((m) => ({ default: m.Logo })));

const WHOOP_SHELL = import.meta.env.VITE_WHOOP_SHELL === '1';
// index.html is shared with the desktop app; the demo build names itself
// neutral title: whether the open vault is the synthetic demo is
// shown in-app from the vault itself, never hardcoded here
if (WHOOP_SHELL) document.title = 'Whoop Whoop';

type BootState =
  | { kind: 'loading' }
  | { kind: 'desktopOnly' }
  | { kind: 'error'; message: string }
  | { kind: 'choose'; legacy: number }
  | { kind: 'ready'; webDemo?: { persistent: boolean } };

// the theme is applied before react renders so there is no flash
document.documentElement.dataset.theme = resolvedTheme(getPreferences().theme);
document.documentElement.dataset.accent = getPreferences().accent;
document.documentElement.dataset.colorful = getPreferences().colorful ? 'true' : 'false';
// the desktop window has no title bar, styles use this to make room for the native buttons
if (desktop) document.documentElement.dataset.desktop = desktop.platform;
// the window never scrolls, only the panes inside it. scrolling a heading or a find match into view
// would otherwise also scroll the window and push the tab bar off the top
window.addEventListener('scroll', () => {
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
});

// set only on the web demo path, for the Reset button
let resetDemo: (() => Promise<void>) | null = null;

async function openWebDemoWorkspace(): Promise<BootState> {
  // no login, no folder to choose: seed (or reopen) the synthetic Aldermere
  // case in IndexedDB and land in the five screens. See shell/webDemo.ts.
  const [{ openWebDemo, resetWebDemo }, { setSession }] = await Promise.all([
    import('./shell/webDemo'),
    import('./app/workspace'),
  ]);
  const demo = await openWebDemo();
  setSession(demo.session);
  resetDemo = () => resetWebDemo(demo.session);
  return { kind: 'ready', webDemo: { persistent: demo.persistent } };
}

async function openWorkspace(): Promise<BootState> {
  // morrow is a desktop app, pages are files in a folder the person chooses.
  // the one exception is the Whoop Whoop web demo build, which seeds its
  // synthetic case into the browser instead (never a real vault).
  if (!desktop?.vault) return WHOOP_SHELL ? openWebDemoWorkspace() : { kind: 'desktopOnly' };
  const [
    { sampleCommands },
    { emptyOldTrash },
    { startRecurring },
    { startReminders },
    { startFormulaAlerts },
    { WorkspaceSession },
    { VaultRepository },
    { commitEditors },
    { COPY_LEGACY_KEY, copyLegacyInto, legacyPageCount },
    { newId },
    { desktopVaultBridge },
    { toast },
    { setSession },
  ] = await Promise.all([
    import('./core/sample'),
    import('./app/operations'),
    import('./app/recurring'),
    import('./app/reminders'),
    import('./app/formulaAlerts'),
    import('./storage/session'),
    import('./storage/vaultRepository'),
    import('./app/editor/commits'),
    import('./app/legacy'),
    import('./app/platform/files'),
    import('./app/platform/vault'),
    import('./app/ui'),
    import('./app/workspace'),
  ]);
  const vault = await desktop.vault.open();
  if (!vault.ok || !vault.root) return { kind: 'choose', legacy: await legacyPageCount().catch(() => 0) };
  const repository = new VaultRepository(desktopVaultBridge(desktop.vault, vault.root), newId);
  const opened = await WorkspaceSession.open(repository);
  if (!opened.ok) return { kind: 'error', message: opened.error };
  const session = opened.value;
  session.beforeExternal = commitEditors;
  const copyLegacy = sessionStorage.getItem(COPY_LEGACY_KEY) === '1';
  sessionStorage.removeItem(COPY_LEGACY_KEY);
  if (copyLegacy) {
    const copied = await copyLegacyInto(session);
    if (copied.ok && copied.value > 0)
      toast(
        `Copied ${copied.value} page${copied.value === 1 ? '' : 's'} from the earlier version into this folder. The original copy was left as it was.`,
        { durationMs: 12_000 },
      );
    else if (!copied.ok)
      toast(`Your earlier pages could not be copied: ${copied.error}`, { tone: 'error', durationMs: 12_000 });
  } else if (session.firstRun && !sessionStorage.getItem('morrow.syncAfterOpen')) {
    // a folder about to be filled from another computer never gets the welcome guide
    const seeded = session.executeAll(sampleCommands(newId, Date.now()));
    if (seeded.ok) await session.flush();
  }
  await session.markInitialized();
  setSession(session);
  startRecurring();
  emptyOldTrash();
  startReminders();
  startFormulaAlerts();
  setInterval(() => emptyOldTrash(), 6 * 60 * 60 * 1000);
  if (session.problems.length > 0) {
    console.warn('Morrow could not read some stored records:', session.problems);
    toast(
      `${session.problems.length} item${session.problems.length === 1 ? '' : 's'} could not be read and ${session.problems.length === 1 ? 'was' : 'were'} left untouched.`,
      {
        tone: 'error',
        durationMs: 12_000,
      },
    );
  }
  return { kind: 'ready' };
}

const fail = (error: unknown): BootState => ({ kind: 'error', message: String(error) });

// booting runs once even when strict mode mounts twice
let booting: Promise<BootState> | null = null;
function bootOnce(): Promise<BootState> {
  booting ??= openWorkspace().catch(fail);
  return booting;
}

function Boot() {
  const [state, setState] = useState<BootState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    void bootOnce().then((next) => !cancelled && setState(next));
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.kind === 'ready') {
    if (!WHOOP_SHELL)
      return (
        <Suspense fallback={null}>
          <App />
        </Suspense>
      );
    const webDemo = state.webDemo
      ? {
          persistent: state.webDemo.persistent,
          onReset: () => {
            void resetDemo?.()
              .then(() => window.location.reload())
              .catch((error: unknown) =>
                window.alert(
                  `The demo could not be reset (${error instanceof Error ? error.message : String(error)}). Close other tabs with this demo open and try again.`,
                ),
              );
          },
        }
      : undefined;
    return (
      <Suspense fallback={<div className="boot">{WHOOP_SHELL && <p className="boot-text">Opening the demo case…</p>}</div>}>
        <Shell webDemo={webDemo} />
      </Suspense>
    );
  }
  if (state.kind === 'choose')
    return (
      <Suspense fallback={null}>
        <VaultChooser legacy={state.legacy} />
      </Suspense>
    );
  return (
    <div className="boot">
      <Suspense fallback={null}>
        <Logo size={36} />
      </Suspense>
      {state.kind === 'loading' && (
        <p className="boot-text">{WHOOP_SHELL && !desktop?.vault ? 'Opening the demo case…' : 'Opening your workspace'}</p>
      )}
      {state.kind === 'desktopOnly' && (
        <>
          <h1>Morrow is a desktop app</h1>
          <p className="boot-text">Download it for Windows, macOS or Linux to open your notes.</p>
        </>
      )}
      {state.kind === 'error' && (
        <>
          <h1>Morrow could not open your workspace</h1>
          <p className="boot-text">{state.message}</p>
          <p className="boot-text muted">Nothing in the folder has been changed.</p>
          <div className="button-row">
            <button type="button" className="button primary" onClick={() => window.location.reload()}>
              Try again
            </button>
            {desktop?.vault && (
              <button type="button" className="button" onClick={() => setState({ kind: 'choose', legacy: 0 })}>
                Open another folder
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

declare global {
  interface Window {
    __MORROW_CAPTURE__?: boolean;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.__MORROW_CAPTURE__ ? (
      <Suspense fallback={null}>
        <QuickCaptureWindow />
      </Suspense>
    ) : (
      <Boot />
    )}
  </StrictMode>,
);
