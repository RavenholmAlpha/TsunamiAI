/** Prompts kept for Up/Down recall, newest last. */
export const MAX_HISTORY = 50;

export function pushHistory(
  history: readonly string[],
  prompt: string,
): readonly string[] {
  const value = prompt.trim();
  if (!value || history[history.length - 1] === value) return history;
  return [...history.filter((item) => item !== value), value].slice(
    -MAX_HISTORY,
  );
}

/**
 * Step through history like a shell. `index` is the position being shown,
 * or undefined while editing a fresh prompt. Returns the new index and the
 * text to show (the draft when stepping past the newest entry).
 */
export function stepHistory(
  history: readonly string[],
  index: number | undefined,
  direction: "up" | "down",
  draft: string,
): { index: number | undefined; text: string } {
  if (history.length === 0) return { index, text: draft };
  if (direction === "up") {
    const next =
      index === undefined ? history.length - 1 : Math.max(0, index - 1);
    return { index: next, text: history[next] ?? draft };
  }
  if (index === undefined) return { index, text: draft };
  const next = index + 1;
  if (next >= history.length) return { index: undefined, text: draft };
  return { index: next, text: history[next] ?? draft };
}

/** Image files from a paste or drop, limited to types the Host accepts. */
export const PASTE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export function imageFiles(list: ArrayLike<File> | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file) => PASTE_IMAGE_TYPES.has(file.type));
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
