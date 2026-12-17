import { describe, expect, it } from 'vitest';
import { isSubmitEnter } from './ime';

describe('isSubmitEnter', () => {
  it('accepts a plain Enter', () => {
    expect(isSubmitEnter({ key: 'Enter', nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(true);
    expect(isSubmitEnter({ key: 'Enter' })).toBe(true);
  });

  it('rejects Enter that confirms an IME composition', () => {
    expect(isSubmitEnter({ key: 'Enter', nativeEvent: { isComposing: true, keyCode: 13 } })).toBe(false);
    expect(isSubmitEnter({ key: 'Enter', nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(false);
  });

  it('rejects non-Enter keys', () => {
    expect(isSubmitEnter({ key: 'a', nativeEvent: { isComposing: false } })).toBe(false);
    expect(isSubmitEnter({ key: 'Escape' })).toBe(false);
  });
});
