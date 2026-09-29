// Check out the vendored upstreams (vault/) at the revisions pinned in
// upstream.lock.json. They are gitignored, so this lock is what makes a fresh
// clone reproducible.
//
//   node scripts/fetch-upstream.mjs           clone missing, verify existing
//   node scripts/fetch-upstream.mjs --build   also run each upstream's build
//   node scripts/fetch-upstream.mjs --check   verify only; exit 1 on drift
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(path.join(root, "upstream.lock.json"), "utf8"));
const args = new Set(process.argv.slice(2));
const checkOnly = args.has("--check");
const build = args.has("--build");

const git = (cwd, ...gitArgs) =>
  execFileSync("git", gitArgs, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let drift = false;
for (const [name, entry] of Object.entries(lock)) {
  const dir = path.join(root, name);
  if (!/^[0-9a-f]{40}$/.test(entry.revision)) throw new Error(`${name}: revision must be a full SHA`);
  if (!existsSync(path.join(dir, ".git"))) {
    if (checkOnly) {
      console.error(`${name}: missing (run node scripts/fetch-upstream.mjs)`);
      drift = true;
      continue;
    }
    console.log(`${name}: cloning ${entry.remote}`);
    execFileSync("git", ["init", "-q", dir], { stdio: "inherit" });
    git(dir, "remote", "add", "origin", entry.remote);
    execFileSync("git", ["fetch", "--depth", "1", "origin", entry.revision], { cwd: dir, stdio: "inherit" });
    git(dir, "checkout", "-q", "--detach", "FETCH_HEAD");
  }
  const head = git(dir, "rev-parse", "HEAD");
  const dirty = git(dir, "status", "--porcelain", "--untracked-files=no");
  if (head !== entry.revision || dirty) {
    console.error(`${name}: expected ${entry.revision}, found ${head}${dirty ? " with tracked changes" : ""}`);
    drift = true;
    continue;
  }
  console.log(`${name}: ${head} ok`);
  if (build && !checkOnly)
    for (const command of entry.build) {
      console.log(`${name}: ${command}`);
      execFileSync(command, { cwd: dir, stdio: "inherit", shell: true });
    }
}
process.exit(drift ? 1 : 0);
