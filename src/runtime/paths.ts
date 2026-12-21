import { realpathSync } from "node:fs";
import path from "node:path";

/**
 * The one name of a file or folder. A folder has several names when a link
 * leads to it (/tmp and /var on macOS) or when the file system ignores case and
 * Unicode form; a child process always reports this one as its directory.
 * The missing end of a path is kept as it is.
 */
export function canonicalPath(value: string): string {
  const absolute = path.resolve(value);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute
      ? absolute
      : path.join(canonicalPath(parent), path.basename(absolute));
  }
}

/** Whether two paths lead to the same place. */
export function samePath(left: string, right: string): boolean {
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}
