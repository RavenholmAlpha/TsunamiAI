import { useState } from "react";
import type { Copy } from "./App";
import { useModalDialog } from "./ui";

/* ─── GoalDialog ─── */
export function GoalDialog({
  t,
  onClose,
  onSave,
  input,
  setInput,
}: {
  t: Copy;
  onClose: () => void;
  onSave: () => Promise<void>;
  input: string;
  setInput: (value: string) => void;
}) {
  const dialogRef = useModalDialog<HTMLDivElement>(onClose);
  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="goal-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <span className="eyebrow" aria-hidden="true">
              GOAL
            </span>
            <h2 id="goal-dialog-title">{t.createGoal}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={t.close}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={t.goalPlaceholder}
          rows={5}
        />
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            onClick={() => void onSave()}
            disabled={!input.trim()}
          >
            {t.createGoal}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── SkillInstallDialog ─── */
export function SkillInstallDialog({
  t,
  onClose,
  onInstall,
}: {
  t: Copy;
  onClose: () => void;
  onInstall: (data: { source: string; scope: string }) => Promise<void>;
}) {
  const [source, setSource] = useState("");
  const [scope, setScope] = useState<"global" | "project">("project");
  const dialogRef = useModalDialog<HTMLDivElement>(onClose);
  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <span className="eyebrow" aria-hidden="true">
              SKILL
            </span>
            <h2 id="skill-dialog-title">{t.installSkill}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={t.close}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <label>
          {t.skillPath}
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="C:\\skills\\my-skill  or  https://github.com/…@commit"
          />
        </label>
        <label>
          {t.skillScope}
          <div className="choice-row" style={{ marginTop: 4 }}>
            <button
              className={scope === "project" ? "selected" : ""}
              onClick={() => setScope("project")}
            >
              {t.project}
            </button>
            <button
              className={scope === "global" ? "selected" : ""}
              onClick={() => setScope("global")}
            >
              {t.global}
            </button>
          </div>
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!source.trim()}
            onClick={() => void onInstall({ source: source.trim(), scope })}
          >
            {t.installSkill}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── McpAddDialog ─── */
export function McpAddDialog({
  t,
  onClose,
  onAdd,
}: {
  t: Copy;
  onClose: () => void;
  onAdd: (data: {
    name: string;
    transport: string;
    command: string;
  }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<
    "stdio" | "streamable-http" | "sse"
  >("stdio");
  const [command, setCommand] = useState("");
  const dialogRef = useModalDialog<HTMLDivElement>(onClose);
  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <span className="eyebrow" aria-hidden="true">
              MCP SERVER
            </span>
            <h2 id="mcp-dialog-title">{t.addMcp}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={t.close}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <label>
          {t.mcpName}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-server"
          />
        </label>
        <label>
          {t.mcpTransport}
          <select
            value={transport}
            onChange={(e) =>
              setTransport(
                e.target.value as "stdio" | "streamable-http" | "sse",
              )
            }
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
          </select>
        </label>
        <label>
          {t.mcpCommand}
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={
              transport === "stdio"
                ? "npx -y @modelcontextprotocol/server-filesystem …"
                : "http://localhost:8080/mcp"
            }
          />
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!name.trim() || !command.trim()}
            onClick={() =>
              void onAdd({
                name: name.trim(),
                transport,
                command: command.trim(),
              })
            }
          >
            {t.addMcp}
          </button>
        </div>
      </div>
    </div>
  );
}
