import { useState } from "react";
import type { McpServerSummary } from "../shared/contracts.js";
import { Select, useConfirm } from "./ui/index.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export type McpAction =
  | "add"
  | "update"
  | "remove"
  | "toggle"
  | "connect"
  | "disconnect";

export interface McpConfig {
  id: string;
  name: string;
  transport: McpServerSummary["transport"];
  command?: string;
  url?: string;
}

export function buildMcpConfigCommand(
  action: McpAction,
  config: McpConfig,
  enabled?: boolean,
): Record<string, unknown> {
  if (action === "toggle")
    return { action, id: config.id, enabled: enabled === true };
  if (action === "remove" || action === "connect" || action === "disconnect")
    return { action, id: config.id };
  return { action, config };
}

export interface McpSettingsProps {
  servers: McpServerSummary[];
  onRequest: (
    method: "configureMcp" | "mcpTools" | "mcpCallTool",
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  onChanged?: () => Promise<void>;
  disabled?: boolean;
  labels?: Partial<McpSettingsCopy>;
  copy?: Partial<McpSettingsCopy>;
}

export interface McpSettingsCopy {
  ariaLabel: string;
  title: string;
  serverName: string;
  transport: string;
  commandOrUrl: string;
  command: string;
  endpointPlaceholder: string;
  add: string;
  empty: string;
  connected: string;
  disconnected: string;
  tools: string;
  enable: string;
  disable: string;
  connect: string;
  disconnect: string;
  remove: string;
}

export const defaultMcpSettingsCopy: McpSettingsCopy = {
  ariaLabel: "MCP settings",
  title: "Servers",
  serverName: "MCP server name",
  transport: "MCP transport",
  commandOrUrl: "MCP command or URL",
  command: "Command",
  endpointPlaceholder: "https://…/mcp",
  add: "Add",
  empty: "No MCP servers configured.",
  connected: "connected",
  disconnected: "disconnected",
  tools: "tools",
  enable: "Enable",
  disable: "Disable",
  connect: "Connect",
  disconnect: "Disconnect",
  remove: "Remove",
};

/** A focused MCP editor that keeps the Host command schema visible in the UI. */
export function McpSettings({
  servers,
  onRequest,
  onChanged,
  disabled,
  labels,
  copy,
}: McpSettingsProps) {
  const text = { ...defaultMcpSettingsCopy, ...labels, ...copy };
  // The copy table lives in App.tsx (outside this file's scope); derive zh/en
  // from the title the same way the scheduler panel does.
  const zh = /[\u3400-\u9fff]/.test(text.title);
  const { confirm, dialog } = useConfirm();
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpConfig["transport"]>("stdio");
  const [endpoint, setEndpoint] = useState("");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const submit = async () => {
    const cleanName = name.trim();
    const value = endpoint.trim();
    if (!cleanName || !value) return;
    const id =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || crypto.randomUUID();
    const config: McpConfig = {
      id,
      name: cleanName,
      transport,
      ...(transport === "stdio" ? { command: value } : { url: value }),
    };
    setBusy("add");
    setError(undefined);
    try {
      await onRequest("configureMcp", buildMcpConfigCommand("add", config));
      setName("");
      setEndpoint("");
      await onChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(undefined);
    }
  };
  const invoke = async (
    server: McpServerSummary,
    action: McpAction,
    enabled?: boolean,
  ) => {
    setBusy(`${action}:${server.id}`);
    setError(undefined);
    try {
      await onRequest(
        "configureMcp",
        buildMcpConfigCommand(
          action,
          { id: server.id, name: server.name, transport: server.transport },
          enabled,
        ),
      );
      await onChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="settings-card mcp-settings" aria-label={text.ariaLabel}>
      {dialog}
      <div className="settings-card-head">
        <h2>{text.title}</h2>
        <span className="settings-count">{servers.length}</span>
      </div>
      <p className="settings-card-subhead">
        {zh
          ? "添加本地或远程 MCP 服务；连接后它的工具会出现在助手会话中。"
          : "Add local or remote MCP servers; their tools become available in sessions."}
      </p>
      <form
        className="mcp-compose"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="settings-field">
          <span>{text.serverName}</span>
          <input
            aria-label={text.serverName}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={text.serverName}
          />
        </label>
        <div className="settings-field">
          <span>{text.transport}</span>
          <Select
            aria-label={text.transport}
            value={transport}
            onChange={(next) => setTransport(next as McpConfig["transport"])}
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
          </Select>
        </div>
        <label className="settings-field mcp-field-endpoint">
          <span>{text.commandOrUrl}</span>
          <input
            aria-label={text.commandOrUrl}
            value={endpoint}
            onChange={(event) => setEndpoint(event.target.value)}
            placeholder={
              transport === "stdio" ? text.command : text.endpointPlaceholder
            }
          />
        </label>
        <button
          type="submit"
          className="settings-primary-action"
          disabled={
            disabled || busy === "add" || !name.trim() || !endpoint.trim()
          }
        >
          {text.add}
        </button>
      </form>
      {error && (
        <p className="inline-error" role="alert">
          MCP: {describeFailure(error, zh ? "zh-CN" : "en-US")}
        </p>
      )}
      <div className="mcp-list">
        {servers.length === 0 ? (
          <p className="mcp-empty">{text.empty}</p>
        ) : (
          servers.map((server) => (
            <div className="mcp-row" key={server.id}>
              <div className="mcp-row-main">
                <span className="mcp-row-title">{server.name}</span>
                <div className="mcp-row-meta">
                  <span
                    className={`mcp-status${server.connected ? " on" : ""}`}
                  >
                    {server.connected ? text.connected : text.disconnected}
                  </span>
                  <span className="mcp-chip">{server.transport}</span>
                  <span className="mcp-chip">
                    {server.tools} {text.tools}
                  </span>
                </div>
              </div>
              <div className="mcp-row-actions">
                <button
                  type="button"
                  className="mcp-row-toggle"
                  disabled={disabled || Boolean(busy)}
                  onClick={() => void invoke(server, "toggle", !server.enabled)}
                >
                  {server.enabled ? text.disable : text.enable}
                </button>
                <button
                  type="button"
                  className="settings-secondary-action"
                  disabled={disabled || Boolean(busy)}
                  onClick={() =>
                    void invoke(
                      server,
                      server.connected ? "disconnect" : "connect",
                    )
                  }
                >
                  {server.connected ? text.disconnect : text.connect}
                </button>
                <button
                  type="button"
                  className="settings-danger-action"
                  disabled={disabled || Boolean(busy)}
                  onClick={async () => {
                    const removed = await confirm({
                      title: zh
                        ? `移除 MCP 服务「${server.name}」？`
                        : `Remove MCP server "${server.name}"?`,
                      description: zh
                        ? "移除后该服务提供的工具将不再可用。"
                        : "Its tools stop being available after removal.",
                      confirmLabel: zh ? "移除" : "Remove",
                      cancelLabel: zh ? "取消" : "Cancel",
                      danger: true,
                    });
                    if (removed) await invoke(server, "remove");
                  }}
                >
                  {text.remove}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
