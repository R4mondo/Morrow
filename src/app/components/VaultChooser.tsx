import { FolderOpen, FolderPlus, History } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import { canOpenFolders, desktop } from '../platform/desktop';
import { chooseVaultFolder, createVault, switchVault } from '../vaults';
import { Logo } from './primitives';

// the first screen of the desktop app when no folder is chosen yet
export function VaultChooser({ legacy }: { legacy: number }) {
  const { t, tp } = useTranslation();
  const [recent, setRecent] = useState<Array<{ path: string; name: string; exists: boolean }>>([]);
  const [copy, setCopy] = useState(legacy > 0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const options = { copyLegacy: copy && legacy > 0 };

  // one vault operation at a time: creating makes a real folder and every
  // path ends in a reload, so a second click must not race the first. a
  // failure settles back to a working chooser
  const run = (action: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void action().finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };

  useEffect(() => {
    void desktop?.vault?.state().then((state) => setRecent(state.recent.filter((item) => item.exists)));
  }, []);

  return (
    <div className="boot vault-chooser">
      <Logo size={36} />
      <h1>{t('vaultChooser.title')}</h1>
      <p className="boot-text">{t('vaultChooser.body')}</p>
      {legacy > 0 && (
        <label className="vault-legacy">
          <input type="checkbox" checked={copy} disabled={busy} onChange={(event) => setCopy(event.target.checked)} />
          <span>{tp('vaultChooser.legacyNotice', legacy)}</span>
        </label>
      )}
      <div className="vault-actions">
        <button type="button" className="data-action" disabled={busy} onClick={() => run(() => createVault(options))}>
          <FolderPlus size={20} strokeWidth={1.5} />
          <span>
            <strong>{t('vaultChooser.createNewVault')}</strong>
            <span className="muted">{t('vaultChooser.createNewVaultHelp')}</span>
          </span>
        </button>
        {canOpenFolders && (
          <button type="button" className="data-action" disabled={busy} onClick={() => run(() => chooseVaultFolder(options))}>
            <FolderOpen size={20} strokeWidth={1.5} />
            <span>
              <strong>{t('vaultChooser.openFolder')}</strong>
              <span className="muted">{t('vaultChooser.openFolderHelp')}</span>
            </span>
          </button>
        )}
      </div>
      {recent.length > 0 && (
        <section className="vault-recent" aria-label={t('vaultChooser.recentVaultsAria')}>
          <h2 className="section-label">
            <History size={13} /> {t('vaultChooser.recentlyOpened')}
          </h2>
          <ul className="link-list">
            {recent.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  className="link-row"
                  disabled={busy}
                  onClick={() => run(() => switchVault(item.path, options))}
                >
                  <span className="link-row-title">
                    {item.name}
                    <span className="link-row-path">{item.path}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
