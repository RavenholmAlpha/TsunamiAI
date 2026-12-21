import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

/**
 * Stage the Engine (`dist-engine/`) for Electron packaging.
 *
 * engine/node_modules links the Engine's own packages to engine/packages, so
 * copying it into an installer leaves dangling links and the Engine cannot
 * start. This stages the form the Engine is published in instead: the bundle,
 * the assets it reads from its package directory, and the packages it loads at
 * run time, all as real files.
 */

const engine = path.resolve("engine");
const codingAgent = path.join(engine, "packages", "coding-agent");
const ai = path.join(engine, "packages", "ai");
const destination = path.resolve("dist-engine");
const stagedAgent = path.join(destination, "tsunami-coding-agent");
const stagedAi = path.join(destination, "tsunami-ai");

// Packages that engine/scripts/build-coding-agent-bundle.mjs leaves external.
const EXTERNAL_PACKAGES = [
  "@earendil-works/chord",
  "@silvia-odwyer/photon-node",
  "jiti",
];

for (const built of [
  path.join(codingAgent, "dist", "bundle", "rpc-entry.js"),
  path.join(ai, "dist", "auth", "oauth", "load.js"),
  ...EXTERNAL_PACKAGES.map((name) => path.join(engine, "node_modules", name)),
]) {
  if (!existsSync(built))
    throw new Error(
      `The Engine is not built: ${built} is missing. Run: npm --prefix engine ci --ignore-scripts && npm --prefix engine run build:offline`,
    );
}

/** Source maps, type declarations and documentation are not needed at run time. */
const isRuntimeFile = (file) =>
  !/\.(map|d\.[cm]?ts|md)$/i.test(file) ||
  /^licen[cs]e/i.test(path.basename(file));

async function copy(from, to) {
  // A workspace package is a link; its files are what has to be shipped.
  await fs.cp(await fs.realpath(from), to, {
    recursive: true,
    filter: isRuntimeFile,
  });
}

await fs.rm(destination, { recursive: true, force: true });

for (const name of [
  "package.json",
  "dist/bundle",
  "dist/core/export-html/template.html",
  "dist/core/export-html/template.css",
  "dist/core/export-html/template.js",
  "dist/core/export-html/vendor",
]) {
  const source = path.join(codingAgent, name);
  if (existsSync(source)) await copy(source, path.join(stagedAgent, name));
}
const themes = path.join("dist", "modes", "interactive", "theme");
for (const name of await fs.readdir(path.join(codingAgent, themes)))
  if (name.endsWith(".json"))
    await copy(
      path.join(codingAgent, themes, name),
      path.join(stagedAgent, themes, name),
    );

for (const name of EXTERNAL_PACKAGES) {
  const source = path.join(engine, "node_modules", name);
  const { files } = JSON.parse(
    await fs.readFile(path.join(source, "package.json"), "utf8"),
  );
  for (const published of ["package.json", ...files]) {
    const from = path.join(source, published);
    if (existsSync(from) && isRuntimeFile(from))
      await copy(from, path.join(stagedAgent, "node_modules", name, published));
  }
}

// The bundle drops the notices of the packages it contains.
const shrinkwrap = JSON.parse(
  await fs.readFile(path.join(codingAgent, "npm-shrinkwrap.json"), "utf8"),
);
const notices = [];
for (const key of Object.keys(shrinkwrap.packages).filter(Boolean)) {
  const directory = path.join(engine, key);
  if (!existsSync(directory)) continue;
  for (const name of await fs.readdir(directory))
    if (/^(licen[cs]e|notice)/i.test(name))
      notices.push(
        `=== ${key.slice("node_modules/".length)} ===\n${await fs.readFile(path.join(directory, name), "utf8")}`,
      );
}
await fs.writeFile(
  path.join(stagedAgent, "THIRD-PARTY-LICENSES.txt"),
  `${notices.join("\n\n")}\n`,
);

// The Host loads the ChatGPT/Codex sign-in from this separate copy.
const oauth = path.join(ai, "dist", "auth", "oauth");
await build({
  entryPoints: (await fs.readdir(oauth))
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join(oauth, name)),
  outdir: path.join(stagedAi, "auth", "oauth"),
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "warning",
});
await copy(path.join(ai, "package.json"), path.join(stagedAi, "package.json"));
await copy(
  path.join(ai, "dist", "providers", "data", "openai-codex.json"),
  path.join(stagedAi, "providers", "data", "openai-codex.json"),
);

console.log(`Staged the Engine at ${destination}`);
