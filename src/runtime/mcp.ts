import { type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  Client,
  type ClientOptions,
} from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type {
  GetPromptResult,
  ListPromptsResult,
  ListResourcesResult,
  ListResourceTemplatesResult,
  ListToolsResult,
  ReadResourceResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { McpServerSummary } from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio" | "streamable-http" | "sse";
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  bearerToken?: string;
  enabled?: boolean;
  autoReconnect?: boolean;
  reconnect?: {
    maxAttempts?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
  };
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** SecretStore reference used to restore bearer credentials after restart. */
  credentialRef?: string;
}

export type McpConfigCommand =
  | { action: "add"; config: McpServerConfig }
  | { action: "update"; id: string; config: Partial<McpServerConfig> }
  | { action: "remove"; id: string }
  | { action: "toggle"; id: string; enabled: boolean }
  | { action: "connect"; id: string; config?: Partial<McpServerConfig> }
  | { action: "disconnect"; id: string };

export interface McpToolSummary {
  serverId: string;
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}
export interface McpResourceSummary {
  serverId: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}
export interface McpResourceTemplateSummary {
  serverId: string;
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}
export interface McpPromptSummary {
  serverId: string;
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}
export type McpEvent =
  | { type: "connected"; serverId: string; summary: McpServerSummary }
  | { type: "disconnected"; serverId: string; error?: string }
  | { type: "error"; serverId: string; error: string }
  | { type: "reconnecting"; serverId: string; attempt: number; delayMs: number }
  | {
      type: "changed";
      serverId: string;
      kind: "tools" | "resources" | "prompts";
    };

export interface McpManagerOptions {
  onEvent?: (event: McpEvent) => void;
  authProviders?: Map<string, OAuthClientProvider>;
  clientCapabilities?: ClientOptions["capabilities"];
  resolveCredential?: (ref: string) => Promise<string | undefined>;
}

interface Connection {
  config: McpServerConfig;
  client?: Client;
  transport?: Transport;
  stopped: boolean;
  connected: boolean;
  connecting?: Promise<McpServerSummary>;
  reconnectTimer?: NodeJS.Timeout;
  reconnectAttempt: number;
  refresh?: Promise<void>;
  stderr?: string;
}

const DEFAULT_CONNECT_TIMEOUT = 20_000;
const DEFAULT_REQUEST_TIMEOUT = 60_000;
const MAX_PAGINATION_PAGES = 100;

export class McpManager {
  private readonly connections = new Map<string, Connection>();
  private closed = false;
  private readonly authProviders: Map<string, OAuthClientProvider>;
  private readonly onEvent?: (event: McpEvent) => void;
  private readonly clientCapabilities: ClientOptions["capabilities"];
  private readonly resolveCredential?: (
    ref: string,
  ) => Promise<string | undefined>;

  constructor(
    private readonly store: RuntimeStore,
    options: McpManagerOptions = {},
  ) {
    this.authProviders = options.authProviders ?? new Map();
    this.onEvent = options.onEvent;
    this.clientCapabilities = options.clientCapabilities ?? {};
    this.resolveCredential = options.resolveCredential;
  }

  setAuthProvider(id: string, provider: OAuthClientProvider): void {
    this.authProviders.set(id, provider);
  }
  removeAuthProvider(id: string): void {
    this.authProviders.delete(id);
  }

  async connect(config: McpServerConfig): Promise<McpServerSummary> {
    config = await this.materializeConfig(config);
    validateConfig(config);
    await this.disconnect(config.id);
    if (this.closed) throw new Error("Runtime Host is stopping");
    const connection: Connection = {
      config: { ...config, enabled: config.enabled !== false },
      stopped: false,
      connected: false,
      reconnectAttempt: 0,
    };
    this.connections.set(config.id, connection);
    this.store.upsertMcpServer(this.summaryForConfig(config));
    this.persistConfig(config);
    try {
      return await this.connectConnection(connection);
    } catch (error) {
      this.markDisconnected(connection, error);
      if (connection.config.autoReconnect) this.scheduleReconnect(connection);
      throw error;
    }
  }

