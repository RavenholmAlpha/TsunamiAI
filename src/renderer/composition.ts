/**
 * While an input method composes a word, Enter takes the candidate, Escape drops
 * it and the arrows move between candidates. If the app saw these keys too, it
 * would send the message or close the panel half way through a word.
 *
 * Windows IMEs (Sogou, Microsoft Pinyin) and WebKit can report keyCode === 229
 * with isComposing === false, or emit keydown(Enter) in the same turn right
 * after compositionend. Guard all three boundaries.
 */
export function isImeComposingKeyEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
}

export function installCompositionGuard(): void {
  let composing = false;
  let justEnded = false;
  let graceTimer: number | undefined;

  window.addEventListener(
    "compositionstart",
    () => {
      composing = true;
      justEnded = false;
      if (graceTimer !== undefined) {
        window.clearTimeout(graceTimer);
        graceTimer = undefined;
      }
    },
    true,
  );

  window.addEventListener(
    "compositionend",
    () => {
      composing = false;
      justEnded = true;
      if (graceTimer !== undefined) window.clearTimeout(graceTimer);
      // Clear on the next macrotask so same-turn IME commit Enter events are
      // swallowed without blocking subsequent real Enter presses.
      graceTimer = window.setTimeout(() => {
        justEnded = false;
        graceTimer = undefined;
      }, 0);
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (event) => {
      if (
        isImeComposingKeyEvent(event) ||
        composing ||
        (justEnded && event.key === "Enter")
      ) {
        event.stopImmediatePropagation();
      }
    },
    true,
  );
}
