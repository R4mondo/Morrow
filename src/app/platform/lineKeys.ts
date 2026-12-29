// home and end on windows, which the web view keeps from the page and the desktop side hands over instead.
// the key is given to whatever has focus as if it had arrived itself: the editor moves to the start or end of
// the line on screen, a text field moves its cursor, and anything else scrolls the page to its top or bottom
export interface LineKey {
  key: 'Home' | 'End';
  shift: boolean;
  ctrl: boolean;
}

export function pressLineKey({ key, shift, ctrl }: LineKey): void {
  const focused = document.activeElement as HTMLElement | null;
  const forward = key === 'End';
  if (focused instanceof HTMLTextAreaElement) {
    moveInField(focused, forward, shift, ctrl);
    return;
  }
  if (focused instanceof HTMLInputElement) {
    // a slider takes the key itself, to its minimum or maximum, and a
    // checkbox or button-type input has no cursor for it, so the key
    // scrolls as it would from a button; the rest (number, date and
    // their kin) keep their own caret, which no selection api reaches
    if (focused.type === 'range') {
      moveSlider(focused, forward);
      return;
    }
    if (focused.selectionStart !== null) {
      moveInField(focused, forward, shift, ctrl);
      return;
    }
    if (!['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes(focused.type)) return;
  }
  if (focused instanceof HTMLSelectElement && !focused.multiple) {
    // a closed select picks its first or last option; the synthetic
    // key below cannot do that for it, and the page must not scroll
    pickEdgeOption(focused, forward);
    return;
  }
  const event = new KeyboardEvent('keydown', {
    key,
    code: key,
    shiftKey: shift,
    ctrlKey: ctrl,
    bubbles: true,
    cancelable: true,
  });
  (focused ?? document.body).dispatchEvent(event);
  if (event.defaultPrevented || focused?.isContentEditable) return;
  const scroller = nearestScroller(focused);
  scroller?.scrollTo({ top: forward ? scroller.scrollHeight : 0 });
}

// the scrollable box the key belongs to: the nearest ancestor that can
// actually scroll, a panel or dialog list before the page behind it,
// falling back to the page itself when focus is nowhere scrollable
function nearestScroller(focused: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = focused;
  while (node && node !== document.body) {
    if (node.scrollHeight > node.clientHeight) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node;
    }
    node = node.parentElement;
  }
  return focused?.closest<HTMLElement>('.page-scroll') ?? document.querySelector<HTMLElement>('.page-scroll');
}

// set a control's value the way the web view itself would, past the
// value tracking a framework puts on the element, and tell the page
function setControlValue(control: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype =
    control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(control, value);
  else control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

function moveSlider(slider: HTMLInputElement, forward: boolean): void {
  const target = forward ? slider.max || '100' : slider.min || '0';
  if (slider.value === target) return;
  setControlValue(slider, target);
}

function pickEdgeOption(select: HTMLSelectElement, forward: boolean): void {
  const options = Array.from(select.options);
  const enabled = options
    .map((option, index) => ({ option, index }))
    .filter(
      ({ option }) =>
        !option.disabled &&
        !(option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled),
    );
  const edge = forward ? enabled[enabled.length - 1] : enabled[0];
  if (!edge || edge.index === select.selectedIndex) return;
  setControlValue(select, edge.option.value);
}

// a field's cursor to the start or end of its line, of all of it with ctrl, picking the way there with shift
function moveInField(
  field: HTMLInputElement | HTMLTextAreaElement,
  forward: boolean,
  extend: boolean,
  whole: boolean,
): void {
  const value = field.value;
  const head = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
  const anchor = field.selectionDirection === 'backward' ? field.selectionEnd : field.selectionStart;
  if (head === null || anchor === null) return;
  let target: number;
  if (whole || !(field instanceof HTMLTextAreaElement)) target = forward ? value.length : 0;
  else if (forward) {
    const end = value.indexOf('\n', head);
    target = end === -1 ? value.length : end;
  } else target = value.lastIndexOf('\n', head - 1) + 1;
  if (!extend) {
    field.setSelectionRange(target, target);
    return;
  }
  const from = Math.min(anchor, target);
  const to = Math.max(anchor, target);
  field.setSelectionRange(from, to, target < anchor ? 'backward' : 'forward');
}