  async disconnect(id: string): Promise<void> {
    const connection = this.connections.get(id);
    if (!connection) {
      this.store.setMcpConnection(id, false);
      return;
    }
    connection.stopped = true;
    if (connection.reconnectTimer) clearTimeout(connection.reconnectTimer);
    connection.reconnectTimer = undefined;
    this.connections.delete(id);
    try {
      await connection.client?.close();
    } catch (error) {
      this.emit({ type: "error", serverId: id, error: errorMessage(error) });
    }
    try {
      await connection.transport?.close();
    } catch {
      // Client.close normally owns transport shutdown.
    }
    this.store.setMcpConnection(id, false);
    this.emit({ type: "disconnected", serverId: id });
  }

  /** Ends all connections for good, also those that are still being made. */
  async disconnectAll(): Promise<void> {
    this.closed = true;
    await Promise.all(
      [...this.connections.keys()].map((id) => this.disconnect(id)),
    );
  }

  /** Apply a UI command and keep the persisted config separate from secrets. */
  async configure(command: McpConfigCommand): Promise<unknown> {
    if (command.action === "add") {
      const config = {
        ...command.config,
        enabled: command.config.enabled !== false,
      };
      validateConfig(config);
      this.store.upsertMcpServer(this.summaryForConfig(config));
      this.persistConfig(config);
      if (config.enabled === false) return this.summaryForConfig(config);
      return this.connect(config);
    }
    const current = this.readPersistedConfig(command.id);
    if (command.action === "remove") {
      await this.disconnect(command.id);
      this.store.db
        .prepare("DELETE FROM mcp_servers WHERE id = ?")
        .run(command.id);
      return { id: command.id, removed: true };
    }
    if (!current && command.action !== "connect")
      throw new Error("MCP server is not configured: " + command.id);
    if (command.action === "disconnect") {
      await this.disconnect(command.id);
      return (
        this.getSummary(command.id) ?? { id: command.id, connected: false }
      );
    }
    if (command.action === "toggle") {
      const config = {
        ...(current as McpServerConfig),
        enabled: command.enabled,
      };
      this.persistConfig(config);
      this.store.db
        .prepare("UPDATE mcp_servers SET enabled = ? WHERE id = ?")
        .run(command.enabled ? 1 : 0, command.id);
      if (!command.enabled) {
        await this.disconnect(command.id);
        return this.getSummary(command.id) ?? this.summaryForConfig(config);
      }
      return this.connect(config);
    }
    if (command.action === "update") {
      const config = {
        ...(current as McpServerConfig),
        ...command.config,
        id: command.id,
      } as McpServerConfig;
      validateConfig(config);
      this.persistConfig(config);
      if (config.enabled === false) {
        await this.disconnect(command.id);
        return this.getSummary(command.id) ?? this.summaryForConfig(config);
      }
      return this.connect(config);
    }
    const config = {
      ...(current ?? {}),
      ...(command.config ?? {}),
      id: command.id,
      enabled: true,
    } as McpServerConfig;
    validateConfig(config);
    return this.connect(config);
  }

  /** Reconnect enabled records after a host restart. */
  /** Connects the servers of before at the same time: one that does not answer holds up no other. */
  async reconnectPersisted(): Promise<void> {
    await Promise.all(
      this.listPersistedConfigs()
        .filter((config) => config.enabled !== false)
        .map((config) =>
          this.connect(config).catch((error) => {
            if (this.closed) return;
            this.emit({
              type: "error",
              serverId: config.id,
              error: errorMessage(error),
            });
          }),
        ),
    );
  }
  getSummary(id: string): McpServerSummary | undefined {
    return this.store.listMcpServers().find((server) => server.id === id);
  }
  listConnected(): McpServerSummary[] {
    return this.store.listMcpServers().filter((server) => server.connected);
  }
  getStderr(id: string): string | undefined {
    return this.connections.get(id)?.stderr;
  }

  async ping(id: string, signal?: AbortSignal): Promise<void> {
    const client = this.requireClient(id);
    await client.ping(this.requestOptions(this.connection(id).config, signal));
  }

