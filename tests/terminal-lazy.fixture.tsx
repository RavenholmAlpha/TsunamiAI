import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { TerminalPanel } from "../src/renderer/TerminalPanel.js";
import type { RunEvent } from "../src/shared/contracts.js";

const listeners = new Set<(event: RunEvent) => void>();
let finishStart: (() => void) | undefined;

function Fixture() {
  const [visible, setVisible] = useState(false);
  const [written, setWritten] = useState("");
  const [projectId, setProjectId] = useState("fixture");
  const [targets, setTargets] = useState<string[]>([]);
  const [kills, setKills] = useState(0);
  const request = useCallback(
    async (method: string, params: Record<string, unknown>) => {
      if (method === "terminalList") return [];
      if (method === "terminalStart") {
        if (params.projectId === "fixture" && location.search.includes("delay"))
          await new Promise<void>((resolve) => {
            finishStart = resolve;
          });
        return { terminalId: `${String(params.projectId)}-terminal` };
      }
      if (method === "terminalWrite") {
        setWritten((text) => text + String(params.data));
        setTargets((items) => [...items, String(params.terminalId)]);
        if (location.search.includes("gone")) return { ok: false };
      }
      if (method === "terminalKill") setKills((count) => count + 1);
      return {};
    },
    [],
  );
  const subscribe = useCallback((listener: (event: RunEvent) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return (
    <>
      <button onClick={() => setVisible((value) => !value)}>
        Toggle terminal
      </button>
      <button onClick={() => setProjectId("B")}>Switch project B</button>
      <button onClick={() => finishStart?.()}>Finish old startup</button>
      <button
        onClick={() => {
          for (const listener of listeners)
            listener({
              eventId: "exit",
              sequence: 1,
              timestamp: new Date().toISOString(),
              type: "terminal.exit",
              schemaVersion: 1,
              payload: { terminalId: `${projectId}-terminal`, exitCode: 0 },
            });
        }}
      >
        Exit active terminal
      </button>
      <output id="written">{written}</output>
      <output id="targets">{JSON.stringify(targets)}</output>
      <output id="kills">{kills}</output>
      {visible && (
        <TerminalPanel
          projectId={projectId}
          language="en-US"
          request={request}
          subscribe={subscribe}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
