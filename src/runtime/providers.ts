import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AvailableModel,
  ProviderConfig,
  ProviderProtocol,
} from "../shared/contracts.js";
import type { SecretStore } from "./secrets.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderResult {
  text: string;
  toolCalls: ToolCall[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
  };
  finishReason?: string;
}

export type ProviderEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_delta"; id: string; name?: string; argumentsDelta?: string }
  | { type: "provider_status"; status: string }
  | { type: "usage"; usage: ProviderResult["usage"] };

export class ProviderRegistry {
  constructor(private readonly secrets: SecretStore) {}

  async listModels(
    protocol: ProviderProtocol,
    baseUrl: string,
    credential?: string,
  ): Promise<AvailableModel[]> {
    if (protocol === "openai-codex") return bundledCodexModels();
    const anthropic = protocol === "anthropic";
    const endpoint = joinEndpoint(
      baseUrl,
      anthropic ? "/v1/models" : "/models",
    );
    const models = new Map<string, AvailableModel>();
    let afterId: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const url = new URL(endpoint);
      if (afterId) url.searchParams.set("after_id", afterId);
      const response = await fetch(url, {
        headers: anthropic
          ? anthropicAuthHeaders(credential)
          : credential
            ? { authorization: `Bearer ${credential}` }
            : {},
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok)
        throw new Error(
          `Could not fetch models (${response.status}): ${(await response.text()).slice(0, 300)}`,
        );
      const payload = (await response.json()) as {
        data?: Array<{ id?: unknown; name?: unknown; display_name?: unknown }>;
        has_more?: boolean;
        last_id?: string;
      };
      if (!Array.isArray(payload.data))
        throw new Error("Provider returned an invalid model list");
      for (const item of payload.data) {
        if (typeof item?.id !== "string" || !item.id.trim()) continue;
        const name = anthropic ? item.display_name : item.name;
        models.set(item.id, {
          id: item.id,
          ...(typeof name === "string" && name !== item.id ? { name } : {}),
        });
      }
      if (!anthropic || !payload.has_more) break;
      if (page === 19) throw new Error("Provider model list exceeds 20 pages");
      if (!payload.last_id || payload.last_id === afterId)
        throw new Error("Provider returned an invalid model page cursor");
      afterId = payload.last_id;
    }
    return [...models.values()].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
  }