  async listTools(id: string, signal?: AbortSignal): Promise<McpToolSummary[]> {
    const client = this.requireClient(id);
    const pages = await collectPages<ListToolsResult>(
      (cursor) =>
        client.listTools(
          cursor ? { cursor } : undefined,
          this.requestOptions(this.connection(id).config, signal),
        ),
      (page) => page.tools,
    );
    return pages.flatMap((page) =>
      page.tools.map((tool) => ({
        serverId: id,
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: tool.inputSchema as Record<string, unknown>,
        ...(tool.outputSchema
          ? { outputSchema: tool.outputSchema as Record<string, unknown> }
          : {}),
        ...(tool.annotations
          ? { annotations: tool.annotations as Record<string, unknown> }
          : {}),
      })),
    );
  }

  async listResources(
    id: string,
    signal?: AbortSignal,
  ): Promise<McpResourceSummary[]> {
    const client = this.requireClient(id);
    const pages = await collectPages<ListResourcesResult>(
      (cursor) =>
        client.listResources(
          cursor ? { cursor } : undefined,
          this.requestOptions(this.connection(id).config, signal),
        ),
      (page) => page.resources,
    );
    return pages.flatMap((page) =>
      page.resources.map((resource) => ({
        serverId: id,
        uri: resource.uri,
        name: resource.name,
        ...(resource.description ? { description: resource.description } : {}),
        ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
      })),
    );
  }

  async listResourceTemplates(
    id: string,
    signal?: AbortSignal,
  ): Promise<McpResourceTemplateSummary[]> {
    const client = this.requireClient(id);
    const pages = await collectPages<ListResourceTemplatesResult>(
      (cursor) =>
        client.listResourceTemplates(
          cursor ? { cursor } : undefined,
          this.requestOptions(this.connection(id).config, signal),
        ),
      (page) => page.resourceTemplates,
    );
    return pages.flatMap((page) =>
      page.resourceTemplates.map((resource) => ({
        serverId: id,
        uriTemplate: resource.uriTemplate,
        name: resource.name,
        ...(resource.description ? { description: resource.description } : {}),
        ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
      })),
    );
  }

  async listPrompts(
    id: string,
    signal?: AbortSignal,
  ): Promise<McpPromptSummary[]> {
    const client = this.requireClient(id);
    const pages = await collectPages<ListPromptsResult>(
      (cursor) =>
        client.listPrompts(
          cursor ? { cursor } : undefined,
          this.requestOptions(this.connection(id).config, signal),
        ),
      (page) => page.prompts,
    );
    return pages.flatMap((page) =>
      page.prompts.map((prompt) => ({
        serverId: id,
        name: prompt.name,
        ...(prompt.description ? { description: prompt.description } : {}),
        ...(prompt.arguments ? { arguments: prompt.arguments } : {}),
      })),
    );
  }

