/** Embedded in the Engine permission extension; test this generated code directly. */
export const PATH_PERMISSION_SOURCE = String.raw`
const NATIVE_PATH_TOOLS = ["read", "write", "edit", "grep", "find", "ls"];

function nativePath(value) {
  let normalized = value.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (process.platform === "win32" && normalized.startsWith("/") && !normalized.startsWith("//") && !normalized.includes("\\")) {
    const match = normalized.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (match) normalized = match[1].toUpperCase() + ":\\" + (match[2] || "").replaceAll("/", "\\");
  }
  if (normalized === "~") normalized = homedir();
  else if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) normalized = path.join(homedir(), normalized.slice(2));
  if (normalized.startsWith("file://")) normalized = fileURLToPath(normalized);
  if (!normalized.trim() || normalized.includes(String.fromCharCode(0))) throw new Error("Invalid normalized path");
  return path.resolve(ROOT, normalized);
}

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

// Resolve the closest existing ancestor for a new file. A dangling link or a
// permission error is not a missing directory and must not be silently ignored.
function physicalPath(target) {
  let current = target;
  const suffix = [];
  for (;;) {
    try {
      lstatSync(current);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.unshift(path.basename(current));
      current = parent;
      continue;
    }
    return path.resolve(realpathSync(current), ...suffix);
  }
}

function pathBoundary(name, value) {
  try {
    const target = NATIVE_PATH_TOOLS.includes(name) ? nativePath(value) : path.resolve(ROOT, value);
    const physicalRoot = realpathSync(ROOT);
    const physicalTarget = physicalPath(target);
    return { outside: !contained(ROOT, target) || !contained(physicalRoot, physicalTarget) };
  } catch {
    return { outside: false, invalid: "Cannot safely resolve the target path; the operation was blocked." };
  }
}
`;
