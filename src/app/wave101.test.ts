// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.fn();
let resolveFiles: ((files: unknown[]) => void) | null = null;
let filesMode: 'ready' | 'deferred' = 'ready';
vi.mock('./workspace', () => ({
  run: (...args: unknown[]) => run(...args),
  getState: () => ({ pages: {} }),
  getSession: () => ({
    listFiles: () =>
      filesMode === 'ready'
        ? Promise.resolve([])
        : new Promise<unknown[]>((resolve) => {
            resolveFiles = resolve;
          }),
  }),
}));

import { SourceEditor } from './components/SourceEditor';

// wave101: SourceEditor (zero hits in karpathy-wave ledgers before wave100
// listed it). The page's markdown edited directly, saved on a 500ms
// debounce. Every other editor flushes on unmount (PageEditor cleanup
// commit(), CanvasView cleanup save()); SourceEditor only cleared its
// timer, so typing then leaving source mode / switching page inside the
// debounce silently lost the edit. Same loss if the debounce fired before
// listFiles() resolved: save() returned early on !files and nothing
// retried. And a malformed % escape in a file href made
// decodeURIComponent throw inside save(), killing the whole save.
describe('wave101 source editor pending save', () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLDivElement | null = null;
  const doc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Old' }] }],
  } as never;

  const open = async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SourceEditor, { pageId: 'p1' as never, doc, editable: true }));
    });
    await act(async () => {}); // let listFiles settle when ready
  };
  const area = () => host!.querySelector('textarea')!;
  const type = async (value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(area(), value);
      area().dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const unmount = async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
  };
  const savedText = () => JSON.stringify(run.mock.calls[0]?.[0] ?? null);

  beforeEach(() => {
    vi.useFakeTimers();
    run.mockClear();
    filesMode = 'ready';
    resolveFiles = null;
  });
  afterEach(async () => {
    await unmount();
    host?.remove();
    host = null;
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('A1 typing then unmounting inside the debounce still saves', async () => {
    await open();
    await type('Edited source');
    await unmount(); // leave source mode before 500ms
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('Edited source');
  });

  it('A2 debounce firing before the file list loads is retried, not dropped', async () => {
    filesMode = 'deferred';
    await open();
    await type('Early edit');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600); // debounce fires, files unknown
    });
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      resolveFiles!([]);
      await Promise.resolve();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('Early edit');
  });

  it('A3 a malformed % escape in a file href does not kill the save', async () => {
    await open();
    await type('See ![[100%.png]] and keep this');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('keep this');
  });

  it('B1 normal debounce save still works', async () => {
    await open();
    await type('Normal edit');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('Normal edit');
  });

  it('B2 unmount with no edit saves nothing', async () => {
    await open();
    await unmount();
    expect(run).not.toHaveBeenCalled();
  });

  it('C1 unmount after the debounce already saved does not save twice', async () => {
    await open();
    await type('Once only');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await unmount();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('C3 unmount before the file list lands still saves once it arrives', async () => {
    filesMode = 'deferred';
    await open();
    await type('Queued edit');
    await unmount();
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      resolveFiles!([]);
      await Promise.resolve();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('Queued edit');
  });

  it('C2 blur still flushes immediately', async () => {
    await open();
    await type('Blur edit');
    await act(async () => {
      area().dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(savedText()).toContain('Blur edit');
  });
});