  async call(
    id: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<Client["callTool"]>>> {
    const connection = this.connection(id);
    const client = this.requireClient(id);
    signal.throwIfAborted?.();
    // SDK 1.29 signature is (params, resultSchema, requestOptions).
    return client.callTool(
      { name, arguments: args },
      undefined,
      this.requestOptions(connection.config, signal),
    );
  }

  async readResource(
    id: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<ReadResourceResult> {
    const connection = this.connection(id);
    return this.requireClient(id).readResource(
      { uri },
      this.requestOptions(connection.config, signal),
    );
  }
  async subscribeResource(
    id: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const connection = this.connection(id);
    await this.requireClient(id).subscribeResource(
      { uri },
      this.requestOptions(connection.config, signal),
    );
  }
  async unsubscribeResource(
    id: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const connection = this.connection(id);
    await this.requireClient(id).unsubscribeResource(
      { uri },
      this.requestOptions(connection.config, signal),
    );
  }
  async getPrompt(
    id: string,
    name: string,
    args?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<GetPromptResult> {
    const connection = this.connection(id);
    return this.requireClient(id).getPrompt(
      { name, ...(args ? { arguments: args } : {}) },
      this.requestOptions(connection.config, signal),
    );
  }

  private async connectConnection(
    connection: Connection,
  ): Promise<McpServerSummary> {
    const existing = connection.connecting;
    if (existing) return existing;
    const run = this.performConnect(connection);
    connection.connecting = run;
    try {
      return await run;
    } finally {
      if (connection.connecting === run) connection.connecting = undefined;
    }
  }

  private async performConnect(
    connection: Connection,
  ): Promise<McpServerSummary> {
    const config = connection.config;
    const client = new Client(
      { name: "tsunami", version: "0.1.0" },
      {
        capabilities: this.clientCapabilities,
        listChanged: {
          tools: {
            onChanged: () => void this.refreshMetadata(connection, "tools"),
          },
          resources: {
            onChanged: () => void this.refreshMetadata(connection, "resources"),
          },
          prompts: {
            onChanged: () => void this.refreshMetadata(connection, "prompts"),
          },
        },
      },
    );
    const transport = this.createTransport(config);
    connection.client = client;
    connection.transport = transport;
    transport.onerror = (error) =>
      this.emit({
        type: "error",
        serverId: config.id,
        error: errorMessage(error),
      });
    transport.onclose = () => this.handleTransportClose(connection);
    if (transport instanceof StdioClientTransport && transport.stderr) {
      transport.stderr.on("data", (chunk: Buffer | string) => {
        connection.stderr = ((connection.stderr ?? "") + String(chunk)).slice(
          -32_000,
        );
      });
    }
    try {
      await withTimeout(
        client.connect(transport, {
          timeout: config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT,
        }),
        config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT,
        "MCP connection timed out after " +
          (config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT) +
          " ms",
      );
      connection.connected = true;
      connection.reconnectAttempt = 0;
      const [tools, resources, prompts] = await Promise.all([
        this.listToolsForClient(client, config),
        this.listResourcesForClient(client, config),
        this.listPromptsForClient(client, config),
      ]);
      const summary: McpServerSummary = {
        id: config.id,
        name: config.name,
        transport: config.transport,
        enabled: config.enabled !== false,
        connected: true,
        tools: tools.length,
        resources: resources.length,
        prompts: prompts.length,
      };
      this.store.upsertMcpServer(summary);
      this.store.db
        .prepare("UPDATE mcp_servers SET config_json = ? WHERE id = ?")
        .run(JSON.stringify(redactConfig(config)), config.id);
      this.emit({ type: "connected", serverId: config.id, summary });
      return summary;
    } catch (error) {
      // The connect error is what callers need; still record a failed cleanup.
      await transport.close().catch((closeError: unknown) => {
        console.warn(
          `MCP transport close failed for ${config.id}:`,
          closeError instanceof Error ? closeError.message : closeError,
        );
      });
      connection.connected = false;
      throw error;
    }
  }

  private async listToolsForClient(
    client: Client,
    config: McpServerConfig,
  ): Promise<ListToolsResult["tools"]> {
    return collectPages<ListToolsResult>(
      (cursor) =>
        client.listTools(
          cursor ? { cursor } : undefined,
          this.requestOptions(config),
        ),
      (page) => page.tools,
    ).then((pages) => pages.flatMap((page) => page.tools));
  }
  private async listResourcesForClient(
    client: Client,
    config: McpServerConfig,
  ): Promise<ListResourcesResult["resources"]> {
    return collectPages<ListResourcesResult>(
      (cursor) =>
        client.listResources(
          cursor ? { cursor } : undefined,
          this.requestOptions(config),
        ),
      (page) => page.resources,
    ).then((pages) => pages.flatMap((page) => page.resources));
  }
  private async listPromptsForClient(
    client: Client,
    config: McpServerConfig,
  ): Promise<ListPromptsResult["prompts"]> {
    return collectPages<ListPromptsResult>(
      (cursor) =>
        client.listPrompts(
          cursor ? { cursor } : undefined,
          this.requestOptions(config),
        ),
      (page) => page.prompts,
    ).then((pages) => pages.flatMap((page) => page.prompts));
  }

  private async refreshMetadata(
    connection: Connection,
    kind: "tools" | "resources" | "prompts",
  ): Promise<void> {
    if (connection.stopped || !connection.client || !connection.connected)
      return;
    if (connection.refresh) {
      await connection.refresh;
      return;
    }
    const refresh = (async () => {
      const [tools, resources, prompts] = await Promise.all([
        this.listToolsForClient(connection.client!, connection.config),
        this.listResourcesForClient(connection.client!, connection.config),
        this.listPromptsForClient(connection.client!, connection.config),
      ]);
      const previous = this.store
        .listMcpServers()
        .find((server) => server.id === connection.config.id);
      if (!previous) return;
      this.store.upsertMcpServer({
        ...previous,
        connected: true,
        tools: tools.length,
        resources: resources.length,
        prompts: prompts.length,
      });
      this.emit({ type: "changed", serverId: connection.config.id, kind });
    })().catch((error) => {
      this.emit({
        type: "error",
        serverId: connection.config.id,
        error: errorMessage(error),
      });
    });
    connection.refresh = refresh;
    try {
      await refresh;
    } finally {
      if (connection.refresh === refresh) connection.refresh = undefined;
    }
  }

  private handleTransportClose(connection: Connection): void {
    if (connection.stopped) return;
    connection.connected = false;
    connection.client = undefined;
    connection.transport = undefined;
    this.markDisconnected(connection);
    if (connection.config.autoReconnect) this.scheduleReconnect(connection);
  }
  private markDisconnected(connection: Connection, error?: unknown): void {
    this.store.setMcpConnection(connection.config.id, false);
    if (error) {
      this.emit({
        type: "error",
        serverId: connection.config.id,
        error: errorMessage(error),
      });
      this.emit({
        type: "disconnected",
        serverId: connection.config.id,
        error: errorMessage(error),
      });
    } else {
      this.emit({ type: "disconnected", serverId: connection.config.id });
    }
  }
  private scheduleReconnect(connection: Connection): void {
    if (connection.stopped || connection.reconnectTimer) return;
    const maxAttempts = connection.config.reconnect?.maxAttempts ?? 5;
    if (connection.reconnectAttempt >= maxAttempts) return;
    const initial = connection.config.reconnect?.initialDelayMs ?? 1_000;
    const max = connection.config.reconnect?.maxDelayMs ?? 30_000;
    const delayMs = Math.min(max, initial * 2 ** connection.reconnectAttempt);
    connection.reconnectAttempt += 1;
    this.emit({
      type: "reconnecting",
      serverId: connection.config.id,
      attempt: connection.reconnectAttempt,
      delayMs,
    });
    connection.reconnectTimer = setTimeout(() => {
      connection.reconnectTimer = undefined;
      if (connection.stopped) return;
      void this.connectConnection(connection).catch((error) => {
        this.markDisconnected(connection, error);
        this.scheduleReconnect(connection);
      });
    }, delayMs);
  }

  private connection(id: string): Connection {
    const connection = this.connections.get(id);
    if (!connection || connection.stopped)
      throw new Error("MCP server is not configured: " + id);
    return connection;
  }

  private summaryForConfig(config: McpServerConfig): McpServerSummary {
    const previous = this.getSummary(config.id);
    return {
      id: config.id,
      name: config.name,
      transport: config.transport,
      enabled: config.enabled !== false,
      connected: false,
      tools: previous?.tools ?? 0,
      resources: previous?.resources ?? 0,
      prompts: previous?.prompts ?? 0,
    };
  }

  private persistConfig(config: McpServerConfig): void {
    this.store.db
      .prepare("UPDATE mcp_servers SET config_json = ? WHERE id = ?")
      .run(JSON.stringify(redactConfig(config)), config.id);
  }

  private readPersistedConfig(id: string): McpServerConfig | undefined {
    const row = this.store.db
      .prepare("SELECT config_json, enabled FROM mcp_servers WHERE id = ?")
      .get(id) as { config_json?: string; enabled?: number } | undefined;
    if (!row?.config_json) return undefined;
    try {
      const config = JSON.parse(row.config_json) as McpServerConfig;
      return { ...config, id, enabled: Boolean(row.enabled) };
    } catch {
      throw new Error("Persisted MCP config is invalid: " + id);
    }
  }

  private listPersistedConfigs(): McpServerConfig[] {
    const rows = this.store.db
      .prepare("SELECT id, config_json, enabled FROM mcp_servers ORDER BY name")
      .all() as Array<{ id: string; config_json?: string; enabled?: number }>;
    return rows.flatMap((row) => {
      if (!row.config_json) return [];
      try {
        return [
          {
            ...(JSON.parse(row.config_json) as McpServerConfig),
            id: row.id,
            enabled: Boolean(row.enabled),
          },
        ];
      } catch {
        return [];
      }
    });
  }

  private async materializeConfig(
    config: McpServerConfig,
  ): Promise<McpServerConfig> {
    if (!config.bearerToken && config.credentialRef && this.resolveCredential) {
      const bearerToken = await this.resolveCredential(config.credentialRef);
      if (bearerToken) {
        const headers = config.headers
          ? Object.fromEntries(
              Object.entries(config.headers).filter(
                ([key, value]) =>
                  !(/^authorization$/i.test(key) && value === "[redacted]"),
              ),
            )
          : undefined;
        return {
          ...config,
          bearerToken,
          ...(headers ? { headers } : {}),
        };
      }
    }
    return config;
  }
  private requireClient(id: string): Client {
    const connection = this.connection(id);
    if (!connection.client || !connection.connected)
      throw new Error("MCP server is not connected: " + id);
    return connection.client;
  }
  private requestOptions(
    config: McpServerConfig,
    signal?: AbortSignal,
  ): RequestOptions {
    return {
      ...(signal ? { signal } : {}),
      timeout: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT,
    };
  }

  private createTransport(config: McpServerConfig): Transport {
    if (config.transport === "stdio") {
      if (!config.command) throw new Error("MCP stdio command is required");
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries({
        ...process.env,
        ...config.env,
      })) {
        if (value !== undefined) env[key] = value;
      }
      return new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        cwd: config.cwd,
        env,
        stderr: "pipe",
      });
    }
    if (!config.url) throw new Error("MCP server URL is required");
    const url = new URL(config.url);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new Error("MCP HTTP URL must use http or https");
    const headers = {
      ...(config.headers ?? {}),
      ...(config.bearerToken && !config.headers?.Authorization
        ? { Authorization: "Bearer " + config.bearerToken }
        : {}),
    };
    const requestInit: RequestInit = { headers };
    const authProvider = this.authProviders.get(config.id);
    const reconnectionOptions = {
      maxRetries: 2,
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 30_000,
      reconnectionDelayGrowFactor: 2,
    };
    if (config.transport === "sse")
      return new SSEClientTransport(url, {
        requestInit,
        ...(authProvider ? { authProvider } : {}),
      });
    return new StreamableHTTPClientTransport(url, {
      requestInit,
      reconnectionOptions,
      ...(authProvider ? { authProvider } : {}),
    });
  }
  private emit(event: McpEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      /* diagnostics listeners cannot break protocol handling */
    }
  }
}

