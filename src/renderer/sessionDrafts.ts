import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerAttachment } from "../shared/contracts.js";

export interface SessionDraft {
  text: string;
  attachments: ComposerAttachment[];
}

export type SessionDrafts = Record<string, SessionDraft>;

const STORAGE_KEY = "tsunami.sessionDrafts.v1";
const DRAFT_PREFIX = "tsunami.sessionDraft.v2:";
const EMPTY_DRAFT: SessionDraft = { text: "", attachments: [] };

type DraftReadStorage = Pick<Storage, "getItem"> &
  Partial<Pick<Storage, "length" | "key">>;

function storedJson(storage: Pick<Storage, "getItem">, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function draftAttachment(raw: unknown): ComposerAttachment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    !item.id ||
    item.id.startsWith("pending_") ||
    typeof item.name !== "string" ||
    typeof item.mimeType !== "string" ||
    !/^image\/(png|jpeg|gif|webp)$/.test(item.mimeType) ||
    typeof item.sizeBytes !== "number" ||
    !Number.isFinite(item.sizeBytes) ||
    item.sizeBytes < 0
  )
    return undefined;
  return {
    id: item.id,
    name: item.name,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    previewUrl: "",
  };
}

export function readSessionDrafts(storage: DraftReadStorage): SessionDrafts {
  const value = storedJson(storage, STORAGE_KEY);
  const drafts: SessionDrafts = Object.create(null);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [sessionId, raw] of Object.entries(value)) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      const text = typeof record.text === "string" ? record.text : "";
      const attachments = Array.isArray(record.attachments)
        ? record.attachments
            .map(draftAttachment)
            .filter((item): item is ComposerAttachment => !!item)
        : [];
      drafts[sessionId] = { text, attachments };
    }
  }
  for (let index = 0; index < (storage.length ?? 0); index++) {
    const key = storage.key?.(index);
    if (!key?.startsWith(DRAFT_PREFIX)) continue;
    try {
      const [encodedSession, field, encodedAttachment] = key
        .slice(DRAFT_PREFIX.length)
        .split(":");
      if (!encodedSession) continue;
      const sessionId = decodeURIComponent(encodedSession);
      const draft = drafts[sessionId] ?? EMPTY_DRAFT;
      const saved = storedJson(storage, key);
      if (field === "text") {
        drafts[sessionId] = {
          ...draft,
          text: typeof saved === "string" ? saved : "",
        };
      } else if (field === "attachment" && encodedAttachment) {
        const id = decodeURIComponent(encodedAttachment);
        const attachment = draftAttachment(saved);
        drafts[sessionId] = {
          ...draft,
          attachments: [
            ...draft.attachments.filter((item) => item.id !== id),
            ...(attachment?.id === id ? [attachment] : []),
          ],
        };
      }
    } catch {
      // Malformed keys do not prevent the other sessions from recovering.
    }
  }
  return Object.fromEntries(
    Object.entries(drafts)
      .filter(([, draft]) => draft.text || draft.attachments.length)
      .map(([sessionId, draft]) => [
        sessionId,
        { ...draft, attachments: draft.attachments.slice(0, 8) },
      ]),
  );
}

