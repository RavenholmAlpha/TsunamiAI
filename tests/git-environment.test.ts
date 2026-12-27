import { expect, it } from "vitest";
import { buildGitEnvironment } from "../src/runtime/git.js";

it("removes ambient Git path/config/command overrides but preserves system env and explicit temp index", () => {
  const sanitized = buildGitEnvironment(
    {
      PATH: "system-path",
      HOME: "user-home",
      GIT_DIR: "attacker-repo",
      Git_Work_Tree: "attacker-worktree",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_CONFIG_VALUE_0: "attacker-worktree",
      GIT_SSH_COMMAND: "attacker-command",
      GIT_INDEX_FILE: "attacker-index",
      GIT_AUTHOR_NAME: "attacker-author",
    },
    {
      GIT_INDEX_FILE: "temp-snapshot-index",
      GIT_AUTHOR_NAME: "TSUNAMI",
      GIT_AUTHOR_EMAIL: "tsunami@localhost",
      GIT_COMMITTER_NAME: "TSUNAMI",
      GIT_COMMITTER_EMAIL: "tsunami@localhost",
      GIT_DIR: "ignored-override-repo",
    },
  );
  expect(sanitized).toMatchObject({
    PATH: "system-path",
    HOME: "user-home",
    GIT_INDEX_FILE: "temp-snapshot-index",
    GIT_AUTHOR_NAME: "TSUNAMI",
    GIT_AUTHOR_EMAIL: "tsunami@localhost",
    GIT_COMMITTER_NAME: "TSUNAMI",
    GIT_COMMITTER_EMAIL: "tsunami@localhost",
  });
  expect(sanitized.GIT_TERMINAL_PROMPT).toBeUndefined();
  for (const key of Object.keys(sanitized))
    expect(key.toUpperCase()).not.toBe("GIT_DIR");
  expect(sanitized.Git_Work_Tree).toBeUndefined();
  expect(sanitized.GIT_CONFIG_COUNT).toBeUndefined();
  expect(sanitized.GIT_CONFIG_KEY_0).toBeUndefined();
  expect(sanitized.GIT_CONFIG_VALUE_0).toBeUndefined();
  expect(sanitized.GIT_SSH_COMMAND).toBeUndefined();
});
