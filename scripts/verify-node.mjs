import { spawnSync } from "node:child_process";

const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: "inherit", shell: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// Native modules must match the active Node ABI before running Node fixtures.
run("npm", ["run", "rebuild:node"]);
run("npm", ["test"]);
run("npm", ["run", "verify:engine"]);
run("npm", ["run", "verify:vault"]);
