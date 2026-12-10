import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const base = path.resolve("output/quality-repair-round2/independent-evidence");
const frozen = path.resolve("output/maturity-independent");
const runDirectory = path.resolve(
  process.env.TSUNAMI_INDEPENDENT_EVIDENCE_DIR ||
    path.join(
      base,
      new Date().toISOString().replace(/[:.]/g, "-") +
        "-" +
        process.pid +
        "-" +
        crypto.randomUUID(),
    ),
);
function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}
if (!isWithin(base, runDirectory))
  throw new Error(
    "Independent evidence output must be under output/quality-repair-round2/independent-evidence",
  );
export function independentEvidencePath(...segments: string[]): string {
  const target = path.resolve(runDirectory, ...segments);
  if (!isWithin(runDirectory, target))
    throw new Error("Independent evidence path escapes its run directory");
  if (isWithin(frozen, target))
    throw new Error(
      "Refusing to write frozen output/maturity-independent evidence",
    );
  return target;
}
export async function prepareIndependentEvidence(): Promise<void> {
  await fs.mkdir(base, { recursive: true });
  const baseReal = await fs.realpath(base);
  const parent = path.dirname(runDirectory);
  await fs.mkdir(parent, { recursive: true });
  const parentReal = await fs.realpath(parent);
  if (!isWithin(baseReal, parentReal))
    throw new Error(
      "Independent evidence run directory resolves outside protected evidence root",
    );
  await fs.mkdir(runDirectory, { recursive: false });
  const runReal = await fs.realpath(runDirectory);
  const frozenReal = await fs.realpath(frozen).catch(() => frozen);
  if (!isWithin(baseReal, runReal) || isWithin(frozenReal, runReal))
    throw new Error(
      "Refusing to write outside the unique independent evidence root",
    );
}
export function independentEvidenceRunDirectory(): string {
  return runDirectory;
}
