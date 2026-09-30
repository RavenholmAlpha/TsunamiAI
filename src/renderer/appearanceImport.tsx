import { useRef, useState } from "react";
import type { AppearanceLanguage } from "./AppearanceSettings.js";
import { useModalDialog } from "./ui/primitives.js";

export function AppearanceThemeImportDialog({
  language = "zh-CN",
  onClose,
  onImport,
}: {
  language?: AppearanceLanguage;
  onClose: () => void;
  onImport: (json: string) => void | Promise<void>;
}) {
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const dialogRef = useModalDialog<HTMLDivElement>(() => {
    if (!busy.current) onClose();
  });
  const english = language === "en-US";
  const importTheme = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    dialogRef.current?.focus();
    try {
      await onImport(json);
      onClose();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError(
        `${english ? "Import failed" : "\u5bfc\u5165\u5931\u8d25"}: ${detail}`,
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="appearance-import-title"
        aria-describedby="appearance-import-hint"
        aria-busy={saving}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2 id="appearance-import-title">
            {english ? "Import theme" : "\u5bfc\u5165\u4e3b\u9898"}
          </h2>
          <button
            type="button"
            className="modal-close"
            aria-label={english ? "Close" : "\u5173\u95ed"}
            disabled={saving}
            onClick={onClose}
          >
            <span aria-hidden="true">x</span>
          </button>
        </div>
        <p id="appearance-import-hint">
          {english
            ? "Paste a JSON config or { theme, config }. Fix any errors here, then import again."
            : "\u7c98\u8d34 JSON \u914d\u7f6e\u6216 { theme, config }\u3002\u53ef\u5728\u6b64\u4fee\u6b63\u9519\u8bef\u540e\u91cd\u65b0\u5bfc\u5165\u3002"}
        </p>
        <label htmlFor="appearance-import-json">JSON</label>
        <textarea
          id="appearance-import-json"
          value={json}
          onChange={(event) => setJson(event.target.value)}
          rows={12}
          spellCheck={false}
          disabled={saving}
          aria-invalid={error !== null}
          aria-describedby={
            error ? "appearance-import-error" : "appearance-import-hint"
          }
          style={{ fontFamily: "var(--font-code, monospace)" }}
        />
        {error && (
          <p
            id="appearance-import-error"
            role="alert"
            style={{ color: "var(--danger)" }}
          >
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={saving}
            onClick={onClose}
          >
            {english ? "Cancel" : "\u53d6\u6d88"}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={saving || !json.trim()}
            onClick={() => void importTheme()}
          >
            {saving
              ? english
                ? "Importing..."
                : "\u6b63\u5728\u5bfc\u5165..."
              : english
                ? "Import theme"
                : "\u5bfc\u5165\u4e3b\u9898"}
          </button>
        </div>
      </div>
    </div>
  );
}
