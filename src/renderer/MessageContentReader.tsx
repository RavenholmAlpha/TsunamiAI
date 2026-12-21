import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Language,
  Message,
  MessageContentChunk,
} from "../shared/contracts";
import {
  describeFailure,
  TechnicalErrorDetails,
} from "./ui/TechnicalErrorDetails";
import type { HistoryRequest } from "./useSessionHistory";

export function validateMessageContentChunk(
  message: Message,
  chunk: MessageContentChunk,
  offset: number,
  limit: number,
): number {
  const metadata = message.content;
  if (
    !metadata ||
    metadata.state !== "partial" ||
    !metadata.sha256 ||
    metadata.readMethod !== "readMessageContent"
  )
    throw new Error("MESSAGE_HASH_REQUIRED");
  if (chunk.messageId !== message.id || chunk.sessionId !== message.sessionId)
    throw new Error("MESSAGE_SCOPE_MISMATCH");
  if (chunk.sha256 !== metadata.sha256)
    throw new Error(
      "MESSAGE_CONTENT_CHANGED: chunk digest differs from saved message digest",
    );
  const segmentBytes = new TextEncoder().encode(chunk.text).byteLength;
  if (
    !Number.isSafeInteger(metadata.utf8Bytes) ||
    metadata.utf8Bytes <= 0 ||
    chunk.utf8Bytes !== metadata.utf8Bytes ||
    chunk.byteOffset !== offset ||
    !Number.isSafeInteger(chunk.nextByteOffset) ||
    chunk.nextByteOffset <= offset ||
    chunk.nextByteOffset > metadata.utf8Bytes ||
    chunk.nextByteOffset - offset > limit ||
    segmentBytes !== chunk.nextByteOffset - offset
  )
    throw new Error(
      "MESSAGE_RANGE_INVALID: chunk is not a contiguous UTF-8 byte range",
    );
  if (chunk.complete !== (chunk.nextByteOffset === metadata.utf8Bytes))
    throw new Error(
      "MESSAGE_CONTENT_CHANGED: completion flag differs from saved message length",
    );
  return chunk.nextByteOffset;
}
type ReaderState =
  | { status: "idle" }
  | { status: "partial"; text: string; offset: number }
  | { status: "loading"; text: string; offset: number }
  | { status: "complete"; text: string }
  | { status: "error"; message: string; canRetry: boolean };
