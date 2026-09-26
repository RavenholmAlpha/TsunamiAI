import { spawnSync } from "node:child_process";

const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: "inherit", shell: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// Rebuild native modules for Electron before compiling and checking the packaged host.
run("npm", ["run", "rebuild:electron"]);
run("npm", ["run", "build:electron"]);
run("npm", ["run", "verify:packaged-host"]);
