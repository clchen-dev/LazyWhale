/**
 * A key that belongs to the input method: the Enter that takes a candidate must not send. WebKit (Safari, the Mac app)
 * ends the composition before that keydown, so `isComposing` is false there; the key code still says 229.
 */
export const composing = (e: { isComposing: boolean; keyCode: number }): boolean => e.isComposing || e.keyCode === 229;
