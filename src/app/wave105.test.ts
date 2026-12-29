// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const replaceFile = vi.fn();
const saveDocument = vi.fn();
const toast = vi.fn();
const storage: {
  size: number;
  resetModified: () => void;
  onSetModified: () => void;
  remove: (key: string) => void;
  has: (key: string) => boolean;
} = {
  size: 1,
  resetModified: () => {},
  onSetModified: () => {},
  remove: () => {},
  has: () => false,
};

vi.mock('pdfjs-dist', () => ({
  AnnotationEditorType: { NONE: 0, DISABLE: -1, HIGHLIGHT: 9, FREETEXT: 3 },
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      annotationStorage: storage,
      saveDocument: (...args: unknown[]) => saveDocument(...args),
      getData: () => Promise.resolve(new Uint8Array([1])),
    }),
    destroy: () => Promise.resolve(),
  }),
}));
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => ({
  EventBus: class {
    on() {}
  },
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFViewer: class {
    pagesCount = 1;
    firstPagePromise = Promise.resolve();
    currentScaleValue = '';
    annotationEditorMode: unknown = null;
    setDocument() {}
  },
}));
vi.mock('pdfjs-dist/web/pdf_viewer.css?inline', () => ({ default: '' }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'worker' }));
vi.mock('./i18n', () => ({ t: (key: string) => key }));
vi.mock('./workspace', () => ({
  getSession: () => ({
    canReplaceFiles: true,
    getFile: () =>
      Promise.resolve({ meta: { name: 'case.pdf' }, data: new ArrayBuffer(4) }),
    replaceFile: (...args: unknown[]) => replaceFile(...args),
  }),
  stepProperties: () => {},
}));
vi.mock('./platform/desktop', () => ({ isMac: false }));
vi.mock('./ui', () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock('./editor/pdfNotes', () => ({
  pdfNotes: () => ({ manager: {}, destroy: () => {} }),
}));

import { mountPdf } from './editor/PdfView';
import { commitEditors, registerCommit } from './editor/commits';

// wave105: 08:22 kimi26 uncertain candidate 1 -- PdfView destroy is
// async but its only caller (Media.ts) does `void handle?.destroy()`.
// Reading further: the highlight save is not on the commit/flush chain
// at all. Page editors registerCommit so switchVault/prepareToClose
// can commitEditors() then await session.flush() before reload/close,
// but a pdf highlight inside its 1500ms debounce (or mid-saveDocument)
// is in neither registry nor the session queue (replaceFile writes the
// repository directly), so switching vault or closing in that window
// reloads before the highlight is written.
describe('wave105 pdf highlight joins the commit flush', () => {
  const mount = async () => {
    const shell = document.createElement('div');
    document.body.append(shell);
    const handle = await mountPdf(shell, 'file-1', true);
    return { shell, handle };
  };
  const microtasks = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    replaceFile.mockReset().mockResolvedValue({ ok: true });
    saveDocument.mockReset().mockResolvedValue(new Uint8Array([9, 9]));
    toast.mockReset();
    storage.size = 1;
    storage.onSetModified = () => {};
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('A1 commitEditors flushes a highlight still in its debounce', async () => {
    const { handle } = await mount();
    storage.onSetModified();
    await commitEditors();
    expect(replaceFile).toHaveBeenCalledTimes(1);
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(1);
  });

  it('A2 awaiting commitEditors waits for the pdf write to settle', async () => {
    let release!: (value: { ok: boolean }) => void;
    replaceFile.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const { handle } = await mount();
    storage.onSetModified();
    let settled = false;
    const flushing = commitEditors() as unknown as Promise<void> | undefined;
    expect(flushing).toBeInstanceOf(Promise);
    void flushing!.then(() => (settled = true));
    await microtasks();
    expect(replaceFile).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    release({ ok: true });
    await flushing;
    expect(settled).toBe(true);
    await handle.destroy();
  });

  it('B1 commitEditors with no highlight change writes nothing', async () => {
    const { handle } = await mount();
    await commitEditors();
    expect(replaceFile).not.toHaveBeenCalled();
    await handle.destroy();
  });

  it('B2 a throwing sync commit still throws sync, others still run', async () => {
    const spy = vi.fn();
    const offThrow = registerCommit(() => {
      throw new Error('broken editor');
    });
    const offSpy = registerCommit(spy);
    try {
      expect(() => commitEditors()).toThrow('broken editor');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      offThrow();
      offSpy();
    }
  });

  it('C1 a change during the commit flush is written by the same flush', async () => {
    let release!: (value: { ok: boolean }) => void;
    replaceFile
      .mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve)),
      )
      .mockResolvedValue({ ok: true });
    const { handle } = await mount();
    storage.onSetModified();
    const flushing = commitEditors() as unknown as Promise<void>;
    await microtasks();
    expect(replaceFile).toHaveBeenCalledTimes(1);
    storage.onSetModified();
    release({ ok: true });
    await flushing;
    expect(replaceFile).toHaveBeenCalledTimes(2);
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(2);
  });

  it('C2 after destroy the pdf no longer answers commitEditors', async () => {
    replaceFile.mockResolvedValue({ ok: false, error: 'disk full' });
    const { handle } = await mount();
    storage.onSetModified();
    await handle.destroy();
    const attempts = replaceFile.mock.calls.length;
    await commitEditors();
    expect(replaceFile).toHaveBeenCalledTimes(attempts);
  });
});
