import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";
import { git, setup } from "./subagent-fixture.js";

it("does not abort or alter a pre-existing user merge conflict", async () => {
  const env = await setup();
  const service = new GitService();
  const branch = (await git(env.repo, ["branch", "--show-current"])).trim();
  await git(env.repo, ["checkout", "-b", "worker"]);
  await fs.writeFile(path.join(env.repo, "README.md"), "worker\n");
  await git(env.repo, ["commit", "-qam", "worker change"]);
  await git(env.repo, ["checkout", branch]);
  await fs.writeFile(path.join(env.repo, "README.md"), "parent\n");
  await git(env.repo, ["commit", "-qam", "parent change"]);
  expect((await service.run(env.repo, ["merge", "worker"])).ok).toBe(false);
  const head = await git(env.repo, ["rev-parse", "MERGE_HEAD"]);
  const conflict = await fs.readFile(path.join(env.repo, "README.md"));
  const index = await fs.readFile(path.join(env.repo, ".git", "index"));
  const rejected = await service.merge(env.repo, "worker");
  expect(rejected).toMatchObject({
    ok: false,
    error: expect.stringMatching(/existing Git operation/),
  });
  expect(await git(env.repo, ["rev-parse", "MERGE_HEAD"])).toBe(head);
  expect(await fs.readFile(path.join(env.repo, "README.md"))).toEqual(conflict);
  expect(await fs.readFile(path.join(env.repo, ".git", "index"))).toEqual(
    index,
  );
  expect(await service.merge(env.repo, "--abort")).toMatchObject({
    ok: false,
    error: "Invalid merge branch",
  });
  expect(await git(env.repo, ["rev-parse", "MERGE_HEAD"])).toBe(head);
});

it("refuses an existing rebase marker before attempting Git merge", async () => {
  const env = await setup();
  const marker = path.join(env.repo, ".git", "rebase-merge");
  await fs.mkdir(marker);
  await fs.writeFile(path.join(marker, "fixture"), "keep");
  const result = await new GitService().merge(env.repo, "HEAD");
  expect(result).toMatchObject({
    ok: false,
    error: expect.stringMatching(/existing Git operation/),
  });
  expect(await fs.readFile(path.join(marker, "fixture"), "utf8")).toBe("keep");
});
