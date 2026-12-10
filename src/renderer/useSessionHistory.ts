import { useCallback, useEffect, useRef, useState } from "react";
import type { Message, SessionMessagePage } from "../shared/contracts";
import type { HostRequestOptions } from "../shared/request-policy";
export type HistoryRequest = (
  method: string,
  params?: Record<string, unknown>,
  options?: HostRequestOptions,
) => Promise<unknown>;
export function mergeHistory(
  older: readonly Message[],
  newer: readonly Message[],
): Message[] {
  const result = new Map(older.map((item) => [item.id, item]));
  for (const item of newer) result.set(item.id, item);
  return [...result.values()];
}
export function useSessionHistory(
  request: HistoryRequest,
  projectId?: string,
  sessionId?: string,
  live: readonly Message[] = [],
) {
  const key = projectId && sessionId ? projectId + ":" + sessionId : "";
  const [state, setState] = useState<{
    key: string;
    items: Message[];
    phase: string;
    cursor?: string;
    hasMore: boolean;
    error?: string;
  }>({ key: "", items: [], phase: "unloaded", hasMore: false });
  const generation = useRef(0);
  const pending = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const load = useCallback(
    async (cursor?: string) => {
      if (!key || pending.current) return;
      const version = generation.current;
      const abortController = new AbortController();
      controller.current = abortController;
      pending.current = true;
      setState((s) => ({ ...s, key, phase: "loading", error: undefined }));
      try {
        const page = (await request(
          "listSessionMessages",
          {
            projectId,
            sessionId,
            beforeCursor: cursor,
            limit: 50,
          },
          { signal: abortController.signal },
        )) as SessionMessagePage;
        if (generation.current !== version) return;
        if (!Array.isArray(page.items) || typeof page.hasMore !== "boolean")
          throw new Error("Unsupported session history response");
        setState((s) => ({
          key,
          items: cursor ? mergeHistory(page.items, s.items) : page.items,
          phase: "ready",
          cursor: page.nextCursor,
          hasMore: page.hasMore,
        }));
      } catch (error) {
        if (generation.current === version)
          setState((s) => ({
            ...s,
            key,
            phase: "error",
            error: String(error),
          }));
      } finally {
        if (generation.current === version) pending.current = false;
      }
    },
    [key, projectId, sessionId, request],
  );
  useEffect(() => {
    generation.current += 1;
    controller.current?.abort();
    pending.current = false;
    setState({ key, items: [], phase: "unloaded", hasMore: false });
    void load();
    return () => {
      generation.current += 1;
      controller.current?.abort();
      pending.current = false;
    };
  }, [key, load]);
  const current =
    state.key === key
      ? state
      : { key, items: [], phase: "unloaded", hasMore: false };
  return {
    ...current,
    items: mergeHistory(
      current.items,
      live.filter((item) => item.sessionId === sessionId),
    ),
    loadMore: () => load(current.cursor),
    reload: () => load(),
  };
}
