import fs from "node:fs/promises";
import path from "node:path";

/**
 * Write an executable that speaks the protocol of the scientific kernel and returns its path.
 *
 * onRequest is the source of what it does with a request. It sees id, method and params, answers
 * with reply(result) or fail(message), and leaves notes for the test with write(name, text) in
 * the directory of the executable. Once its input ends, the kernel takes a moment to write
 * "finished" and exits, the way the real one stores its last group of papers.
 *
 * A request can make it ignore the end of its input, so it also watches whether its parent lives:
 * a test run that is killed cannot stop it any more.
 */
export async function writeFakeKernel(
  directory: string,
  onRequest = "reply(method)",
  readyAfterMs = 0,
): Promise<string> {
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, "kernel.cjs");
  await fs.writeFile(
    file,
    `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const write = (name, text) => fs.writeFileSync(path.join(__dirname, name), String(text));
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const counts = {};
let finish = () => setTimeout(() => { write("finished", "yes"); process.exit(0); }, 200);
function onRequest(id, method, params) {
  const reply = (result) => send({ id, ok: true, result });
  const fail = (message) => send({ id, ok: false, error: { type: "MathSkillError", message } });
  const count = (counts[method] = (counts[method] ?? 0) + 1);
  ${onRequest};
}
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(1); }, 500).unref();
write("pid", process.pid);
setTimeout(() => {
  send({ event: "ready" });
  let left = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    const lines = (left + chunk).split("\\n");
    left = lines.pop();
    for (const { id, method, params } of lines.map((line) => JSON.parse(line))) onRequest(id, method, params);
  });
  process.stdin.on("end", () => finish());
}, ${readyAfterMs});
`,
    { mode: 0o755 },
  );
  if (process.platform === "win32") {
    const launcher = path.join(directory, "kernel.cmd");
    await fs.writeFile(
      launcher,
      `@echo off\r\n"${process.execPath}" "${file}" %*\r\n`,
    );
    return launcher;
  }
  return file;
}
