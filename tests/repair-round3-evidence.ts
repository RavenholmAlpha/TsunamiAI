import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve("output/quality-repair-round3/evidence");
const run = path.join(
  root,
  new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid +
    "-" +
    crypto.randomUUID(),
);
function inside(parent: string, target: string): boolean {
  const rel = path.relative(parent, target);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
  );
}
export async function prepareRound3Evidence(): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  const realRoot = await fs.realpath(root);
  await fs.mkdir(run, { recursive: false });
  const realRun = await fs.realpath(run);
  if (!inside(realRoot, realRun))
    throw new Error("Round-three evidence directory escapes its root");
}
export function round3EvidencePath(...parts: string[]): string {
  const target = path.resolve(run, ...parts);
  if (!inside(run, target))
    throw new Error("Round-three evidence path escapes its unique run");
  if (inside(path.resolve("output/maturity-independent"), target))
    throw new Error("Refusing frozen t4 evidence path");
  return target;
}
