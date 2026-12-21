import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolStepCard } from "../src/renderer/App";
import type { Message } from "../src/shared/contracts.js";

const call: Message = {
  id: "call",
  sessionId: "s",
  role: "assistant",
  toolName: "sci_run_script",
  toolState: "prepared",
  toolCallId: "call_0",
  text: `sci_run_script ${JSON.stringify({ title: "慢脚本", code: "import time; time.sleep(60)" })}`,
  createdAt: "2026-12-17T00:00:00.000Z",
};

/** The row of the call in the tool list, and the line of it that is read while it is folded. */
function row(result: Pick<Message, "toolState" | "text">, zh = true) {
  const html = renderToStaticMarkup(
    <ToolStepCard
      call={call}
      result={{
        ...call,
        id: "result",
        role: "tool",
        createdAt: "2026-12-17T00:00:04.100Z",
        ...result,
      }}
      zh={zh}
    />,
  );
  const [, summary = ""] = /<summary>(.*?)<\/summary>/s.exec(html) ?? [];
  return {
    html,
    line: summary
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

describe("the row of a tool call", () => {
  it("says that the user's stop ended the call, not that it failed", () => {
    const stopped = row({ toolState: "cancelled", text: "" });
    expect(stopped.line).toBe("sci_run_script 慢脚本 4.1s 已取消");
    expect(stopped.html).toContain('class="tool-card tool-step cancelled"');
    expect(stopped.html).toContain("（无输出）");
    expect(row({ toolState: "cancelled", text: "" }, false).line).toBe(
      "sci_run_script 慢脚本 4.1s Cancelled",
    );
    // What a stopped command had printed is its output, not an error.
    const command = row({
      toolState: "cancelled",
      text: "before\n\nCommand aborted",
    });
    expect(command.line).toBe("sci_run_script 慢脚本 3 行 4.1s 已取消");
    expect(command.html).toContain('<pre class="tool-card-output">before');
  });

  it("says that a call failed, with its reason unfolded", () => {
    const failed = row({ toolState: "failed", text: "ValueError: bad input" });
    expect(failed.line).toBe("sci_run_script 慢脚本 4.1s 失败");
    expect(failed.html).toContain(
      '<details class="tool-card tool-step failed" open="">',
    );
    expect(failed.html).toContain(
      '<pre class="tool-card-output failed">ValueError: bad input</pre>',
    );
    expect(row({ toolState: "succeeded", text: "ok" }).line).toBe(
      "sci_run_script 慢脚本 4.1s",
    );
  });
});
