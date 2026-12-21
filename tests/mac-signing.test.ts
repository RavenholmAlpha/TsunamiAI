import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { installSearchTools } from "../src/runtime/search-tools.js";

const codesign = (...args: string[]) =>
  spawnSync("codesign", args, { encoding: "utf8" });

describe.skipIf(process.platform !== "darwin")("macOS signing", () => {
  it("signs ad hoc without a certificate and keeps the search tools usable", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-sign-"));
    try {
      const app = path.join(root, "Fixture.app");
      const contents = path.join(app, "Contents");
      const resources = path.join(contents, "Resources");
      const tools = path.join(resources, "upstream", "search-tools");
      await fs.mkdir(path.join(contents, "MacOS"), { recursive: true });
      await fs.mkdir(tools, { recursive: true });
      await fs.writeFile(
        path.join(contents, "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundleIdentifier</key><string>com.tsunami.fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
      );
      // Any small program will do.
      const program = await fs.readFile(
        path.resolve(
          `node_modules/node-pty/prebuilds/darwin-${process.arch}/spawn-helper`,
        ),
      );
      const executables = [
        path.join(contents, "MacOS", "Fixture"),
        path.join(tools, "rg"),
        path.join(tools, "fd"),
      ];
      for (const file of executables)
        await fs.writeFile(file, program, { mode: 0o755 });
      const hash = crypto.createHash("sha256").update(program).digest("hex");
      await fs.writeFile(
        path.join(tools, "manifest.json"),
        JSON.stringify({
          platform: "darwin",
          arch: process.arch,
          files: { rg: hash, fd: hash },
        }),
      );
      const data = path.join(resources, "module.pyc");
      await fs.writeFile(data, Buffer.from([0xcb, 0x0d, 0x0d, 0x0a, 0, 0, 1]));

      const { sign } = await import(
        pathToFileURL(path.resolve("scripts/sign-mac.mjs")).href
      );
      await sign({
        app,
        identity: undefined,
        identityValidation: false,
        platform: "darwin",
        ignore: () => false,
        optionsForFile: () => ({
          hardenedRuntime: true,
          entitlements: path.resolve(
            "node_modules/app-builder-lib/templates/entitlements.mac.plist",
          ),
        }),
      });

      const verified = codesign("--verify", "--deep", "--strict", app);
      expect(verified.status, verified.stderr).toBe(0);
      for (const file of executables)
        expect(codesign("--display", "--verbose", file).stderr).toMatch(
          /flags=0x10002\(adhoc,runtime\)/,
        );
      // codesign would store the signature of a data file in its attributes,
      // which neither the ZIP archive nor a copy of the app preserves.
      expect(codesign("--display", data).status).not.toBe(0);
      await installSearchTools(resources, path.join(root, "agent"));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
