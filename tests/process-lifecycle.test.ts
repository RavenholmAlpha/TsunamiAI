import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { terminateOwnedProcess } from "../src/runtime/process-lifecycle.js";

// The shell commands of the Engine run in process groups of their own.
it.each([{ detached: false }, { detached: true }])(
  "terminates an owned parent and its live descendant (detached: $detached)",
  async ({ detached }) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-process-tree-"),
    );
    await fs.writeFile(
      path.join(root, "descendant.cjs"),
      "setInterval(() => {}, 1000);\n",
    );
    await fs.writeFile(
      path.join(root, "parent.cjs"),
      `const {spawn}=require('node:child_process');
const child=spawn(process.execPath,[require('node:path').join(__dirname,'descendant.cjs')],{stdio:'ignore',env:process.env,detached:${detached}});
child.once('spawn',()=>process.stdout.write(String(child.pid)+'\\n'));
setInterval(()=>{},1000);
`,
    );
    const child = spawn(process.execPath, [path.join(root, "parent.cjs")], {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    try {
      const descendant = await new Promise<number>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(
          () => reject(new Error("child startup timeout")),
          5000,
        );
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          if (buffer.includes("\n")) {
            clearTimeout(timer);
            resolve(Number(buffer.trim()));
          }
        });
      });
      expect(Number.isSafeInteger(descendant) && descendant > 0).toBe(true);
      expect(() => process.kill(descendant, 0)).not.toThrow();
      await terminateOwnedProcess(child);
      await expect
        .poll(
          () => {
            try {
              process.kill(descendant, 0);
              return true;
            } catch {
              return false;
            }
          },
          { timeout: 3000 },
        )
        .toBe(false);
      await terminateOwnedProcess(child);
    } finally {
      await terminateOwnedProcess(child);
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
  20000,
);
