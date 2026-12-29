import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  completeSlashInput,
  filterSlashCommands,
  parseModePrompt,
  parseSlashQuery,
  SLASH_COMMANDS,
  type SlashCommand,
} from "../src/renderer/slashCommands.js";

const names = (commands: SlashCommand[]) => commands.map((c) => c.name);

describe("composer slash commands", () => {
  it("declares reproducible Node and Electron verification scripts", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.resolve("package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    expect(packageJson.scripts?.["verify:node"]).toBe(
      "node scripts/verify-node.mjs",
    );
    expect(packageJson.scripts?.["verify:electron"]).toBe(
      "node scripts/verify-electron.mjs",
    );
    expect(fs.existsSync(path.resolve("scripts/verify-node.mjs"))).toBe(true);
    expect(fs.existsSync(path.resolve("scripts/verify-electron.mjs"))).toBe(
      true,
    );
  });
  it("opens the menu on a leading slash and closes it after whitespace", () => {
    expect(parseSlashQuery("/")).toBe("");
    expect(parseSlashQuery("/go")).toBe("go");
    expect(parseSlashQuery("/goal")).toBe("goal");
    // A space means the command was chosen; the rest is prompt text.
    expect(parseSlashQuery("/goal ship it")).toBeUndefined();
    expect(parseSlashQuery("hello")).toBeUndefined();
    expect(parseSlashQuery("say /goal")).toBeUndefined();
    expect(parseSlashQuery("")).toBeUndefined();
  });

  it("lists every command for a bare slash", () => {
    expect(filterSlashCommands("")).toHaveLength(SLASH_COMMANDS.length);
  });

  it("resolves /go to /goal ahead of other matches", () => {
    const matches = filterSlashCommands("go");
    expect(matches[0]?.name).toBe("goal");
    expect(names(matches)).toContain("goal");
  });

  it("ranks a name prefix above a substring or subsequence match", () => {
    const commands: SlashCommand[] = [
      {
        id: "subsequence",
        name: "seatbelt",
        label: { "zh-CN": "子序列", "en-US": "subsequence" },
        group: "action",
      },
      {
        id: "substring",
        name: "unset",
        label: { "zh-CN": "子串", "en-US": "substring" },
        group: "action",
      },
      {
        id: "prefix",
        name: "settings",
        label: { "zh-CN": "前缀", "en-US": "prefix" },
        group: "navigate",
      },
    ];
    expect(names(filterSlashCommands("set", commands))).toEqual([
      "settings",
      "unset",
      "seatbelt",
    ]);
  });

  it("matches case-insensitively and ignores stray whitespace", () => {
    expect(filterSlashCommands("GOA")[0]?.name).toBe("goal");
    expect(filterSlashCommands("  goal  ")[0]?.name).toBe("goal");
  });

  it("matches aliases so /run finds execute", () => {
    expect(names(filterSlashCommands("run"))).toContain("execute");
    expect(names(filterSlashCommands("schedule"))).toContain("automations");
  });

  it("returns nothing for a query that matches no command", () => {
    expect(filterSlashCommands("zzzqqq")).toEqual([]);
  });

  it("keeps ordering stable for repeated identical queries", () => {
    expect(names(filterSlashCommands("a"))).toEqual(
      names(filterSlashCommands("a")),
    );
  });

  it("completes to the canonical token", () => {
    const goal = SLASH_COMMANDS.find((c) => c.id === "goal");
    expect(goal).toBeDefined();
    expect(completeSlashInput(goal as SlashCommand)).toBe("/goal");
  });

  it("uses unique ids and names", () => {
    expect(new Set(SLASH_COMMANDS.map((c) => c.id)).size).toBe(
      SLASH_COMMANDS.length,
    );
    expect(new Set(SLASH_COMMANDS.map((c) => c.name)).size).toBe(
      SLASH_COMMANDS.length,
    );
  });

  it("keeps every navigate command id a real app view", () => {
    // runSlashCommand casts navigate ids to the App View union, so a typo here
    // would route to a view that does not exist.
    const views = new Set([
      "workspace",
      "skills",
      "mcp",
      "automations",
      "memory",
      "stats",
      "plugins",
      "settings",
    ]);
    for (const command of SLASH_COMMANDS.filter((c) => c.group === "navigate"))
      expect(views.has(command.id), command.id).toBe(true);
  });

  it("takes a prompt behind the command of a mode", () => {
    const question = "谐振子基态的能量是多少？";
    expect(parseModePrompt(`/solve ${question}`)).toEqual({
      mode: "solve",
      prompt: question,
    });
    // Chinese is often typed without a space.
    expect(parseModePrompt(`/solve${question}`)).toEqual({
      mode: "solve",
      prompt: question,
    });
    expect(parseModePrompt("  /Plan\nfirst\n\nsecond \n")).toEqual({
      mode: "plan",
      prompt: "first\n\nsecond",
    });
    expect(parseModePrompt("/run the tests")?.mode).toBe("execute");
    expect(parseModePrompt("/goal ship it")?.mode).toBe("goal");
  });

  it("leaves every other text as it is", () => {
    for (const text of [
      "",
      "/solve",
      "/solve  \n",
      "/solver crashes",
      "/solve-it now",
      "/run/media/disk is full",
      "//solve this",
      "what does /solve do?",
      "/compute the integral",
    ])
      expect(parseModePrompt(text), text).toBeUndefined();
  });

  it("labels every command in both languages", () => {
    for (const command of SLASH_COMMANDS) {
      expect(command.label["zh-CN"].trim().length).toBeGreaterThan(0);
      expect(command.label["en-US"].trim().length).toBeGreaterThan(0);
    }
  });

  it("matches localized Chinese and English command labels", () => {
    expect(
      filterSlashCommands("文献", SLASH_COMMANDS, "zh-CN").some(
        (c) => c.id === "literature" || c.id === "ingest",
      ),
    ).toBe(true);
    expect(
      filterSlashCommands("解题", SLASH_COMMANDS, "zh-CN").some(
        (c) => c.id === "solve",
      ),
    ).toBe(true);
    expect(
      filterSlashCommands("计算", SLASH_COMMANDS, "zh-CN").some(
        (c) => c.id === "compute",
      ),
    ).toBe(true);
    expect(
      filterSlashCommands("auto-approve", SLASH_COMMANDS, "en-US").some(
        (c) => c.id === "yolo",
      ),
    ).toBe(true);
  });
});
