import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";
import { COMPUTE_EXAMPLES } from "../src/runtime/sci/compute-examples.js";
import { resolveSciPython } from "../src/runtime/sci/sci-runtime.js";

const kernel = path.resolve("python/mathskill");

it("shows the model a task for each operation that the kernel computes as it stands", () => {
  const answers = JSON.parse(
    execFileSync(
      resolveSciPython().executable,
      [
        "-c",
        `import json, sys
from mathskill.compute import OPERATIONS, execute_task
tasks = json.load(sys.stdin)
def answer(task):
    try:
        return execute_task(task)["status"]
    except Exception as error:
        return str(error)
print(json.dumps({"operations": sorted(OPERATIONS), "answers": {task["operation"]: answer(task) for task in tasks}}))`,
      ],
      {
        input: JSON.stringify(COMPUTE_EXAMPLES),
        env: { ...process.env, PYTHONPATH: path.join(kernel, "src") },
        encoding: "utf8",
      },
    ),
  ) as { operations: string[]; answers: Record<string, string> };
  expect(answers.answers).toEqual(
    Object.fromEntries(answers.operations.map((name) => [name, "success"])),
  );
}, 60_000);
