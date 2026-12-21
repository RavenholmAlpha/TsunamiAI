import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { detectEngineRpcEntry } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

function node(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
}

function stage(root: string) {
  return node(root, path.resolve("scripts/stage-engine.mjs"));
}

/** A built Engine as npm workspaces leave it: chord is a link into packages/. */
async function engineCheckout(): Promise<string> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-engine-staging-"),
  );
  roots.push(root);
  const files: Record<string, string> = {
    "packages/coding-agent/package.json": JSON.stringify({
      name: "@tsunami/coding-agent",
      version: "1.2.3",
      type: "module",
    }),
    "packages/coding-agent/npm-shrinkwrap.json": JSON.stringify({
      packages: { "": {}, "node_modules/jiti": {} },
    }),
    "packages/coding-agent/src/rpc-entry.ts": "",
    "packages/coding-agent/dist/bundle/rpc-entry.js": `
      import { createRequire } from "node:module";
      import { chord } from "@earendil-works/chord";
      const require = createRequire(import.meta.url);
      console.log(chord, require("jiti"), require("@silvia-odwyer/photon-node"));
    `,
    "packages/coding-agent/dist/modes/interactive/theme/dark.json": "{}",
    "packages/coding-agent/dist/modes/interactive/theme/theme.js": "",
    "packages/coding-agent/dist/core/export-html/template.html": "<html>",
    "packages/coding-agent/dist/core/export-html/vendor/marked.min.js": "",
    "packages/ai/package.json": JSON.stringify({ type: "module" }),
    "packages/ai/dist/auth/oauth/load.js": `
      const provider = "./openai-codex.js";
      export const loadOpenAICodexOAuth = async () =>
        (await import(provider)).openaiCodexOAuth;
    `,
    "packages/ai/dist/auth/oauth/openai-codex.js": `
      import { sleep } from "../../utils/sleep.js";
      export const openaiCodexOAuth = { sleep };
    `,
    "packages/ai/dist/utils/sleep.js": `export const sleep = "sleep";`,
    "packages/ai/dist/providers/data/openai-codex.json": "{}",
    "packages/chord/package.json": JSON.stringify({
      name: "@earendil-works/chord",
      type: "module",
      exports: "./dist/index.js",
      files: ["dist", "README.md"],
    }),
    "packages/chord/README.md": "",
    "packages/chord/src/index.ts": "",
    "packages/chord/dist/index.js": `export const chord = "chord";`,
    "packages/chord/dist/index.js.map": "{}",
    "packages/chord/dist/index.d.ts": "",
    "node_modules/jiti/package.json": JSON.stringify({
      main: "./lib/jiti.cjs",
      files: ["lib", "register.cjs"],
    }),
    "node_modules/jiti/LICENSE": "jiti license text",
    "node_modules/jiti/lib/jiti.cjs": `module.exports = "jiti";`,
    "node_modules/@silvia-odwyer/photon-node/package.json": JSON.stringify({
      main: "photon_rs.js",
      files: ["photon_rs.js"],
    }),
    "node_modules/@silvia-odwyer/photon-node/photon_rs.js": `module.exports = "photon";`,
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, "engine", name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  const scope = path.join(root, "engine", "node_modules", "@earendil-works");
  await fs.mkdir(scope, { recursive: true });
  await fs.symlink(
    "../../packages/chord",
    path.join(scope, "chord"),
    "junction",
  );
  return root;
}

