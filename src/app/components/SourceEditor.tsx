import { useEffect, useMemo, useRef, useState } from 'react';
import { validateDoc } from '../../core/doc';
import { markdownToDoc } from '../../core/markdown/parse';
import { docToMarkdown } from '../../core/markdown/serialize';
import { displayTitle } from '../../core/model';
import type { DocNode, FileMeta, PageId } from '../../core/model';
import { resolveLinkTarget } from '../../core/search';
import { getSession, getState, run } from '../workspace';
import { t } from '../i18n';

const SAVE_DELAY_MS = 500;

// the page as the markdown in its file, edited directly and read back as you type
export function SourceEditor({ pageId, doc, editable }: { pageId: PageId; doc: DocNode; editable: boolean }) {
  const initial = useMemo(
    () =>
      docToMarkdown(doc, {
        titleOf: (id) => (getState().pages[id] ? displayTitle(getState().pages[id]!) : null),
        filePath: (fileId) => fileId,
      }),
    // the text is only produced when the source opens, later changes come from typing here
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageId],
  );
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  // wave101: an edit waiting for its debounce, and the file list it needs
  // to resolve embeds. The pending edit is flushed on blur, on unmount
  // (like PageEditor/CanvasView), and when the file list arrives if the
  // debounce fired first — never silently dropped.
  const pending = useRef<string | null>(null);
  const files = useRef<FileMeta[] | null>(null);
  const alive = useRef(true);

  const save = (value: string, list: FileMeta[]) => {
    const byId = new Map(list.map((file) => [file.id, file]));
    const byName = new Map(list.map((file) => [file.name.toLowerCase(), file]));
    const parsed = markdownToDoc(value, {
      resolvePage: (target) => resolveLinkTarget(getState(), target),
      resolveFile: (href) => {
        const stripped = href.replace(/^\.?\//, '');
        let clean = stripped;
        try {
          clean = decodeURIComponent(stripped);
        } catch {
          // a malformed % escape (e.g. ![[100%.png]]) is just a name that
          // matches nothing; it must not throw the whole save away
        }
        const file = byId.get(clean) ?? byName.get(clean.split('/').pop()!.toLowerCase());
        return file ? { fileId: file.id, name: file.name, image: file.type.startsWith('image/') } : null;
      },
    });
    const valid = validateDoc(parsed);
    if (!valid.ok) {
      if (alive.current) setError(t('dialogs.markdownUnreadable'));
      return;
    }
    if (alive.current) setError(null);
    run({ type: 'page.setDoc', id: pageId, doc: valid.value, now: Date.now() });
  };

  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current === null || !files.current) return; // stays pending until the list lands
    const value = pending.current;
    pending.current = null;
    save(value, files.current);
  };
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });

  useEffect(() => {
    alive.current = true;
    void getSession()
      .listFiles()
      .then((list) => {
        files.current = list;
        flushRef.current();
      })
      .catch(() => {
        files.current = [];
        flushRef.current();
      });
  }, []);

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = '0px';
    element.style.height = `${Math.max(320, element.scrollHeight)}px`;
  }, [text]);

  useEffect(
    () => () => {
      // leaving source mode inside the debounce still saves; if the file
      // list has not landed yet the pending edit stays queued and the
      // listFiles continuation above flushes it
      flushRef.current();
      alive.current = false;
    },
    [],
  );

  return (
    <div className="source-editor">
      <textarea
        ref={area}
        className="source-text"
        value={text}
        readOnly={!editable}
        spellCheck={false}
        aria-label={t('dialogs.markdownSource')}
        onChange={(event) => {
          const value = event.target.value;
          setText(value);
          pending.current = value;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => flushRef.current(), SAVE_DELAY_MS);
        }}
        onBlur={() => flush()}
      />
      {error && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