function splitVerifiedText(text: string, maxCodeUnits = 4096): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; ) {
    let end = Math.min(text.length, offset + maxCodeUnits);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
    }
    chunks.push(text.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export function MessageContentReader({
  message,
  projectId,
  language,
  request,
  onContent,
  onRefresh,
}: {
  message: Message;
  projectId: string;
  language: Language;
  request: HistoryRequest;
  onContent?: (text: string) => void;
  onRefresh?: () => void;
}) {
  const zh = language === "zh-CN";
  const [state, setState] = useState<ReaderState>({ status: "idle" });
  const epoch = useRef(0);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const partial = message.content;
  const verifiedTextSegments = useMemo(
    () => (state.status === "complete" ? splitVerifiedText(state.text) : []),
    [state],
  );
  useEffect(() => {
    const current = ++epoch.current;
    setState({ status: "idle" });
    return () => {
      if (epoch.current === current) epoch.current++;
      controller.current?.abort();
    };
  }, [
    message.id,
    message.sessionId,
    partial?.state === "partial" ? partial.sha256 : undefined,
  ]);
  if (!partial || partial.state !== "partial") return null;
  const metadata = partial;
  async function readNext() {
    if (state.status === "complete" || inFlight.current) return;
    inFlight.current = true;
    const requestEpoch = epoch.current;
    const requestController = new AbortController();
    controller.current = requestController;
    const text = state.status === "partial" ? state.text : "";
    const offset = state.status === "partial" ? state.offset : 0;
    setState({ status: "loading", text, offset });
    try {
      const result = (await request(
        "readMessageContent",
        {
          projectId,
          sessionId: message.sessionId,
          messageId: message.id,
          byteOffset: offset,
          byteLimit: Math.min(65536, metadata.chunkByteLimit),
          expectedSha256: metadata.sha256,
        },
        { signal: requestController.signal },
      )) as MessageContentChunk;
      if (epoch.current !== requestEpoch) return;
      const nextOffset = validateMessageContentChunk(
        message,
        result,
        offset,
        Math.min(65536, metadata.chunkByteLimit),
      );
      const combined = text + result.text;
      if (result.complete) {
        const digestBytes = new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(combined),
          ),
        );
        const digest = Array.from(digestBytes, (value) =>
          value.toString(16).padStart(2, "0"),
        ).join("");
        if (
          nextOffset !== metadata.utf8Bytes ||
          new TextEncoder().encode(combined).byteLength !==
            metadata.utf8Bytes ||
          result.sha256 !== metadata.sha256 ||
          digest !== metadata.sha256
        )
          throw new Error(
            "MESSAGE_CONTENT_CHANGED: content no longer matches its saved digest",
          );
        setState({ status: "complete", text: combined });
        onContent?.(combined);
        return;
      }
      if (nextOffset >= metadata.utf8Bytes)
        throw new Error(
          "MESSAGE_CONTENT_CHANGED: incomplete response did not match the saved content version",
        );
      setState({
        status: "partial",
        text: combined,
        offset: nextOffset,
      });
    } catch (error) {
      if (epoch.current !== requestEpoch) return;
      const diagnostic = error instanceof Error ? error.message : String(error);
      const changed = diagnostic.includes("MESSAGE_CONTENT_CHANGED");
      setState({ status: "error", message: diagnostic, canRetry: !changed });
    } finally {
      if (controller.current === requestController) {
        inFlight.current = false;
        controller.current = undefined;
      }
    }
  }
  async function reloadMetadata() {
    if (!onRefresh) return;
    inFlight.current = true;
    try {
      await onRefresh();
      epoch.current++;
      setState({ status: "idle" });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        canRetry: false,
      });
    } finally {
      inFlight.current = false;
    }
  }
  function cancelRead() {
    if (state.status !== "loading") return;
    epoch.current++;
    inFlight.current = false;
    controller.current?.abort();
    controller.current = undefined;
    setState({
      status: state.offset > 0 ? "partial" : "idle",
      ...(state.offset > 0 ? { text: state.text, offset: state.offset } : {}),
    } as ReaderState);
  }
  const offset = state.status === "partial" ? state.offset : 0;
  return (
    <section
      className="message-content-reader"
      aria-label={zh ? "长消息内容" : "Long message content"}
    >
      {state.status === "loading" && (
        <button type="button" onClick={cancelRead}>
          {zh ? "取消读取" : "Cancel reading"}
        </button>
      )}
      {(state.status === "idle" ||
        state.status === "partial" ||
        (state.status === "error" && state.canRetry)) && (
        <button type="button" onClick={() => void readNext()}>
          {state.status === "idle"
            ? zh
              ? "读取完整消息（" +
                metadata.utf8Bytes.toLocaleString() +
                " 字节）"
              : "Read full message (" +
                metadata.utf8Bytes.toLocaleString() +
                " bytes)"
            : zh
              ? "继续读取下一段"
              : "Continue reading next segment"}
        </button>
      )}
      {(state.status === "partial" || state.status === "loading") && (
        <div role="status" aria-live="polite">
          {zh
            ? "已读取 " +
              offset.toLocaleString() +
              " / " +
              metadata.utf8Bytes.toLocaleString() +
              " 字节；完整校验前不会显示消息正文。"
            : "Read " +
              offset.toLocaleString() +
              " / " +
              metadata.utf8Bytes.toLocaleString() +
              " bytes; content stays hidden until fully verified."}
        </div>
      )}
      {state.status === "error" && (
        <div role="alert">
          {state.message.includes("MESSAGE_CONTENT_CHANGED")
            ? zh
              ? "消息在读取期间已更改，已丢弃已取内容。请重新加载会话。"
              : "Message changed while reading; fetched text was discarded. Reload the session."
            : state.message.includes("MESSAGE_SCOPE_MISMATCH")
              ? zh
                ? "会话与消息不匹配，完整内容未加载。"
                : "Session and message did not match; content was not loaded."
              : state.message.includes("MESSAGE_HASH_REQUIRED")
                ? zh
                  ? "历史记录缺少完整性标识，无法读取。"
                  : "History lacks an integrity identifier; content cannot be read."
                : (zh
                    ? "无法读取完整消息："
                    : "Could not read the full message: ") +
                  describeFailure(state.message, language)}
          <TechnicalErrorDetails value={state.message} language={language} />
          {!state.canRetry && (
            <button type="button" onClick={() => void reloadMetadata()}>
              {zh ? "重新读取消息信息" : "Reload message metadata"}
            </button>
          )}
        </div>
      )}
      {state.status === "complete" && (
        <>
          <div role="status">
            {zh
              ? "完整内容已通过 SHA-256 校验"
              : "Full content verified with SHA-256"}
          </div>
          <pre
            className="message-content-reader-text"
            tabIndex={0}
            aria-label={zh ? "完整消息正文" : "Verified full message text"}
          >
            {verifiedTextSegments.map((segment, index) => (
              <span className="message-content-reader-segment" key={index}>
                {segment}
              </span>
            ))}
          </pre>
        </>
      )}
    </section>
  );
}
