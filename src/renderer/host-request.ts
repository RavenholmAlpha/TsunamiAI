import type { IpcApi } from "../shared/contracts.js";

/** Self-contained: Electron executes this function in the actual page world. */
export function installRendererHostRequests(): void {
  const target = window as Window & {
    tsunamiTransport?: IpcApi;
    __tsunamiWrappedTransport?: IpcApi;
  };
  const transport = target.tsunamiTransport;
  if (!transport || target.__tsunamiWrappedTransport === transport) return;
  const documentId = crypto.randomUUID();
  const api: IpcApi = {
    ...transport,
    cancelRequest: (id) => transport.cancelRequest?.(documentId + ":" + id),
    request: async (method, params, options = {}) => {
      const requestId =
        documentId + ":" + (options.requestId ?? crypto.randomUUID());
      const cancelled = () =>
        Object.assign(
          new Error(
            JSON.stringify({
              code: "REQUEST_CANCELLED",
              outcome: "not_started",
              operationId: options.operationId,
            }),
          ),
          {
            code: "REQUEST_CANCELLED",
            outcome: "not_started",
            operationId: options.operationId,
          },
        );
      if (options.signal?.aborted) throw cancelled();
      const onAbort = () => transport.cancelRequest?.(requestId);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        return await transport.request(method, params, {
          requestId,
          operationId: options.operationId,
          timeoutMs: options.timeoutMs,
        });
      } finally {
        options.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
  Object.defineProperty(target, "tsunami", { configurable: true, value: api });
  target.__tsunamiWrappedTransport = transport;
}
