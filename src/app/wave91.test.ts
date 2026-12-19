// @vitest-environment happy-dom
// wave91: editor/commits.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "commits"). Encoded promise:
// "open editors register here so exports and shutdown can save the latest
// keystrokes first" — commitEditors() is the flush every export, sync,
// vault switch and shutdown path runs before reading the store. But the
// loop had no isolation: one editor whose commit throws (its commit runs
// dropUnlinkedBlockIds, getJSON, the store dispatch and onCommit, any of
// which can throw) aborted the loop, so every editor registered after it
// never saved its keystrokes and the caller proceeded on stale content.
// The loop also iterated the live Set, so a commit that registers another
// editor (mounting one from onCommit) had the newcomer committed in the
// same flush. And PageEditor's unmount called setFocusedEditor(null)
// unconditionally, clearing a different editor that had since taken focus,
// so native-menu undo fell through to property stepping instead of the
// focused editor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';

const stepped = vi.hoisted(() => [] as string[]);

vi.mock('./platform/desktop', () => ({ isMac: true }));
vi.mock('./workspace', () => ({
  stepProperties: (direction: string) => stepped.push(direction),
}));

import {
  commitEditors,
  focusedEditor,
  ownsUndo,
  registerCommit,
  setFocusedEditor,
  undoRedo,
} from './editor/commits';

function trackRegister(commit: () => void) {
  const off = registerCommit(commit);
  liveOffs.push(off);
  return off;
}

function fakeEditor(host: HTMLElement) {
  const calls: string[] = [];
  const editor = {
    isDestroyed: false,
    view: { dom: host },
    commands: {
      undo: () => calls.push('undo'),
      redo: () => calls.push('redo'),
    },
  } as unknown as Editor;
  return { editor, calls };
}

const liveOffs: Array<() => void> = [];
afterEach(() => {
  liveOffs.splice(0).forEach((off) => off());
  setFocusedEditor(null);
});

beforeEach(() => {
  stepped.length = 0;
  document.body.innerHTML = '';
});

describe('wave91 commits', () => {
  it('A1: one editor throwing does not starve the editors after it', () => {
    const ran: string[] = [];
    const offs = [
      trackRegister(() => ran.push('first')),
      trackRegister(() => {
        throw new Error('boom');
      }),
      trackRegister(() => ran.push('third')),
    ];
    expect(() => commitEditors()).toThrow('boom');
    expect(ran).toEqual(['first', 'third']);
    offs.forEach((off) => off());
  });

  it('A2: every editor is attempted and the first error surfaces', () => {
    const ran: string[] = [];
    const offs = [
      trackRegister(() => {
        throw new Error('first failure');
      }),
      trackRegister(() => ran.push('middle')),
      trackRegister(() => {
        throw new Error('second failure');
      }),
    ];
    expect(() => commitEditors()).toThrow('first failure');
    expect(ran).toEqual(['middle']);
    offs.forEach((off) => off());
  });

  it('A3: unmounting the old editor does not clear the editor that took focus', () => {
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);
    const a = fakeEditor(hostA);
    const b = fakeEditor(hostB);
    setFocusedEditor(a.editor);
    setFocusedEditor(b.editor);
    // PageEditor cleanup for A, after B already took focus
    setFocusedEditor(null, a.editor);
    expect(focusedEditor()).toBe(b.editor);
    // B's own cleanup still clears it
    setFocusedEditor(null, b.editor);
    expect(focusedEditor()).toBeNull();
  });

  it('A4: a commit registering another editor does not extend this flush', () => {
    let runs = 0;
    let registrations = 0;
    const offs: Array<() => void> = [];
    const make = (): (() => void) => () => {
      runs += 1;
      if (registrations < 3) {
        registrations += 1;
        offs.push(trackRegister(make()));
      }
    };
    offs.push(trackRegister(make()));
    commitEditors();
    expect(runs).toBe(1);
    offs.forEach((off) => off());
  });

  it('B1: an unregistered editor is not committed', () => {
    let runs = 0;
    const off = trackRegister(() => {
      runs += 1;
    });
    off();
    commitEditors();
    expect(runs).toBe(0);
  });

  it('B2: ownsUndo covers text fields and canvases, not checkboxes', () => {
    const input = document.createElement('input');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const area = document.createElement('textarea');
    const canvas = document.createElement('div');
    canvas.className = 'canvas-view';
    const inside = document.createElement('span');
    canvas.append(inside);
    document.body.append(input, checkbox, area, canvas);
    expect(ownsUndo(input)).toBe(true);
    expect(ownsUndo(checkbox)).toBe(false);
    expect(ownsUndo(area)).toBe(true);
    expect(ownsUndo(inside)).toBe(true);
    expect(ownsUndo(document.body)).toBe(false);
    expect(ownsUndo(null)).toBe(false);
  });

  it('B3: undo routes to the focused editor, else steps properties', () => {
    const host = document.createElement('div');
    const inner = document.createElement('p');
    host.append(inner);
    document.body.append(host);
    const { editor, calls } = fakeEditor(host);
    setFocusedEditor(editor);
    inner.tabIndex = -1;
    inner.focus();
    undoRedo('undo');
    expect(calls).toEqual(['undo']);
    expect(stepped).toEqual([]);
    setFocusedEditor(null);
    undoRedo('redo');
    expect(stepped).toEqual(['redo']);
  });

  it('C1: an editor unregistered mid-flush by an earlier commit is skipped', () => {
    const ran: string[] = [];
    let offB: () => void = () => {};
    const offA = trackRegister(() => {
      ran.push('a');
      offB();
    });
    offB = trackRegister(() => ran.push('b'));
    commitEditors();
    expect(ran).toEqual(['a']);
    offA();
  });

  it('C2: a destroyed focused editor is not handed back or undone', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const { editor, calls } = fakeEditor(host);
    setFocusedEditor(editor);
    (editor as unknown as { isDestroyed: boolean }).isDestroyed = true;
    expect(focusedEditor()).toBeNull();
    host.tabIndex = -1;
    host.focus();
    undoRedo('undo');
    expect(calls).toEqual([]);
    expect(stepped).toEqual(['undo']);
    setFocusedEditor(null);
  });

  it('C3: after a throwing flush the next flush still commits everyone', () => {
    const ran: string[] = [];
    let fail = true;
    const offs = [
      trackRegister(() => {
        if (fail) throw new Error('transient');
        ran.push('recovered');
      }),
      trackRegister(() => ran.push('steady')),
    ];
    expect(() => commitEditors()).toThrow('transient');
    fail = false;
    commitEditors();
    expect(ran).toEqual(['steady', 'recovered', 'steady']);
    offs.forEach((off) => off());
  });
});
