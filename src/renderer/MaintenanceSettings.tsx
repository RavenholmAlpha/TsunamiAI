import { useCallback, useEffect, useState } from "react";
import type { Language } from "../shared/contracts";
import { StatusBadge, useConfirm } from "./ui/index.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

type MaintenanceMethod =
  | "updateStatus"
  | "checkUpdate"
  | "downloadUpdate"
  | "backupData"
  | "prepareUpdate"
  | "clearUpdate"
  | "exportDiagnostics";

interface UpdateState {
  phase: string;
  currentVersion: string;
  targetVersion?: string;
  error?: string;
}

/** Maps the Host update phase onto the shared status tones. */
function phaseStatus(
  phase: string,
): "idle" | "running" | "waiting" | "success" | "error" {
  if (phase === "ready") return "success";
  if (phase === "error") return "error";
  if (phase === "available") return "waiting";
  if (phase === "downloading" || phase === "preparing") return "running";
  return "idle";
}

const PHASE_LABELS: Record<string, { zh: string; en: string }> = {
  idle: { zh: "空闲", en: "Idle" },
  checking: { zh: "正在检查更新", en: "Checking" },
  available: { zh: "发现新版本", en: "Update available" },
  downloading: { zh: "正在下载", en: "Downloading" },
  preparing: { zh: "正在准备安装", en: "Preparing" },
  ready: { zh: "可安装", en: "Ready to install" },
  error: { zh: "更新出错", en: "Update failed" },
};

/** Update check/download/prepare and redacted diagnostics export. */
export function MaintenanceSettings({
  language,
  request,
}: {
  language: Language;
  request: (
    method: MaintenanceMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  const zh = language === "zh-CN";
  const [state, setState] = useState<UpdateState>();
  const [manifestUrl, setManifestUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { confirm, dialog } = useConfirm();

  const run = useCallback(
    async (method: MaintenanceMethod, params?: Record<string, unknown>) => {
      setBusy(true);
      setError(undefined);
      setNotice(undefined);
      try {
        const value = await request(method, params);
        if (
          method !== "exportDiagnostics" &&
          value &&
          typeof value === "object"
        )
          setState(value as UpdateState);
        return value;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [request],
  );

  useEffect(() => {
    void run("updateStatus");
  }, [run]);

  const exportDiagnostics = async () => {
    const value = await run("exportDiagnostics");
    if (value === undefined) return;
    const blob = new Blob([JSON.stringify(value, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tsunami-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice(
      zh ? "诊断信息已导出（已脱敏）" : "Diagnostics exported (redacted)",
    );
  };

  const clearPending = async () => {
    const confirmed = await confirm({
      title: zh ? "清除待安装的更新？" : "Clear the pending update?",
      description: zh
        ? "已下载的安装包会被删除，之后需要重新下载才能安装。"
        : "The downloaded package is deleted and has to be downloaded again.",
      confirmLabel: zh ? "清除" : "Clear",
      cancelLabel: zh ? "取消" : "Cancel",
      danger: true,
    });
    if (confirmed) await run("clearUpdate");
  };

  const phase = state?.phase ?? "idle";
  const phaseLabel = PHASE_LABELS[phase]?.[zh ? "zh" : "en"] ?? phase;
  return (
    <section
      className="settings-card maintenance-settings"
      aria-label={zh ? "更新与诊断" : "Updates & diagnostics"}
    >
      {dialog}
      <div className="settings-card-head">
        <h3>{zh ? "更新与诊断" : "Updates & diagnostics"}</h3>
        <StatusBadge status={phaseStatus(phase)} label={phaseLabel} />
      </div>
      <p className="settings-card-subhead">
        {zh
          ? "检查并安装应用更新；诊断包会先脱敏再导出。"
          : "Check for and install app updates. Diagnostics are redacted before export."}
      </p>
      <dl className="maintenance-facts">
        <div className="maintenance-fact">
          <dt>{zh ? "当前版本" : "Current version"}</dt>
          <dd>{state?.currentVersion ?? "—"}</dd>
        </div>
        {state?.targetVersion ? (
          <div className="maintenance-fact">
            <dt>{zh ? "可用版本" : "Available version"}</dt>
            <dd>{state.targetVersion}</dd>
          </div>
        ) : null}
      </dl>
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (manifestUrl.trim())
            void run("checkUpdate", { manifestUrl: manifestUrl.trim() });
        }}
      >
        <label className="settings-field">
          {zh ? "更新清单 URL（https）" : "Update manifest URL (https)"}
          <input
            type="url"
            value={manifestUrl}
            onChange={(event) => setManifestUrl(event.target.value)}
            placeholder="https://"
          />
        </label>
        <div className="settings-action-row">
          <button
            type="submit"
            className="settings-primary-action"
            disabled={busy || !manifestUrl.trim()}
          >
            {zh ? "检查更新" : "Check for updates"}
          </button>
          <button
            type="button"
            className="settings-secondary-action"
            disabled={busy || phase !== "available"}
            onClick={() => void run("downloadUpdate")}
          >
            {zh ? "下载" : "Download"}
          </button>
          <button
            type="button"
            className="settings-secondary-action"
            disabled={busy}
            onClick={() => void run("backupData")}
          >
            {zh ? "备份数据" : "Back up data"}
          </button>
          <button
            type="button"
            className="settings-secondary-action"
            disabled={busy || phase !== "ready"}
            onClick={() => void run("prepareUpdate")}
          >
            {zh ? "准备安装" : "Prepare install"}
          </button>
        </div>
      </form>
      <div className="settings-action-row">
        <button
          type="button"
          className="settings-secondary-action"
          disabled={busy}
          onClick={() => void exportDiagnostics()}
        >
          {zh ? "导出诊断信息" : "Export diagnostics"}
        </button>
      </div>
      <div className="maintenance-danger-zone">
        <p className="maintenance-danger-hint">
          {zh
            ? "清除待安装会删除已下载的安装包，需要重新下载。"
            : "Clearing removes the downloaded package; download it again to install."}
        </p>
        <button
          type="button"
          className="settings-danger-action"
          disabled={busy}
          onClick={() => void clearPending()}
        >
          {zh ? "清除待安装" : "Clear pending"}
        </button>
      </div>
      {state?.error ? (
        <p className="maintenance-alert" role="alert">
          {state.error}
        </p>
      ) : null}
      {error ? (
        <p className="maintenance-alert" role="alert">
          {describeFailure(error, language)}
        </p>
      ) : null}
      {notice ? (
        <p className="maintenance-notice" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
