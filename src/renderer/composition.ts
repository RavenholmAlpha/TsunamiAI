/**
 * While an input method composes a word, Enter takes the candidate, Escape drops
 * it and the arrows move between candidates. If the app saw these keys too, it
 * would send the message or close the panel half way through a word.
 */
export function installCompositionGuard(): void {
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) event.stopImmediatePropagation();
    },
    true,
  );
}
