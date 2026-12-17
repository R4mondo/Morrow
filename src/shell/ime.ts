// IME composition guard for Enter-to-submit handlers.
//
// With a CJK input method, Enter first confirms the composition; it must
// not also submit/send/rename. React keyboard events expose the native
// event: `isComposing` is true during composition, and some browsers
// report keyCode 229 for the composition-confirming keydown. Either
// signal means "this Enter belongs to the IME, not to us".

export interface EnterKeyLike {
  key: string;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/** True only for an Enter keydown that is not confirming an IME composition. */
export function isSubmitEnter(e: EnterKeyLike): boolean {
  if (e.key !== 'Enter') return false;
  if (e.nativeEvent?.isComposing) return false;
  if (e.nativeEvent?.keyCode === 229) return false;
  return true;
}
