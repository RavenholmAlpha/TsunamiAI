import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import {
  isThinkingLevel,
  normalizeThinkingLevel,
  THINKING_LEVELS,
} from "../src/shared/contracts.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsunami-thinking-"));
  tempDirs.push(dir);
  return dir;
}

describe("thinkingLevel contract & EngineAdapter wiring", () => {
  it("validates and normalizes all supported thinking levels", () => {
    expect(THINKING_LEVELS).toEqual([
      "auto",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    for (const level of THINKING_LEVELS) {
      expect(isThinkingLevel(level)).toBe(true);
      expect(normalizeThinkingLevel(level)).toBe(level);
    }
    expect(isThinkingLevel("turbo")).toBe(false);
    expect(normalizeThinkingLevel("turbo")).toBe("auto");
    expect(normalizeThinkingLevel(undefined)).toBe("auto");
  });

  it("enables model.reasoning and thinkingLevelMap when explicit high/xhigh thinking is requested", () => {
    const root = createTempDir();
    const adapterHigh = new EngineAdapter({
      projectRoot: root,
      thinkingLevel: "high",
      model: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "deepseek-v4-pro",
        reasoning: false,
      },
    });
    const highJson = (
      adapterHigh as unknown as {
        modelsJson: () => {
          providers: Record<string, { models: Array<Record<string, unknown>> }>;
        };
      }
    ).modelsJson();
    const highModel = highJson.providers["tsunami-openai-chat"]?.models[0];
    expect(highModel?.reasoning).toBe(true);
    expect(highModel?.thinkingLevelMap).toBeUndefined();

    const adapterXHigh = new EngineAdapter({
      projectRoot: root,
      thinkingLevel: "xhigh",
      model: {
        protocol: "openai-responses",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "opencode-go/deepseek-v4.1-flash",
        reasoning: false,
      },
    });
    const xhighJson = (
      adapterXHigh as unknown as {
        modelsJson: () => {
          providers: Record<string, { models: Array<Record<string, unknown>> }>;
        };
      }
    ).modelsJson();
    const xhighModel =
      xhighJson.providers["tsunami-openai-responses"]?.models[0];
    expect(xhighModel?.reasoning).toBe(true);
    expect(xhighModel?.thinkingLevelMap).toEqual({
      xhigh: "xhigh",
      max: "max",
    });

    const adapterOff = new EngineAdapter({
      projectRoot: root,
      thinkingLevel: "off",
      model: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "deepseek-flash",
        reasoning: false,
      },
    });
    const offJson = (
      adapterOff as unknown as {
        modelsJson: () => {
          providers: Record<string, { models: Array<Record<string, unknown>> }>;
        };
      }
    ).modelsJson();
    expect(offJson.providers["tsunami-openai-chat"]?.models[0]?.reasoning).toBe(
      false,
    );
  });
});
