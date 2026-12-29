import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressLineKey } from './platform/lineKeys';

// wave70 attack surface: lineKeys (zero true attacks in wave ledgers; only
// candidate mentions wave66-69). On windows the web view keeps home/end
// from the page, so the desktop side hands them over and pressLineKey must
// give them to whatever has focus as if they had arrived themselves: a
// text field moves its cursor, the editor moves in the line, anything
// else scrolls. The attacks below are the focused things that are none of
// those three, where a real home/end does something of its own that a
// synthetic keydown cannot do for it.

class FakeKeyboardEvent {
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: unknown = null;
  constructor(type: string, init: Record<string, unknown> = {}) {
    void type;
    this.key = String(init.key ?? '');
    this.code = String(init.code ?? '');
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
}

class FakeElement {
  parent: FakeElement | null = null;
  get parentElement(): FakeElement | null {
    return this.parent;
  }
  isContentEditable = false;
  className = '';
  overflowY = 'visible';
  scrollHeight = 0;
  clientHeight = 0;
  scrolledTo: number | null = null;
  events: string[] = [];
  onKeyDown: ((event: FakeKeyboardEvent) => void) | null = null;

  closest(selector: string): FakeElement | null {
    if (selector.startsWith('.') && this.className.split(' ').includes(selector.slice(1))) return this;
    return this.parent?.closest(selector) ?? null;
  }

  dispatchEvent(event: { type?: string; bubbles?: boolean }): boolean {
    const type = event instanceof FakeKeyboardEvent ? 'keydown' : String(event.type ?? '');
    this.events.push(type);
    if (event instanceof FakeKeyboardEvent) {
      event.target = this;
      this.bubbleKeyDown(event);
      return !event.defaultPrevented;
    }
    return true;
  }

  bubbleKeyDown(event: FakeKeyboardEvent) {
    this.onKeyDown?.(event);
    if (event.bubbles) this.parent?.bubbleKeyDown(event);
  }

  scrollTo(options: { top: number }) {
    this.scrolledTo = options.top;
  }
}

class FakeInput extends FakeElement {
  type = 'text';
  value = '';
  min = '';
  max = '';
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  selectionDirection: string | null = 'none';
  setSelectionRange(start: number, end: number, direction?: string) {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction ?? 'none';
  }
}

class FakeTextArea extends FakeInput {}

class FakeOptGroup extends FakeElement {
  disabled = false;
}

class FakeSelect extends FakeElement {
  multiple = false;
  selectedIndex = 0;
  options: { value: string; disabled: boolean; parentElement?: FakeOptGroup | null }[] = [];
  get value() {
    return this.options[this.selectedIndex]?.value ?? '';
  }
  set value(next: string) {
    this.selectedIndex = this.options.findIndex((option) => option.value === next);
  }
}

function setup(focused: FakeElement | null, pageScroll: FakeElement | null = null) {
  const body = new FakeElement();
  vi.stubGlobal('KeyboardEvent', FakeKeyboardEvent);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);
  vi.stubGlobal('HTMLSelectElement', FakeSelect);
  vi.stubGlobal('HTMLOptGroupElement', FakeOptGroup);
  vi.stubGlobal('getComputedStyle', (el: FakeElement) => ({ overflowY: el.overflowY }));
  vi.stubGlobal('document', {
    activeElement: focused,
    body,
    querySelector: (selector: string) => (selector === '.page-scroll' ? pageScroll : null),
  });
  return { body };
}

