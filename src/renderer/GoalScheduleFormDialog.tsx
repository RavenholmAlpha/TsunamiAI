import { useId, useRef, useState } from "react";
import { useModalDialog } from "./ui/index.js";

export interface GoalScheduleDialogField {
  name: string;
  label: string;
  value?: string;
  multiline?: boolean;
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
  const close = () => {
    if (!saving.current) onClose();
  };
  const dialogRef = useModalDialog<HTMLDivElement>(close);
  const valid = fields.every((field) => values[field.name]?.trim());
  const save = async () => {
    if (saving.current || !valid) return;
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
              {field.multiline ? (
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
          {error && <p role="alert">{error}</p>}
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
              disabled={busy || !valid}
            >
              {title}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
