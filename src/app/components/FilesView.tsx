import {
  ExternalLink,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Music,
  Paperclip,
  Trash2,
  Video,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { displayTitle } from '../../core/model';
import type { FileMeta, PageMeta } from '../../core/model';
import { isConcealedFile } from '../../core/portability';
import type { FileUseIndex } from '../../core/portability';
import { t } from '../i18n';
import { currentFileUseIndex } from '../operations';
import { fileUrl, formatBytes, useStoredFileName } from '../platform/attachments';
import { isEncryptedFilePath } from '../../core/crypto';
import { desktop } from '../platform/desktop';
import { openPage } from '../router';
import { confirmAction, toast } from '../ui';
import { getSession, useWorkspace } from '../workspace';
import { relativeTime, useShowMore } from './primitives';
import { TopBar } from './TopBar';

type Kind = 'all' | 'pictures' | 'media' | 'documents' | 'unused';

const kindOf = (file: FileMeta): Exclude<Kind, 'all' | 'unused'> =>
  file.type.startsWith('image/')
    ? 'pictures'
    : file.type.startsWith('audio/') || file.type.startsWith('video/')
      ? 'media'
      : 'documents';

// every file in the vault's attachments folder, with the pages that use it
export function FilesView() {
  const state = useWorkspace();
  const [files, setFiles] = useState<FileMeta[] | null>(null);
  const [index, setIndex] = useState<FileUseIndex | null>(null);
  const [kind, setKind] = useState<Kind>('all');
  // read again when pages change, and when a file arrives or goes, deleted in the vault folder or from here
  const [listed, setListed] = useState(0);
  useEffect(() => getSession().onFilesChange(() => setListed((count) => count + 1)), []);
  useEffect(() => {
    let live = true;
    // slice3: one file-use index for GC and this listing alike —
    // trash and page versions count as use, and a locked encrypted
    // or unreadable page conceals what might be its attachments
    void Promise.all([
      getSession()
        .listFiles()
        .catch(() => [] as FileMeta[]),
      currentFileUseIndex().catch(() => null),
    ]).then(([list, useIndex]) => {
      if (!live) return;
      setFiles([...list].sort((a, b) => b.createdAt - a.createdAt));
      setIndex(useIndex);
    });
    return () => {
      live = false;
    };
  }, [state.docs, state.pages, listed]);
  const usedBy = index?.usedBy ?? new Map<string, PageMeta[]>();
  const concealed = (file: FileMeta) => !index || isConcealedFile(index, file.id);
  const shownFiles = useMemo(
    () =>
      (files ?? []).filter((file) =>
        // a concealed file shows only as a locked placeholder under
        // All — a kind tab would already say what sort of file it is
        concealed(file)
          ? kind === 'all'
          : kind === 'all'
            ? true
            : kind === 'unused'
              ? !!index && !index.unknown && !index.used.has(file.id)
              : kindOf(file) === kind,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, kind, index],
  );
  const { shown, more } = useShowMore(shownFiles, 60);
  const kinds: Array<[Kind, string]> = [
    ['all', t('files.all')],
    ['pictures', t('files.pictures')],
    ['media', t('files.media')],
    ['documents', t('files.documents')],
    ['unused', t('files.unused')],
  ];
  return (
    <div className="view">
      <TopBar>
        <span className="topbar-title">{t('files.title')}</span>
      </TopBar>
      <div className="page-scroll">
        <div className="collection">
          <header className="collection-header">
            <h1>{t('files.title')}</h1>
            <p className="muted">{t('files.subtitle')}</p>
            <div className="segmented" role="radiogroup" aria-label={t('files.title')}>
              {kinds.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={kind === value}
                  className={kind === value ? 'is-active' : ''}
                  onClick={() => setKind(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>
          {files !== null && shownFiles.length === 0 ? (
            <div className="empty-state compact">
              <Paperclip size={24} strokeWidth={1.5} />
              <p>{t('files.empty')}</p>
            </div>
          ) : (
            <ul className="file-grid">
              {shown.map((file) =>
                concealed(file) ? (
                  <li key={file.id} className="file-card file-card-locked">
                    <div className="file-card-preview" aria-hidden="true">
                      <Lock size={28} strokeWidth={1.5} />
                    </div>
                    <div className="file-card-body">
                      <span className="file-card-name">{t('files.locked')}</span>
                      <span className="muted small">{t('files.lockedBody')}</span>
                    </div>
                  </li>
                ) : (
                  <FileCard
                    key={file.id}
                    file={file}
                    pages={usedBy.get(file.id) ?? []}
                    used={!!index?.used.has(file.id)}
                    deletable={!!index && !index.unknown && !index.used.has(file.id)}
                  />
                ),
              )}
            </ul>
          )}
          {more}
        </div>
      </div>
    </div>
  );
}

function FileCard({
  file,
  pages,
  used,
  deletable,
}: {
  file: FileMeta;
  pages: PageMeta[];
  used: boolean;
  deletable: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  // S5: an orphan/plain-container blob shows its original name, an
  // unresolvable one the locked label — never the opaque blob name
  const stored = useStoredFileName(file.id);
  const name = stored ?? (isEncryptedFilePath(file.id) ? t('files.locked') : file.name);
  const picture = file.type.startsWith('image/') || (stored !== null && /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(stored));
  useEffect(() => {
    if (picture) void fileUrl(file.id).then(setUrl);
  }, [file.id, picture]);
  const vault = desktop?.vault;
  return (
    <li className="file-card">
      <button
        type="button"
        className="file-card-preview"
        title={t('editor.openInDefaultApp')}
        onClick={() => void vault?.openFile(file.id)}
        disabled={!vault}
      >
        {picture && url ? <img src={url} alt="" loading="lazy" /> : <FileKindIcon file={file} />}
      </button>
      <div className="file-card-body">
        <span className="file-card-name" title={name}>
          {name}
        </span>
        <span className="muted small">
          {formatBytes(file.size)} · {relativeTime(file.createdAt)}
        </span>
        <span className="file-card-pages">
          {pages.length === 0 ? (
            <span className="muted small">{used ? t('files.usedByVersion') : t('files.notUsed')}</span>
          ) : (
            pages.slice(0, 3).map((page) => (
              <button
                key={page.id}
                type="button"
                className="link-button small"
                data-page-id={page.id}
                onClick={() => openPage(page.id, null, `file:${file.id}`)}
              >
                {displayTitle(page)}
                {page.trashedAt !== null ? ` (${t('files.inTrash')})` : ''}
              </button>
            ))
          )}
        </span>
      </div>
      {vault && (
        <div className="file-card-actions">
          <button
            type="button"
            className="icon-button small"
            aria-label={t('editor.openInDefaultApp')}
            title={t('editor.openInDefaultApp')}
            onClick={() => void vault.openFile(file.id)}
          >
            <ExternalLink size={14} />
          </button>
          <button
            type="button"
            className="icon-button small"
            aria-label={t('pageMenu.showInFolder')}
            title={t('pageMenu.showInFolder')}
            onClick={() => void vault.reveal(file.id)}
          >
            <FolderOpen size={14} />
          </button>
          {/* only a file nothing uses — no page, trash or version —
              and only while every page can be read */}
          {deletable && (
            <button
              type="button"
              className="icon-button small"
              aria-label={t('files.delete')}
              title={t('files.delete')}
              onClick={() =>
                confirmAction({
                  title: t('files.deleteTitle', { name }),
                  body: t('files.deleteBody'),
                  confirmLabel: t('files.delete'),
                  danger: true,
                  onConfirm: () =>
                    void getSession()
                      .deleteFiles([file.id])
                      .catch(() => toast(t('files.deleteFailed'), { tone: 'error' })),
                })
              }
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function FileKindIcon({ file }: { file: FileMeta }) {
  const props = { size: 28, strokeWidth: 1.5 };
  if (file.type.startsWith('image/')) return <ImageIcon {...props} />;
  if (file.type.startsWith('audio/')) return <Music {...props} />;
  if (file.type.startsWith('video/')) return <Video {...props} />;
  if (file.type === 'application/pdf' || file.type.startsWith('text/')) return <FileText {...props} />;
  return <Paperclip {...props} />;
}
