/** Protocols the app may hand to the OS or render as clickable links. */
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * True when the URL is absolute and uses an allowlisted protocol. Anything
 * else (javascript:, data:, file:, custom schemes, relative paths) is refused,
 * because the result is either rendered as a link or passed to
 * shell.openExternal, which would launch arbitrary protocol handlers.
 */
export function isSafeExternalUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192)
    return false;
  // Browsers strip control characters and whitespace from schemes, so a
  // "java\tscript:" href would still execute; reject them outright.
  if (/[\u0000-\u001f\u007f\s]/.test(value.trim()) || value !== value.trim())
    return false;
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Escape text for use inside an HTML attribute or text node. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The HTML of a link's label without the links in it: one link holds no other. */
export function withoutLinks(label: string): string {
  return label.replace(/<\/?a\b[^>]*>/g, "");
}
