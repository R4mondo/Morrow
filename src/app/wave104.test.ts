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
}));
vi.mock('./ui', () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock('./editor/pdfNotes', () => ({
  pdfNotes: () => ({ manager: {}, destroy: () => {} }),
}));

import { mountPdf } from './editor/PdfView';

// wave104: PdfView (only hit in karpathy-wave ledgers is the wave100
// zero-hit list; never attacked). Highlights save on a 1500ms debounce.
// A failed save sets dirty back but schedules no retry, and destroy()
// only saves when a timer is pending or a save is in flight -- so
// leaving the page after a failed save silently drops the highlight.
// A throwing saveDocument/replaceFile is worse: dirty was already
// cleared, the status sticks on "saving", and nothing retries.
describe('wave104 pdf highlight save failure', () => {
  const mount = async () => {
    const shell = document.createElement('div');
    document.body.append(shell);
    const handle = await mountPdf(shell, 'file-1', true);
    return { shell, handle };
  };
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(1500);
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

  it('A1 destroy retries a save that failed with ok:false', async () => {
    replaceFile
      .mockResolvedValueOnce({ ok: false, error: 'disk full' })
      .mockResolvedValue({ ok: true });
    const { handle } = await mount();
    storage.onSetModified();
    await flush();
    expect(replaceFile).toHaveBeenCalledTimes(1);
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(2);
  });

  it('A2 destroy retries after saveDocument throws, status not stuck', async () => {
    saveDocument
      .mockRejectedValueOnce(new Error('worker gone'))
      .mockResolvedValue(new Uint8Array([9, 9]));
    const { shell, handle } = await mount();
    storage.onSetModified();
    await flush();
    expect(shell.querySelector('.pdf-status')?.textContent).not.toBe(
      'editor.pdf.saving',
    );
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(1);
  });

  it('B1 normal debounced save writes once and destroy does not rewrite', async () => {
    const { handle } = await mount();
    storage.onSetModified();
    await flush();
    expect(replaceFile).toHaveBeenCalledTimes(1);
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(1);
  });

  it('B2 destroy with a pending debounce saves immediately', async () => {
    const { handle } = await mount();
    storage.onSetModified();
    await handle.destroy();
    expect(replaceFile).toHaveBeenCalledTimes(1);
  });

  it('C1 a change reported after destroy writes nothing', async () => {
    const { handle } = await mount();
    await handle.destroy();
    storage.onSetModified();
    await flush();
    expect(replaceFile).not.toHaveBeenCalled();
  });

  it('C2 destroy with no changes writes nothing', async () => {
    const { handle } = await mount();
    await handle.destroy();
    expect(replaceFile).not.toHaveBeenCalled();
  });
});