describe("packaged Engine", () => {
  it("is staged as real files that work without the checkout", async () => {
    const root = await engineCheckout();
    const result = stage(root);
    expect(result.status, result.stderr).toBe(0);
    await fs.rm(path.join(root, "engine"), { recursive: true });

    const staged = path.join(root, "dist-engine");
    const agent = path.join(staged, "tsunami-coding-agent");
    const started = node(root, path.join(agent, "dist/bundle/rpc-entry.js"));
    expect(started.stderr).toBe("");
    expect(started.stdout.trim()).toBe("chord jiti photon");

    const loader = path.join(staged, "tsunami-ai/auth/oauth/load.js");
    const oauth = node(
      root,
      "--input-type=module",
      "-e",
      `import { loadOpenAICodexOAuth } from ${JSON.stringify(pathToFileURL(loader).href)};
       console.log((await loadOpenAICodexOAuth()).sleep);`,
    );
    expect(oauth.stderr).toBe("");
    expect(oauth.stdout.trim()).toBe("sleep");

    const entries = await fs.readdir(staged, {
      recursive: true,
      withFileTypes: true,
    });
    expect(entries.filter((entry) => entry.isSymbolicLink())).toEqual([]);
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path
          .relative(staged, path.join(entry.parentPath, entry.name))
          .split(path.sep)
          .join("/"),
      )
      .sort();
    expect(files).toEqual([
      "tsunami-ai/auth/oauth/load.js",
      "tsunami-ai/auth/oauth/openai-codex.js",
      "tsunami-ai/package.json",
      "tsunami-ai/providers/data/openai-codex.json",
      "tsunami-coding-agent/THIRD-PARTY-LICENSES.txt",
      "tsunami-coding-agent/dist/bundle/rpc-entry.js",
      "tsunami-coding-agent/dist/core/export-html/template.html",
      "tsunami-coding-agent/dist/core/export-html/vendor/marked.min.js",
      "tsunami-coding-agent/dist/modes/interactive/theme/dark.json",
      "tsunami-coding-agent/node_modules/@earendil-works/chord/dist/index.js",
      "tsunami-coding-agent/node_modules/@earendil-works/chord/package.json",
      "tsunami-coding-agent/node_modules/@silvia-odwyer/photon-node/package.json",
      "tsunami-coding-agent/node_modules/@silvia-odwyer/photon-node/photon_rs.js",
      "tsunami-coding-agent/node_modules/jiti/lib/jiti.cjs",
      "tsunami-coding-agent/node_modules/jiti/package.json",
      "tsunami-coding-agent/package.json",
    ]);
    expect(
      await fs.readFile(path.join(agent, "THIRD-PARTY-LICENSES.txt"), "utf8"),
    ).toContain("jiti license text");
  });

  it("is refused with the build command when the Engine has not been built", async () => {
    const root = await engineCheckout();
    await fs.rm(path.join(root, "engine/packages/coding-agent/dist/bundle"), {
      recursive: true,
    });
    const result = stage(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("npm --prefix engine run build:offline");
  });

  it("is found by the Host at the place the installer puts it", async () => {
    const root = await engineCheckout();
    expect(stage(root).status).toBe(0);
    const resources = path.join(root, "Resources");
    await fs.mkdir(resources);
    await fs.rename(
      path.join(root, "dist-engine"),
      path.join(resources, "upstream"),
    );
    const runtime = process as NodeJS.Process & { resourcesPath?: string };
    const previous = runtime.resourcesPath;
    runtime.resourcesPath = resources;
    try {
      expect(detectEngineRpcEntry(path.join(root, "engine")).entryPath).toBe(
        path.join(
          resources,
          "upstream/tsunami-coding-agent/dist/bundle/rpc-entry.js",
        ),
      );
    } finally {
      if (previous === undefined)
        Reflect.deleteProperty(runtime, "resourcesPath");
      else runtime.resourcesPath = previous;
    }
  });

  it("is the only Engine the installer ships, never the linked workspace", async () => {
    const config = JSON.parse(await fs.readFile("package.json", "utf8")) as {
      scripts: Record<string, string>;
      build: { extraResources: Array<{ from: string; to: string }> };
    };
    expect(config.scripts.build).toContain("npm run build:engine");
    expect(config.build.extraResources).toContainEqual({
      from: "dist-engine",
      to: "upstream",
    });
    expect(
      config.build.extraResources.filter(({ from }) =>
        /^(engine|vault)\//.test(from),
      ),
    ).toEqual([]);
  });
});
