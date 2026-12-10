import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_ROLES,
  loadRoles,
  parseRoleFile,
} from "../src/runtime/subagent-roles.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("subagent roles", () => {
  it("ships explore and general-purpose", () => {
    expect(BUILTIN_ROLES.explore).toMatchObject({
      isolation: "shared",
      readOnly: true,
      canSpawn: false,
    });
    expect(BUILTIN_ROLES["general-purpose"]).toMatchObject({
      isolation: "worktree",
      readOnly: false,
      canSpawn: true,
    });
  });

  it("ships a verifier with read-only tools and no command or delegation ability", () => {
    const role = BUILTIN_ROLES.verifier;
    expect(role).toMatchObject({
      isolation: "shared",
      readOnly: true,
      canSpawn: false,
    });
    expect(role?.tools).toContain("read");
    for (const tool of [
      "write",
      "edit",
      "bash",
      "powershell",
      "agent",
      "merge_agent",
    ])
      expect(role?.tools).not.toContain(tool);
    expect(role?.instructions).toContain(
      "you cannot execute tests in this role",
    );
    expect(role?.instructions).toContain("Remaining Verification");
  });

  it("parses frontmatter and keeps the body as instructions", () => {
    const role = parseRoleFile(
      "---\nname: reviewer\ndescription: Reviews\ntools: read, grep\nisolation: shared\n---\nBe strict.\n",
      "r.md",
    );
    expect(role).toMatchObject({
      name: "reviewer",
      description: "Reviews",
      tools: ["read", "grep"],
      isolation: "shared",
      readOnly: true,
      canSpawn: false,
      instructions: "Be strict.",
    });
  });

  it("rejects invalid role files with the file name", () => {
    expect(() => parseRoleFile("no frontmatter", "a.md")).toThrow(/a\.md/);
    expect(() => parseRoleFile("---\ndescription: x\n---\n", "b.md")).toThrow(
      /b\.md/,
    );
    expect(() => parseRoleFile("---\nname: c\n---\n", "c.md")).toThrow(/c\.md/);
    expect(() =>
      parseRoleFile(
        "---\nname: d\ndescription: x\nisolation: sideways\n---\n",
        "d.md",
      ),
    ).toThrow(/d\.md/);
    // A shared role with write tools would edit the parent's working tree.
    expect(() =>
      parseRoleFile(
        "---\nname: e\ndescription: x\nisolation: shared\ntools: read, write\n---\n",
        "e.md",
      ),
    ).toThrow(/read-only/);
  });

  it("project roles override user roles override builtins", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-roles-"));
    roots.push(root);
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await fs.mkdir(path.join(project, ".tsunami", "agents"), {
      recursive: true,
    });
    await fs.mkdir(path.join(data, "agents"), { recursive: true });
    await fs.writeFile(
      path.join(data, "agents", "explore.md"),
      "---\nname: explore\ndescription: user\nisolation: shared\n---\n",
    );
    await fs.writeFile(
      path.join(data, "agents", "helper.md"),
      "---\nname: helper\ndescription: user helper\n---\n",
    );
    await fs.writeFile(
      path.join(project, ".tsunami", "agents", "explore.md"),
      "---\nname: explore\ndescription: project\nisolation: shared\n---\n",
    );
    const roles = loadRoles(project, data);
    expect(roles.get("explore")?.description).toBe("project");
    expect(roles.get("helper")?.description).toBe("user helper");
    expect(roles.get("general-purpose")).toBe(BUILTIN_ROLES["general-purpose"]);
  });
});