export function writeSessionDraftPatch(
  storage: Pick<Storage, "setItem">,
  sessionId: string,
  patch: Partial<SessionDraft>,
  previous: SessionDraft = EMPTY_DRAFT,
): boolean {
  try {
    const prefix = `${DRAFT_PREFIX}${encodeURIComponent(sessionId)}:`;
    if (patch.text !== undefined)
      storage.setItem(`${prefix}text`, JSON.stringify(patch.text));
    if (patch.attachments) {
      const saved = patch.attachments.filter(
        (item) => !item.id.startsWith("pending_"),
      );
      for (const item of previous.attachments)
        if (
          !item.id.startsWith("pending_") &&
          !saved.some((next) => next.id === item.id)
        )
          storage.setItem(
            `${prefix}attachment:${encodeURIComponent(item.id)}`,
            "null",
          );
      for (const { previewUrl: _preview, ...item } of saved) {
        const old = previous.attachments.find((value) => value.id === item.id);
        if (
          old?.name === item.name &&
          old.mimeType === item.mimeType &&
          old.sizeBytes === item.sizeBytes
        )
          continue;
        storage.setItem(
          `${prefix}attachment:${encodeURIComponent(item.id)}`,
          JSON.stringify(item),
        );
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function updateSessionDraft(
  drafts: SessionDrafts,
  sessionId: string,
  patch: Partial<SessionDraft>,
): SessionDrafts {
  const draft = { ...(drafts[sessionId] ?? EMPTY_DRAFT), ...patch };
  const next = { ...drafts };
  if (draft.text || draft.attachments.length) next[sessionId] = draft;
  else delete next[sessionId];
  return next;
}

export function writeSessionDrafts(
  storage: Pick<Storage, "setItem">,
  drafts: SessionDrafts,
): boolean {
  return Object.entries(drafts).every(([sessionId, draft]) =>
    writeSessionDraftPatch(storage, sessionId, draft),
  );
}

function restoreDraftPreviews(
  stored: SessionDrafts,
  live: SessionDrafts,
): SessionDrafts {
  const next = { ...stored };
  for (const [sessionId, draft] of Object.entries(live)) {
    const pending = draft.attachments.filter((item) =>
      item.id.startsWith("pending_"),
    );
    const saved = stored[sessionId];
    for (const attachment of draft.attachments) {
      if (
        !attachment.id.startsWith("pending_") &&
        attachment.previewUrl.startsWith("blob:") &&
        !saved?.attachments.some((item) => item.id === attachment.id)
      )
        URL.revokeObjectURL(attachment.previewUrl);
    }
    if (!saved && !pending.length) continue;
    next[sessionId] = {
      text: saved?.text ?? "",
      attachments: [
        ...(saved?.attachments ?? []).map((item) => ({
          ...item,
          previewUrl:
            draft.attachments.find((existing) => existing.id === item.id)
              ?.previewUrl ?? item.previewUrl,
        })),
        ...pending,
      ],
    };
  }
  return next;
}

export function useSessionDrafts(
  sessionId: string | undefined,
  onPersistenceError: () => void,
) {
  const [drafts, setDrafts] = useState(() =>
    readSessionDrafts(window.localStorage),
  );
  const draftsRef = useRef(drafts);
  const errorRef = useRef(onPersistenceError);
  errorRef.current = onPersistenceError;
  const key = sessionId ?? "unassigned";
  const draft = drafts[key] ?? EMPTY_DRAFT;
  const updateForSession = useCallback(
    (
      targetKey: string,
      patch: (current: SessionDraft) => Partial<SessionDraft>,
    ) => {
      // Another session window may have saved a different draft since our render.
      const current = restoreDraftPreviews(
        readSessionDrafts(window.localStorage),
        draftsRef.current,
      );
      const previous = current[targetKey] ?? EMPTY_DRAFT;
      const changed = patch(previous);
      const next = updateSessionDraft(current, targetKey, changed);
      draftsRef.current = next;
      const persisted = writeSessionDraftPatch(
        window.localStorage,
        targetKey,
        changed,
        previous,
      );
      if (!persisted) errorRef.current();
      setDrafts(next);
      return persisted;
    },
    [],
  );
  const update = useCallback(
    (patch: (current: SessionDraft) => Partial<SessionDraft>) =>
      updateForSession(key, patch),
    [key, updateForSession],
  );
  const setSessionInput = useCallback(
    (targetSessionId: string, text: string) => {
      if (!updateForSession(targetSessionId, () => ({ text })))
        throw new Error("Could not persist the target session draft");
    },
    [updateForSession],
  );
  const setInput = useCallback(
    (value: string | ((current: string) => string)) => {
      update((current) => ({
        text: typeof value === "function" ? value(current.text) : value,
      }));
    },
    [key, update],
  );
  const setAttachedFiles = useCallback(
    (
      value:
        | ComposerAttachment[]
        | ((current: ComposerAttachment[]) => ComposerAttachment[]),
    ) => {
      update((current) => ({
        attachments:
          typeof value === "function" ? value(current.attachments) : value,
      }));
    },
    [key, update],
  );
  const acceptSubmission = useCallback(
    (submission: {
      sessionId: string;
      prompt: string;
      attachmentIds: string[];
      clearInput: boolean;
    }) => {
      const current = restoreDraftPreviews(
        readSessionDrafts(window.localStorage),
        draftsRef.current,
      );
      const draft = current[submission.sessionId] ?? EMPTY_DRAFT;
      for (const attachment of draft.attachments)
        if (submission.attachmentIds.includes(attachment.id))
          URL.revokeObjectURL(attachment.previewUrl);
      const changed: Partial<SessionDraft> = {};
      if (submission.clearInput && draft.text.trim() === submission.prompt)
        changed.text = "";
      if (
        draft.attachments.some((item) =>
          submission.attachmentIds.includes(item.id),
        )
      )
        changed.attachments = draft.attachments.filter(
          (item) => !submission.attachmentIds.includes(item.id),
        );
      const next = updateSessionDraft(current, submission.sessionId, changed);
      draftsRef.current = next;
      if (
        !writeSessionDraftPatch(
          window.localStorage,
          submission.sessionId,
          changed,
          draft,
        )
      )
        throw new Error("Could not persist the accepted draft state");
      setDrafts(next);
    },
    [],
  );
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (
        event.key !== STORAGE_KEY &&
        !event.key?.startsWith(DRAFT_PREFIX) &&
        event.key !== null
      )
        return;
      const next = restoreDraftPreviews(
        readSessionDrafts(window.localStorage),
        draftsRef.current,
      );
      draftsRef.current = next;
      setDrafts(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const missingAttachments = draft.attachments
    .filter((item) => !item.previewUrl)
    .map((item) => item.id)
    .join("|");
  useEffect(() => {
    if (!sessionId || !missingAttachments) return;
    let cancelled = false;
    const ids = missingAttachments.split("|");
    void Promise.all(
      ids.map(async (id) => {
        try {
          const image = (await window.tsunami.request("readAttachmentImage", {
            attachmentId: id,
            sessionId,
          })) as { data: string; mimeType: string };
          return {
            id,
            previewUrl: `data:${image.mimeType};base64,${image.data}`,
          };
        } catch {
          return { id, previewUrl: undefined };
        }
      }),
    ).then((images) => {
      if (cancelled) return;
      setAttachedFiles((current) =>
        current.flatMap((item) => {
          const restored = images.find((image) => image.id === item.id);
          if (!restored) return [item];
          return restored.previewUrl
            ? [{ ...item, previewUrl: restored.previewUrl }]
            : [];
        }),
      );
      if (images.some((image) => !image.previewUrl)) errorRef.current();
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId, missingAttachments, setAttachedFiles]);
  return {
    input: draft.text,
    setInput,
    setSessionInput,
    attachedFiles: draft.attachments,
    setAttachedFiles,
    acceptSubmission,
  };
}
