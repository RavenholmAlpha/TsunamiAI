/** Embedded in the Engine permission extension; test this generated code directly. */
export const PATH_PERMISSION_SOURCE = String.raw`
const NATIVE_PATH_TOOLS = ["read", "write", "edit", "grep", "find", "ls"];

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

function nativePath(value) {
  let normalized = value;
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

// Only the native function reports the stored spelling on a file system that
// ignores case, as on macOS. Windows compares paths without case anyway.
const realPath = process.platform === "win32" ? realpathSync : realpathSync.native;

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
    return path.resolve(realPath(current), ...suffix);
  }
}

// A model often types an ordinary space where the name has another kind of space, a straight
// apostrophe for a typographic one, or composes an accented letter differently.
const similar = (name) => name.normalize("NFC").replace(UNICODE_SPACES, " ").replaceAll("\u2019", "'");

// Whether the file system takes a name in this folder for the same one in another case.
function ignoresCase(directory, name) {
  try {
    const [upper, lower] = [name.toUpperCase(), name.toLowerCase()].map((spelling) => lstatSync(path.join(directory, spelling), { bigint: true }));
    return upper.ino === lower.ino && upper.dev === lower.dev;
  } catch {
    return false;
  }
}

function lookAlikes(directory, segment) {
  let names = [];
  try {
    names = readdirSync(directory);
  } catch {
    // It cannot be listed, but may still be entered.
  }
  const wanted = similar(segment);
  const alike = names.filter((name) => similar(name) === wanted);
  if (alike.length) return alike;
  // The file system may know the name though the list does not show it: in a folder that cannot
  // be listed, or in another case. Then the path goes on under the name as it is typed.
  if (existsSync(path.join(directory, segment))) return [segment];
  // Where it ignores case, a name that looks alike apart from its case is meant as well.
  return names.filter((name) => similar(name).toLowerCase() === wanted.toLowerCase() && ignoresCase(directory, name));
}

// The name that exists is the one that is meant.
function existingPath(target) {
  const { root } = path.parse(target);
  const segments = target.slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  for (const [index, segment] of segments.entries()) {
    let names = [segment];
    try {
      lstatSync(path.join(current, segment));
    } catch {
      names = lookAlikes(current, segment);
    }
    if (names.length !== 1) return path.join(current, ...segments.slice(index));
    current = path.join(current, names[0]);
  }
  return current;
}

const READ_TOOLS = ["read", "read_file"];
const LOOKING_TOOLS = [...READ_TOOLS, "grep", "find", "ls"];
const SEVERAL_NAMES = "Several names differ from this one only in spaces, accents or apostrophes. List the folder and give the exact name.";

// What the Engine's read tool opens when it is given a name: the name itself or, if that does not
// exist, the first of its other spellings that does (resolveReadPath in the Engine). Only the file
// system knows which names it takes for the same one, in another case for example, so it is asked
// what the Engine asks it, in the same order.
function engineReadPath(given) {
  const decomposed = given.normalize("NFD");
  const spellings = [given, given.replace(/ (AM|PM)\./gi, "\u202F$1."), decomposed, given.replaceAll("'", "\u2019"), decomposed.replaceAll("'", "\u2019")];
  return spellings.find((spelling) => existsSync(spelling)) ?? given;
}

// The Engine's read tool looks for a name that does not exist under other spellings: other
// spaces, a typographic apostrophe, decomposed letters, in any part of the path. Whatever it
// could open that way is found here first, so that it reads no file that was not judged.
function targetPath(name, typed) {
  const target = existingPath(typed);
  if (!READ_TOOLS.includes(name) || existsSync(target)) return target;
  const { root } = path.parse(target);
  let found = [root];
  for (const segment of target.slice(root.length).split(path.sep).filter(Boolean))
    found = found.flatMap((directory) => lookAlikes(directory, segment).map((entry) => path.join(directory, entry)));
  if (found.length > 1) throw new Error(SEVERAL_NAMES);
  return engineReadPath(found[0] ?? target);
}

// The skills that the Engine names in its system prompt: folders, or files that stand alone.
let skillPaths = [];
// The cut output of a command names the file that holds the whole of it.
const WHOLE_OUTPUT = /^tsunami-(?:bash|powershell)-[0-9a-f]+\.log$/;

// Whether the app itself sends the model to this file.
function isOffered(place) {
  if (WHOLE_OUTPUT.test(path.basename(place)) && path.dirname(place) === realPath(tmpdir())) return true;
  return skillPaths.some((skill) => existsSync(skill) && contained(realPath(skill), place));
}

// The Engine replaces every kind of space in a path by an ordinary one and then does not find
// the file. It leaves a file URL as it is, so that is how it is given a name it would change.
function pathBoundary(name, value) {
  try {
    const native = NATIVE_PATH_TOOLS.includes(name);
    const target = targetPath(name, native ? nativePath(value) : path.resolve(ROOT, value));
    const enginePath = native && target !== nativePath(value.replace(UNICODE_SPACES, " ")) ? pathToFileURL(target).href : undefined;
    const place = physicalPath(target);
    const outside = !contained(realPath(ROOT), place) && !(LOOKING_TOOLS.includes(name) && isOffered(place));
    return { outside, enginePath, target };
  } catch (error) {
    return { outside: false, invalid: error?.message === SEVERAL_NAMES ? SEVERAL_NAMES : "Cannot safely resolve the target path; the operation was blocked." };
  }
}
`;
