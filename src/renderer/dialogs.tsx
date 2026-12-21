import { useState } from "react";
import type { Goal } from "../shared/contracts";
import type { Copy } from "./App";
import { AppIcon } from "./AppIcons";
import { GoalScheduleFormDialog } from "./GoalScheduleFormDialog";
import { Button, IconButton, Select, useModalDialog } from "./ui";

export function GoalDialog({
  t,
  onClose,
  onSave,
  input,
}: {
  t: Copy;
  onClose: () => void;
  onSave: (options?: {
    objective: string;
    acceptanceCriteria: string[];
    budget: Goal["budget"];
  }) => Promise<void>;
  input: string;
  setInput: (value: string) => void;
}) {
  const zh = /[\u3400-\u9fff]/.test(t.createGoal);
  return (
    <GoalScheduleFormDialog
      title={t.createGoal}
      cancelLabel={t.cancel}
      onClose={onClose}
      fields={[
        {
          name: "objective",
          label: zh ? "目标" : "Objective",
          value: input,
          multiline: true,
        },
        {
          name: "criteria",
          label: zh
            ? "验收标准（每行一项）"
            : "Acceptance criteria (one per line)",
          multiline: true,
        },
        {
          name: "steps",
          label: zh ? "运行次数上限" : "Run limit",
          value: "20",
          type: "number",
        },
        {
          name: "tokens",
          label: zh
            ? "Token上限（128k模型至少需128001，建议预留多次调用）"
            : "Token cap (128k model needs at least 128001; allow multiple calls)",
          value: "100000",
          type: "number",
        },
        {
          name: "minutes",
          label: zh ? "活跃时间上限（分钟）" : "Active time cap (minutes)",
          value: "15",
          type: "number",
        },
        {
          name: "concurrency",
          label: zh ? "并发上限" : "Concurrency cap",
          value: "2",
          type: "number",
        },
      ]}
      onSave={async (values) => {
        const budget = {
          steps: Number(values.steps),
          tokens: Number(values.tokens),
          timeMs: Number(values.minutes) * 60000,
          concurrency: Number(values.concurrency),
        };
        if (
          !Object.values(budget).every(
            (value) => Number.isSafeInteger(value) && value > 0,
          )
        )
          throw new Error(
            zh
              ? "预算必须为正整数"
              : "Budget must contain positive safe integers",
          );
        await onSave({
          objective: values.objective!,
          acceptanceCriteria: values
            .criteria!.split(/\r?\n/)
            .map((item) => item.trim())
            .filter(Boolean),
          budget,
        });
      }}
    />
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
          <IconButton
            size="sm"
            className="modal-close"
            label={t.close}
            onClick={onClose}
          >
            <AppIcon name="close" size={14} />
          </IconButton>
        </div>
        <label>
          {t.skillPath}
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="C:\\skills\\my-skill  or  https://github.com/…@commit"
          />
        </label>
        <div
          className="field"
          role="group"
          aria-labelledby="skill-scope-label"
          style={{ margin: "12px 0" }}
        >
          <span className="field-label" id="skill-scope-label">
            {t.skillScope}
          </span>
          <div className="choice-row">
            <button
              type="button"
              aria-pressed={scope === "project"}
              className={scope === "project" ? "selected" : ""}
              onClick={() => setScope("project")}
            >
              {t.project}
            </button>
            <button
              type="button"
              aria-pressed={scope === "global"}
              className={scope === "global" ? "selected" : ""}
              onClick={() => setScope("global")}
            >
              {t.global}
            </button>
          </div>
        </div>
        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button
            variant="primary"
            disabled={!source.trim()}
            onClick={() => void onInstall({ source: source.trim(), scope })}
          >
            {t.installSkill}
          </Button>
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
          <IconButton
            size="sm"
            className="modal-close"
            label={t.close}
            onClick={onClose}
          >
            <AppIcon name="close" size={14} />
          </IconButton>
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
          <Select
            value={transport}
            onChange={(next) =>
              setTransport(next as "stdio" | "streamable-http" | "sse")
            }
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
          </Select>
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
          <Button variant="secondary" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button
            variant="primary"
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
          </Button>
        </div>
      </div>
    </div>
  );
}