async function collectPages<T extends { nextCursor?: string }>(
  fetchPage: (cursor?: string) => Promise<T>,
  getItems: (page: T) => unknown[],
): Promise<T[]> {
  const pages: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < MAX_PAGINATION_PAGES; pageNumber += 1) {
    const page = await fetchPage(cursor);
    pages.push(page);
    getItems(page);
    if (!page.nextCursor) return pages;
    if (seen.has(page.nextCursor))
      throw new Error("MCP pagination cursor repeated");
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error("MCP pagination exceeded " + MAX_PAGINATION_PAGES + " pages");
}

function validateConfig(config: McpServerConfig): void {
  if (!config.id || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(config.id))
    throw new Error("MCP server id is invalid");
  if (!config.name.trim()) throw new Error("MCP server name is required");
  if (config.transport === "stdio" && !config.command?.trim())
    throw new Error("MCP stdio command is required");
  if (config.transport !== "stdio" && !config.url)
    throw new Error("MCP server URL is required");
}
function redactConfig(config: McpServerConfig): Record<string, unknown> {
  const { bearerToken: _bearerToken, headers, env, ...rest } = config;
  return {
    ...rest,
    ...(headers
      ? {
          headers: Object.fromEntries(
            Object.keys(headers).map((key) => [
              key,
              /^authorization$/i.test(key) ? "[redacted]" : headers[key],
            ]),
          ),
        }
      : {}),
    ...(env
      ? {
          env: Object.fromEntries(
            Object.keys(env).map((key) => [key, "[redacted]"]),
          ),
        }
      : {}),
  };
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