  async complete(
    config: ProviderConfig,
    messages: ChatMessage[],
    tools: ToolSchema[],
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    const credential = config.credentialRef
      ? await this.secrets.get(config.credentialRef)
      : undefined;
    const maxAttempts = 2;
    let lastError: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        if (config.protocol === "anthropic")
          return await this.anthropic(
            config,
            credential,
            messages,
            tools,
            signal,
            onEvent,
          );
        if (config.protocol === "openai-chat")
          return await this.openAiChat(
            config,
            credential,
            messages,
            tools,
            signal,
            onEvent,
          );
        if (config.protocol === "openai-responses")
          return await this.openAiResponses(
            config,
            credential,
            messages,
            tools,
            signal,
            onEvent,
          );
        throw new Error(`Unsupported protocol: ${config.protocol}`);
      } catch (error) {
        lastError = error;
        if (signal.aborted) throw new Error("Provider request cancelled");
        if (
          attempt + 1 >= maxAttempts ||
          !(error instanceof RetryableProviderError)
        )
          throw error;
        onEvent({
          type: "provider_status",
          status: `retrying (${attempt + 1}/${maxAttempts - 1})`,
        });
        await wait(error.retryAfterMs ?? 300 * (attempt + 1), signal);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async test(
    config: ProviderConfig,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const started = Date.now();
    try {
      const result = await this.complete(
        config,
        [{ role: "user", content: "Reply with the single word OK." }],
        [],
        signal,
        () => {},
      );
      return {
        ok: result.text.length > 0 || result.toolCalls.length === 0,
        message: result.text.trim().slice(0, 120) || "Connection succeeded",
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - started,
      };
    }
  }

  private async openAiChat(
    config: ProviderConfig,
    credential: string | undefined,
    messages: ChatMessage[],
    tools: ToolSchema[],
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    const body = {
      model: config.modelId,
      messages: messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
        ...(message.toolCalls
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      })),
      ...(tools.length
        ? { tools: tools.map((tool) => ({ type: "function", function: tool })) }
        : {}),
      stream: true,
      stream_options: { include_usage: true },
    };
    const response = await this.request(
      joinEndpoint(config.baseUrl, "/chat/completions"),
      config,
      credential,
      body,
      signal,
    );
    return this.parseOpenAiChat(response, signal, onEvent);
  }

  private async openAiResponses(
    config: ProviderConfig,
    credential: string | undefined,
    messages: ChatMessage[],
    tools: ToolSchema[],
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    const input = messages.map((message) =>
      message.role === "tool"
        ? {
            type: "function_call_output",
            call_id: message.toolCallId,
            output: message.content,
          }
        : {
            role: message.role,
            content: message.content,
            ...(message.toolCalls
              ? {
                  tool_calls: message.toolCalls.map((call) => ({
                    type: "function_call",
                    call_id: call.id,
                    name: call.name,
                    arguments: call.arguments,
                  })),
                }
              : {}),
          },
    );
    const body = {
      model: config.modelId,
      input,
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              type: "function",
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
              strict: false,
            })),
          }
        : {}),
      stream: true,
    };
    const response = await this.request(
      joinEndpoint(config.baseUrl, "/responses"),
      config,
      credential,
      body,
      signal,
    );
    return this.parseResponses(response, signal, onEvent);
  }

  private async anthropic(
    config: ProviderConfig,
    credential: string | undefined,
    messages: ChatMessage[],
    tools: ToolSchema[],
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");
    const mapped = messages
      .filter((m) => m.role !== "system")
      .map((message) =>
        message.role === "tool"
          ? {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: message.toolCallId,
                  content: message.content,
                },
              ],
            }
          : {
              role: message.role === "assistant" ? "assistant" : "user",
              content: message.toolCalls
                ? [
                    { type: "text", text: message.content },
                    ...message.toolCalls.map((call) => ({
                      type: "tool_use",
                      id: call.id,
                      name: call.name,
                      input: parseJson(call.arguments),
                    })),
                  ]
                : message.content,
            },
      );
    const body = {
      model: config.modelId,
      max_tokens: 4096,
      ...(system ? { system } : {}),
      messages: mapped,
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters,
            })),
          }
        : {}),
      stream: true,
    };
    const headers = anthropicAuthHeaders(credential);
    const response = await this.request(
      joinEndpoint(config.baseUrl, "/v1/messages"),
      config,
      undefined,
      body,
      signal,
      headers,
    );
    return this.parseAnthropic(response, signal, onEvent);
  }

  private async request(
    url: string,
    config: ProviderConfig,
    credential: string | undefined,
    body: unknown,
    signal: AbortSignal,
    extraHeaders: Record<string, string | undefined> = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...Object.fromEntries(
        Object.entries(extraHeaders).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
    if (credential && !headers.authorization && !headers["x-api-key"])
      headers.authorization = `Bearer ${credential}`;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return response;
    const retryAfterHeader = response.headers.get("retry-after");
    const retryAfterMs = retryAfterHeader
      ? Number.isFinite(Number(retryAfterHeader))
        ? Number(retryAfterHeader) * 1000
        : Date.parse(retryAfterHeader) - Date.now()
      : undefined;
    const text = await response.text().catch(() => "");
    const message = `${config.name} request failed (${response.status}): ${text.slice(0, 600) || response.statusText}`;
    if (response.status === 429 || response.status >= 500)
      throw new RetryableProviderError(message, retryAfterMs);
    throw new Error(message);
  }

  private async parseOpenAiChat(
    response: Response,
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    let text = "";
    const calls = new Map<number, ToolCall>();
    let usage: ProviderResult["usage"];
    for await (const data of sse(response, signal)) {
      if (data === "[DONE]") break;
      const json = parseJson(data) as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      const choice = json.choices?.[0];
      const delta = choice?.delta;
      if (delta?.content) {
        text += delta.content;
        onEvent({ type: "text_delta", text: delta.content });
      }
      for (const part of delta?.tool_calls ?? []) {
        const current = calls.get(part.index) ?? {
          id: part.id ?? `call_${part.index}`,
          name: "",
          arguments: "",
        };
        if (part.id) current.id = part.id;
        if (part.function?.name) current.name += part.function.name;
        if (part.function?.arguments) {
          current.arguments += part.function.arguments;
          onEvent({
            type: "tool_delta",
            id: current.id,
            name: current.name,
            argumentsDelta: part.function.arguments,
          });
        }
        calls.set(part.index, current);
      }
      if (json.usage) {
        usage = {
          inputTokens: json.usage.prompt_tokens,
          outputTokens: json.usage.completion_tokens,
          totalTokens: json.usage.total_tokens,
        };
        onEvent({ type: "usage", usage });
      }
    }
    return { text, toolCalls: [...calls.values()], usage };
  }

  private async parseResponses(
    response: Response,
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    let text = "";
    const calls = new Map<string, ToolCall>();
    const itemToCallId = new Map<string, string>();
    let usage: ProviderResult["usage"];
    for await (const data of sse(response, signal)) {
      const event = parseJson(data) as Record<string, unknown>;
      const type = String(event.type ?? "");
      if (type === "response.output_text.delta") {
        const delta = String(event.delta ?? "");
        text += delta;
        onEvent({ type: "text_delta", text: delta });
      }
      if (type === "response.function_call_arguments.delta") {
        const rawItemId =
          typeof event.item_id === "string" && event.item_id
            ? event.item_id
            : undefined;
        const rawCallId =
          typeof event.call_id === "string" && event.call_id
            ? event.call_id
            : undefined;
        const id =
          (rawItemId ? itemToCallId.get(rawItemId) : undefined) ??
          rawCallId ??
          rawItemId ??
          "call_0";
        if (rawItemId && !itemToCallId.has(rawItemId)) {
          itemToCallId.set(rawItemId, id);
        }
        const current = calls.get(id) ?? {
          id,
          name: String(event.name ?? ""),
          arguments: "",
        };
        if (!current.name && typeof event.name === "string" && event.name) {
          current.name = event.name;
        }
        const delta = String(event.delta ?? "");
        current.arguments += delta;
        calls.set(id, current);
        onEvent({
          type: "tool_delta",
          id: current.id,
          name: current.name,
          argumentsDelta: delta,
        });
      }
      if (
        type === "response.output_item.added" ||
        type === "response.output_item.done"
      ) {
        const item = event.item as Record<string, unknown> | undefined;
        if (item?.type === "function_call") {
          const itemId =
            typeof item.id === "string" && item.id ? item.id : undefined;
          const callId =
            (typeof item.call_id === "string" && item.call_id) ||
            (itemId ? itemToCallId.get(itemId) : undefined) ||
            itemId ||
            cryptoRandom();
          if (itemId) itemToCallId.set(itemId, callId);
          const orphaned =
            itemId && itemId !== callId ? calls.get(itemId) : undefined;
          if (orphaned && itemId) calls.delete(itemId);
          const existing = calls.get(callId) ?? orphaned;
          const itemArgs =
            typeof item.arguments === "string" ? item.arguments : "";
          const name =
            (typeof item.name === "string" && item.name) ||
            existing?.name ||
            "";
          const args =
            type === "response.output_item.done" && itemArgs
              ? itemArgs
              : existing?.arguments || itemArgs;
          calls.set(callId, {
            id: callId,
            name,
            arguments: args,
          });
        }
      }
      if (type === "response.completed") {
        const responseBody = event.response as
          | Record<string, unknown>
          | undefined;
        const u = responseBody?.usage as Record<string, unknown> | undefined;
        if (u) {
          usage = {
            inputTokens: Number(u.input_tokens ?? 0),
            outputTokens: Number(u.output_tokens ?? 0),
            totalTokens: Number(u.total_tokens ?? 0),
          };
          onEvent({ type: "usage", usage });
        }
      }
    }
    return { text, toolCalls: [...calls.values()], usage };
  }

  private async parseAnthropic(
    response: Response,
    signal: AbortSignal,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<ProviderResult> {
    let text = "";
    const calls: ToolCall[] = [];
    let current: ToolCall | undefined;
    let usage: ProviderResult["usage"];
    for await (const data of sse(response, signal)) {
      const event = parseJson(data) as Record<string, unknown>;
      const type = String(event.type ?? "");
      if (type === "content_block_start") {
        const block = event.content_block as
          | Record<string, unknown>
          | undefined;
        if (block?.type === "tool_use") {
          current = {
            id: String(block.id ?? cryptoRandom()),
            name: String(block.name ?? ""),
            arguments: "",
          };
          calls.push(current);
        }
      }
      if (type === "content_block_delta") {
        const delta = event.delta as Record<string, unknown> | undefined;
        if (delta?.type === "text_delta") {
          const value = String(delta.text ?? "");
          text += value;
          onEvent({ type: "text_delta", text: value });
        }
        if (delta?.type === "input_json_delta" && current) {
          const value = String(delta.partial_json ?? "");
          current.arguments += value;
          onEvent({
            type: "tool_delta",
            id: current.id,
            name: current.name,
            argumentsDelta: value,
          });
        }
      }
      if (type === "message_delta") {
        const u = event.usage as Record<string, unknown> | undefined;
        if (u) {
          const outputTokens = Number(
            u.output_tokens ?? usage?.outputTokens ?? 0,
          );
          const inputTokens =
            u.input_tokens !== undefined
              ? Number(u.input_tokens)
              : usage?.inputTokens;
          const totalTokens =
            inputTokens !== undefined
              ? inputTokens + outputTokens
              : usage?.totalTokens;
          usage = {
            ...usage,
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            outputTokens,
            ...(totalTokens !== undefined ? { totalTokens } : {}),
          };
          onEvent({ type: "usage", usage });
        }
      }
      if (type === "message_start") {
        const message = event.message as Record<string, unknown> | undefined;
        const u = message?.usage as Record<string, unknown> | undefined;
        if (u) {
          const inputTokens = Number(u.input_tokens ?? 0);
          const cachedTokens =
            u.cache_read_input_tokens !== undefined
              ? Number(u.cache_read_input_tokens)
              : undefined;
          usage = {
            ...usage,
            inputTokens,
            ...(cachedTokens !== undefined ? { cachedTokens } : {}),
          };
        }
      }
    }
    return { text, toolCalls: calls, usage };
  }
}

async function bundledCodexModels(): Promise<AvailableModel[]> {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  const candidates = [
    ...(resourcesPath
      ? [
          join(
            resourcesPath,
            "upstream",
            "tsunami-ai",
            "providers",
            "data",
            "openai-codex.json",
          ),
        ]
      : []),
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../engine/packages/ai/dist/providers/data/openai-codex.json",
    ),
    resolve(
      process.cwd(),
      "engine/packages/ai/dist/providers/data/openai-codex.json",
    ),
  ];
  for (const path of candidates) {
    try {
      const catalog = JSON.parse(await readFile(path, "utf8")) as {
        "openai-codex-responses"?: Record<
          string,
          { id?: string; name?: string }
        >;
      };
      const models = Object.values(catalog["openai-codex-responses"] ?? {})
        .filter(
          (item): item is { id: string; name?: string } =>
            typeof item.id === "string",
        )
        .map((item) => ({
          id: item.id,
          ...(item.name ? { name: item.name } : {}),
        }));
      if (models.length) return models.sort((a, b) => a.id.localeCompare(b.id));
    } catch {
      // Try the next installed Engine location.
    }
  }
  throw new Error("Bundled Codex model catalog is unavailable");
}

class RetryableProviderError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

async function wait(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, Math.max(0, Math.min(ms, 30_000)));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Provider request cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function* sse(
  response: Response,
  signal: AbortSignal,
): AsyncGenerator<string> {
  if (!response.body)
    throw new Error("Provider returned an empty response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal.aborted) throw new Error("Provider request cancelled");
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const data = chunk
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const data = buffer
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
    }
  } finally {
    reader.releaseLock();
  }
}

function anthropicAuthHeaders(credential?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "anthropic-version": "2023-06-01",
  };
  if (!credential) return headers;
  if (credential.startsWith("sk-ant-oat")) {
    headers.authorization = `Bearer ${credential}`;
  } else if (/^bearer\s+/i.test(credential)) {
    headers.authorization = credential;
  } else {
    headers["x-api-key"] = credential;
  }
  return headers;
}

function joinEndpoint(base: string, endpoint: string): string {
  const normalized = base.endsWith("/") ? base.slice(0, -1) : base;
  if (normalized.endsWith("/v1") && endpoint.startsWith("/v1/"))
    return normalized + endpoint.slice(3);
  return normalized + endpoint;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}
function cryptoRandom(): string {
  return `call_${Math.random().toString(36).slice(2)}`;
}
