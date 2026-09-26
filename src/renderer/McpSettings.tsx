import { useState } from "react";
import type { McpServerSummary } from "../shared/contracts.js";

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
}

/** A focused MCP editor that keeps the Host command schema visible in the UI. */
export function McpSettings({
  servers,
  onRequest,
  onChanged,
  disabled,
}: McpSettingsProps) {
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
    <section className="product-panel mcp-settings" aria-label="MCP settings">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">MCP</span>
          <h2>Servers</h2>
        </div>
      </div>
      <div className="mcp-compose">
        <input
          aria-label="MCP server name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Server name"
        />
        <select
          aria-label="MCP transport"
          value={transport}
          onChange={(event) =>
            setTransport(event.target.value as McpConfig["transport"])
          }
        >
          <option value="stdio">stdio</option>
          <option value="streamable-http">Streamable HTTP</option>
          <option value="sse">SSE</option>
        </select>
        <input
          aria-label="MCP command or URL"
          value={endpoint}
          onChange={(event) => setEndpoint(event.target.value)}
          placeholder={transport === "stdio" ? "Command" : "https://…/mcp"}
        />
        <button
          className="primary-button"
          disabled={
            disabled || busy === "add" || !name.trim() || !endpoint.trim()
          }
          onClick={() => void submit()}
        >
          Add
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          MCP: {error}
        </p>
      )}
      <div className="product-list">
        {servers.length === 0 && (
          <p className="panel-empty-text">No MCP servers configured.</p>
        )}
        {servers.map((server) => (
          <div className="product-row" key={server.id}>
            <div>
              <strong>{server.name}</strong>
              <small>
                {server.transport} ·{" "}
                {server.connected ? "connected" : "disconnected"} ·{" "}
                {server.tools} tools
              </small>
            </div>
            <div className="product-row-actions">
              <button
                disabled={disabled || Boolean(busy)}
                onClick={() => void invoke(server, "toggle", !server.enabled)}
              >
                {server.enabled ? "Disable" : "Enable"}
              </button>
              <button
                disabled={disabled || Boolean(busy)}
                onClick={() =>
                  void invoke(
                    server,
                    server.connected ? "disconnect" : "connect",
                  )
                }
              >
                {server.connected ? "Disconnect" : "Connect"}
              </button>
              <button
                className="danger"
                disabled={disabled || Boolean(busy)}
                onClick={() => void invoke(server, "remove")}
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