function pageScroller() {
  const scroller = new FakeElement();
  scroller.className = 'page-scroll';
  scroller.overflowY = 'auto';
  scroller.scrollHeight = 2000;
  scroller.clientHeight = 800;
  return scroller;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('wave70 lineKeys attacks', () => {
  it('gives home/end to a focused select instead of scrolling the page', () => {
    // a real home on a closed select picks its first option, end its
    // last; the synthetic keydown cannot, so the page behind it must
    // not be scrolled instead (the app has selects all over databases)
    const select = new FakeSelect();
    select.options = [
      { value: 'a', disabled: true },
      { value: 'b', disabled: false },
      { value: 'c', disabled: false },
      { value: 'd', disabled: true },
    ];
    select.selectedIndex = 2;
    const scroller = pageScroller();
    select.parent = scroller;
    setup(select, scroller);

    pressLineKey({ key: 'Home', shift: false, ctrl: false });
    expect(select.selectedIndex).toBe(1); // first enabled, not the disabled head
    expect(select.events).toContain('input');
    expect(select.events).toContain('change');
    expect(scroller.scrolledTo).toBeNull();

    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(select.selectedIndex).toBe(2); // last enabled
    expect(scroller.scrolledTo).toBeNull();

    // already at the edge: no change event, and still no page scroll
    select.events = [];
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(select.events).toEqual([]);
    expect(scroller.scrolledTo).toBeNull();
  });

  it('gives home/end to a focused range slider instead of swallowing them', () => {
    // a real home on a slider puts it at its minimum, end at its
    // maximum; selectionStart is null for range, so the field path
    // used to return and the key did nothing at all
    const slider = new FakeInput();
    slider.type = 'range';
    slider.min = '10';
    slider.max = '90';
    slider.value = '50';
    slider.selectionStart = null;
    slider.selectionEnd = null;
    const scroller = pageScroller();
    slider.parent = scroller;
    setup(slider, scroller);

    pressLineKey({ key: 'Home', shift: false, ctrl: false });
    expect(slider.value).toBe('10');
    expect(slider.events).toContain('input');
    expect(slider.events).toContain('change');
    expect(scroller.scrolledTo).toBeNull();

    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(slider.value).toBe('90');

    slider.events = [];
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(slider.events).toEqual([]);
  });

  it('lets home/end scroll when a checkbox or button-type input has focus', () => {
    // a real home with a checkbox focused scrolls the page, like a
    // button; selectionStart is null there too, so the key was
    // swallowed whole instead
    for (const type of ['checkbox', 'radio', 'button', 'submit']) {
      const field = new FakeInput();
      field.type = type;
      field.selectionStart = null;
      field.selectionEnd = null;
      const scroller = pageScroller();
      field.parent = scroller;
      setup(field, scroller);
      pressLineKey({ key: 'End', shift: false, ctrl: false });
      expect(scroller.scrolledTo, type).toBe(2000);
      vi.unstubAllGlobals();
    }
  });

  it('scrolls the nearest scrollable ancestor, not the page behind it', () => {
    // focus inside a scrollable panel (the right rail, a dialog list):
    // a real home scrolls that panel to its top; the page-scroll
    // behind it must stay where it was
    const scroller = pageScroller();
    const panel = new FakeElement();
    panel.overflowY = 'auto';
    panel.scrollHeight = 1200;
    panel.clientHeight = 400;
    panel.parent = scroller;
    const button = new FakeElement();
    button.parent = panel;
    setup(button, scroller);

    pressLineKey({ key: 'Home', shift: false, ctrl: false });
    expect(panel.scrolledTo).toBe(0);
    expect(scroller.scrolledTo).toBeNull();

    // a panel with nothing to scroll does not capture the key
    panel.scrollHeight = 400;
    panel.scrolledTo = null;
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(panel.scrolledTo).toBeNull();
    expect(scroller.scrolledTo).toBe(2000);
  });

  it('skips options disabled through their optgroup, and stays put when none can be picked', () => {
    const select = new FakeSelect();
    select.options = [
      { value: 'a', disabled: false, parentElement: Object.assign(new FakeOptGroup(), { disabled: true }) },
      { value: 'b', disabled: false, parentElement: null },
      { value: 'c', disabled: false, parentElement: Object.assign(new FakeOptGroup(), { disabled: true }) },
    ];
    select.selectedIndex = 1;
    const scroller = pageScroller();
    select.parent = scroller;
    setup(select, scroller);
    pressLineKey({ key: 'Home', shift: false, ctrl: false });
    expect(select.selectedIndex).toBe(1);
    expect(select.events).toEqual([]);
    expect(scroller.scrolledTo).toBeNull();
  });

  it('still moves a text field and textarea cursor, and leaves number fields their caret', () => {
    const field = new FakeInput();
    field.value = 'hello';
    field.selectionStart = 3;
    field.selectionEnd = 3;
    setup(field, pageScroller());
    pressLineKey({ key: 'Home', shift: true, ctrl: false });
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([0, 3, 'backward']);
    vi.unstubAllGlobals();

    const area = new FakeTextArea();
    area.value = 'one\ntwo\nthree';
    area.selectionStart = 6;
    area.selectionEnd = 6;
    setup(area, pageScroller());
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(area.selectionStart).toBe(7);
    pressLineKey({ key: 'Home', shift: false, ctrl: true });
    expect(area.selectionStart).toBe(0);
    vi.unstubAllGlobals();

    // number keeps its own caret and the page does not scroll under it
    const number = new FakeInput();
    number.type = 'number';
    number.selectionStart = null;
    number.selectionEnd = null;
    const scroller = pageScroller();
    number.parent = scroller;
    setup(number, scroller);
    pressLineKey({ key: 'Home', shift: false, ctrl: false });
    expect(scroller.scrolledTo).toBeNull();
  });

  it('does not scroll when a handler takes the key or the editor has focus', () => {
    const scroller = pageScroller();
    const button = new FakeElement();
    button.parent = scroller;
    button.onKeyDown = (event) => event.preventDefault();
    setup(button, scroller);
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(scroller.scrolledTo).toBeNull();
    vi.unstubAllGlobals();

    const editor = new FakeElement();
    editor.isContentEditable = true;
    editor.parent = scroller;
    setup(editor, scroller);
    pressLineKey({ key: 'End', shift: false, ctrl: false });
    expect(scroller.scrolledTo).toBeNull();
  });
});
