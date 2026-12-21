import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  importProblems,
  linkProblems,
  systemVersionProblems,
  walk,
} from "./package-contents.js";

let root: string;
let app: string;

async function write(file: string, text = ""): Promise<void> {
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(path.join(root, file), text);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-package-contents-"));
  app = path.join(root, "app");
  await fs.mkdir(app);
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("links in a package", () => {
  it("accepts links between files of the package", async () => {
    await write("app/lib/python3.12");
    await fs.symlink("python3.12", path.join(app, "lib", "python3"));
    expect(linkProblems(app)).toEqual([]);
  });

  it("looks at links but does not follow them", async () => {
    await write("app/lib/index.js");
    await fs.symlink(".", path.join(app, "lib", "self"));
    const listed = [...walk(app)].map((entry) => entry.name).sort();
    expect(listed).toEqual(["index.js", "lib", "self"]);
    expect(await importProblems(app, ["lib"])).toEqual([]);
  });

  it("reports links that dangle, leave the package or are absolute", async () => {
    await write("packages/ai/index.js");
    await write("app/inside.js");
    await fs.mkdir(path.join(app, "node_modules"));
    for (const [name, target] of [
      ["absolute", path.join(app, "inside.js")],
      ["dangling", "../../engine/missing"],
      ["escaping", "../../packages/ai"],
    ] as const)
      await fs.symlink(target, path.join(app, "node_modules", name));

    expect(linkProblems(app)).toEqual([
      `node_modules/absolute is a link to ${app}/inside.js, which is an absolute path`,
      "node_modules/dangling is a link to ../../engine/missing, which is outside of the package",
      "node_modules/escaping is a link to ../../packages/ai, which is outside of the package",
    ]);

    await fs.rm(path.join(app, "node_modules"), { recursive: true });
    await fs.symlink("missing.js", path.join(app, "link.js"));
    expect(linkProblems(app)).toEqual([
      "link.js is a link to missing.js, which does not exist",
    ]);
  });
});

describe.skipIf(process.platform !== "darwin")("macOS version", () => {
  it("reports programs that need a newer macOS than the app promises", async () => {
    await write("app/readme.txt", "no program");
    const prebuilds = path.resolve("node_modules/node-pty/prebuilds");
    const helper = path.join(
      prebuilds,
      `darwin-${process.arch}`,
      "spawn-helper",
    );
    await fs.copyFile(helper, path.join(app, "helper"));
    expect(systemVersionProblems(app, "99.0")).toEqual([]);
    expect(systemVersionProblems(app, "10.1")).toEqual([
      expect.stringMatching(/^helper needs macOS [\d.]+, but .* macOS 10\.1$/),
    ]);
  });
});

describe("imports in a package", () => {
  it("accepts nested packages, native modules, electron and caught imports", async () => {
    await write(
      "app/dist/main.js",
      `import { app } from "electron";
       import originalFs from "original-fs";
       import fs from "node:fs";
       import { value } from "dep";
       const extra = await import("extra").catch(() => undefined);
       export default [app, originalFs, fs, value, extra];`,
    );
    await write("app/node_modules/dep/package.json", '{"main":"index.js"}');
    await write(
      "app/node_modules/dep/index.js",
      `let optional; try { optional = require("optional"); } catch {}
       exports.value = [optional, require("nested"), require("./addon.node")];`,
    );
    await write("app/node_modules/dep/addon.node");
    await write("app/node_modules/dep/node_modules/nested/index.js");
    await write("app/dist/main.cjs", "module.exports = require('dep');");
    expect(await importProblems(app, ["dist"])).toEqual([]);
  });

  it("names a package that is missing, also behind a lazy import", async () => {
    await write(
      "app/dist/main.js",
      'export default () => import("./lazy.js");',
    );
    await write("app/dist/lazy.js", 'import "dep";');
    await write(
      "app/node_modules/dep/index.js",
      'exports.webhook = require("standardwebhooks");',
    );
    expect(await importProblems(app, ["dist"])).toEqual([
      'node_modules/dep/index.js: Could not resolve "standardwebhooks"',
    ]);
  });

  it("does not accept a package that is only found outside", async () => {
    await write("app/dist/main.js", 'import "dep";');
    await write("node_modules/dep/index.js");
    expect(await importProblems(app, ["dist"])).toEqual([
      "dist/main.js: imports ../node_modules/dep/index.js, which is outside of the package",
    ]);
  });
});
