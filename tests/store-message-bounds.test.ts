import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  MAX_STORED_TOOL_MESSAGE_BYTES,
  RuntimeStore,
} from "../src/runtime/store.js";

it("caps persisted tool output on UTF-8 boundaries while leaving user and assistant messages intact", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-message-cap-"));
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id, "messages");
    const toolText = "中🙂".repeat(MAX_STORED_TOOL_MESSAGE_BYTES);
    const tool = store.addMessage(
      session.id,
      "tool",
      toolText,
      "large-tool",
      "succeeded",
    );
    expect(Buffer.byteLength(tool.text, "utf8")).toBeLessThanOrEqual(
      MAX_STORED_TOOL_MESSAGE_BYTES,
    );
    expect(tool.text).toMatch(
      /\[Tool output truncated; \d+ UTF-8 bytes omitted\]$/,
    );
    expect(store.listMessages(session.id)[0]).toEqual(tool);

    const user = store.addMessage(
      session.id,
      "user",
      "u".repeat(MAX_STORED_TOOL_MESSAGE_BYTES + 1),
    );
    const assistant = store.addMessage(
      session.id,
      "assistant",
      "a".repeat(MAX_STORED_TOOL_MESSAGE_BYTES + 1),
    );
    expect(user.text).toHaveLength(MAX_STORED_TOOL_MESSAGE_BYTES + 1);
    expect(assistant.text).toHaveLength(MAX_STORED_TOOL_MESSAGE_BYTES + 1);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
