/** Messages rendered at first; older ones load on demand in PAGE steps. */
export const INITIAL_WINDOW = 80;
export const WINDOW_PAGE = 80;

/**
 * Keep only the newest `size` items mounted. Long transcripts otherwise mount
 * every row (and parse every Markdown body) on each session switch.
 */
export function windowMessages<T>(
  items: readonly T[],
  size: number,
): { visible: readonly T[]; hidden: number } {
  const count = Math.max(0, Math.floor(size));
  if (items.length <= count) return { visible: items, hidden: 0 };
  return {
    visible: items.slice(items.length - count),
    hidden: items.length - count,
  };
}
