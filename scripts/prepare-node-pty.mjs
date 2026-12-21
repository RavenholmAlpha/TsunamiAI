import fs from "node:fs";
import path from "node:path";

// The published node-pty package contains a spawn-helper that is not
// executable, and its own install scripts leave it that way. Every terminal on
// macOS then fails with "posix_spawnp failed".
const prebuilds = path.resolve("node_modules", "node-pty", "prebuilds");
for (const target of ["darwin-arm64", "darwin-x64"]) {
  const helper = path.join(prebuilds, target, "spawn-helper");
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
}
