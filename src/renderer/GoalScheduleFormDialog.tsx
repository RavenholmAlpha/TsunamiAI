import { useId, useRef, useState } from "react";
import { parseHostRequestFailure } from "../shared/request-policy";
import { Select, useModalDialog } from "./ui/index.js";
import {
  TechnicalErrorDetails,
  userFacingError,
} from "./ui/TechnicalErrorDetails";

export interface GoalScheduleDialogField {
  name: string;
  label: string;
  value?: string;
  multiline?: boolean;
  type?: "number" | "text";
  options?: { value: string; label: string }[];
}

/** Scoped form behavior for goal actions and schedule edits. */
export function GoalScheduleFormDialog({
  title,
  cancelLabel,
  fields,
  onSave,
  onClose,
}: {
  title: string;
  cancelLabel: string;
  fields: GoalScheduleDialogField[];
  onSave: (values: Record<string, string>) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.value ?? ""])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const [unknownOperation, setUnknownOperation] = useState<string>();
  const close = () => {
    if (!saving.current) onClose();
  };
  const dialogRef = useModalDialog<HTMLDivElement>(close);
  const valid = fields.every((field) => values[field.name]?.trim());
  const save = async () => {
    if (saving.current || !valid || unknownOperation) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    // Disabling the submit button otherwise drops keyboard focus to the page.
    dialogRef.current?.focus();
    try {
      await onSave(
        Object.fromEntries(
          fields.map((field) => [field.name, values[field.name]!.trim()]),
        ),
      );
      onClose();
    } catch (reason) {
      const failure = parseHostRequestFailure(reason);
      if (failure?.outcome === "unknown")
        setUnknownOperation(failure.operationId ?? "unknown");
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        tabIndex={-1}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="modal-head">
            <h2 id={titleId}>{title}</h2>
          </div>
          {fields.map((field) => (
            <label key={field.name}>
              <span id={`${titleId}-${field.name}`}>{field.label}</span>
              {field.options ? (
                <Select
                  aria-labelledby={`${titleId}-${field.name}`}
                  name={field.name}
                  value={values[field.name] ?? ""}
                  disabled={busy}
                  onChange={(next) =>
                    setValues((current) => ({
                      ...current,
                      [field.name]: next,
                    }))
                  }
                >
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              ) : field.multiline ? (
                <textarea
                  aria-labelledby={`${titleId}-${field.name}`}
                  name={field.name}
                  value={values[field.name]}
                  disabled={busy}
                  required
                  rows={4}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.name]: event.target.value,
                    }))
                  }
                />
              ) : (
                <input
                  type={field.type ?? "text"}
                  min={field.type === "number" ? 1 : undefined}
                  step={field.type === "number" ? 1 : undefined}
                  aria-labelledby={`${titleId}-${field.name}`}
                  name={field.name}
                  value={values[field.name]}
                  disabled={busy}
                  required
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.name]: event.target.value,
                    }))
                  }
                />
              )}
            </label>
          ))}
          {error && (
            <div role="alert">
              <span>
                {userFacingError(
                  error,
                  /[\u3400-\u9fff]/.test(title) ? "zh-CN" : "en-US",
                )}
              </span>
              <TechnicalErrorDetails
                value={error}
                language={/[\u3400-\u9fff]/.test(title) ? "zh-CN" : "en-US"}
              />
            </div>
          )}
          {unknownOperation && (
            <div role="status">
              {/[\u3400-\u9fff]/.test(title)
                ? "结果未知，查询确认前不会重试。"
                : "Outcome unknown. No retry until reconciled."}
              <button
                type="button"
                onClick={() => {
                  void window.tsunami
                    .request("getOperation", { operationId: unknownOperation })
                    .then((value) => {
                      const outcome = (value as { outcome: string }).outcome;
                      if (outcome === "succeeded") {
                        onClose();
                        return;
                      }
                      if (["failed", "not_started"].includes(outcome)) {
                        setUnknownOperation(undefined);
                        setError(
                          ["succeeded", "failed", "not_started"].includes(
                            outcome,
                          )
                            ? (/[\u3400-\u9fff]/.test(title)
                                ? "操作已确认未成功："
                                : "Operation confirmed not successful: ") +
                                outcome
                            : undefined,
                        );
                      } else
                        setError(
                          /[\u3400-\u9fff]/.test(title)
                            ? "操作仍在处理中，请稍后查询。"
                            : "Operation remains pending. Query again later.",
                        );
                    })
                    .catch((error) => {
                      setUnknownOperation(unknownOperation);
                      setError(
                        userFacingError(
                          error,
                          /[\u3400-\u9fff]/.test(title) ? "zh-CN" : "en-US",
                        ),
                      );
                    });
                }}
              >
                {/[\u3400-\u9fff]/.test(title)
                  ? "查询操作状态"
                  : "Query operation status"}
              </button>
            </div>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={close}
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={busy || !valid || Boolean(unknownOperation)}
            >
              {title}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
