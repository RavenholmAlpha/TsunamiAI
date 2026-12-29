import { useCallback, useEffect, useState } from "react";
import type { Language } from "../../shared/contracts.js";
import type { SciDoctorReport } from "../../shared/sci-contracts.js";
import { StatusBadge } from "../ui/index.js";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { doctorFaults, explainKernelError } from "./libraryTaskText";

type SciKernelMethod = "sciDoctor" | "setSetting";

/** Built-in Python scientific kernel diagnostics, Global KB path & auto-grounding settings. */
export function SciKernelSettings({
  language,
  projectId,
  initialPythonPath,
  initialEmbeddingProfile,
  initialGlobalKbPath,
  initialAutoGroundAllModes = true,
  request,
  onSettingsUpdated,
}: {
  language: Language;
  projectId?: string;
  initialPythonPath?: string;
  initialEmbeddingProfile?: string;
  initialGlobalKbPath?: string;
  initialAutoGroundAllModes?: boolean;
  request: (
    method: SciKernelMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  onSettingsUpdated?: () => void;
}) {
  const zh = language === "zh-CN";
  const [doctor, setDoctor] = useState<SciDoctorReport>();
  const [pythonPath, setPythonPath] = useState(initialPythonPath ?? "");
  const [embeddingProfile, setEmbeddingProfile] = useState(
    initialEmbeddingProfile ?? "",
  );
  const [globalKbPath, setGlobalKbPath] = useState(initialGlobalKbPath ?? "");
  const [autoGroundAllModes, setAutoGroundAllModes] = useState(
    initialAutoGroundAllModes,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    setPythonPath(initialPythonPath ?? "");
  }, [initialPythonPath]);

  useEffect(() => {
    setEmbeddingProfile(initialEmbeddingProfile ?? "");
  }, [initialEmbeddingProfile]);

  useEffect(() => {
    setGlobalKbPath(initialGlobalKbPath ?? "");
  }, [initialGlobalKbPath]);

  useEffect(() => {
    setAutoGroundAllModes(initialAutoGroundAllModes);
  }, [initialAutoGroundAllModes]);

  const showFailure = useCallback(
    (reason: unknown) => {
      const text = explainKernelError(
        describeFailure(reason, language),
        language,
      ).replace(/[.。]$/, "");
      setError(`${text}${language === "zh-CN" ? "。" : "."}`);
    },
    [language],
  );

  const checkDoctor = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const report = (await request(
        "sciDoctor",
        projectId ? { projectId } : {},
      )) as SciDoctorReport;
      setDoctor(report);
    } catch (reason) {
      showFailure(reason);
    } finally {
      setBusy(false);
    }
  }, [projectId, request, showFailure]);

  useEffect(() => {
    void checkDoctor();
  }, [checkDoctor]);

  const pickGlobalKbFolder = async () => {
    const picked = await window.tsunami?.pickProject?.();
    if (picked) setGlobalKbPath(picked);
  };

  const saveConfig = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await request("setSetting", {
        key: "sciPythonPath",
        value: pythonPath.trim(),
      });
      await request("setSetting", {
        key: "sciEmbeddingProfile",
        value: embeddingProfile.trim(),
      });
      await request("setSetting", {
        key: "sciGlobalKbPath",
        value: globalKbPath.trim(),
      });
      await request("setSetting", {
        key: "sciAutoGroundAllModes",
        value: autoGroundAllModes ? "1" : "0",
      });
      onSettingsUpdated?.();
      const report = (await request(
        "sciDoctor",
        projectId ? { projectId } : {},
      )) as SciDoctorReport;
      setDoctor(report);
      setNotice(
        zh
          ? "科学计算内核与全局知识库配置已保存并完成自检"
          : "Scientific kernel & Global KB settings saved and verified",
      );
    } catch (reason) {
      showFailure(reason);
    } finally {
      setBusy(false);
    }
  };

  const healthy =
    (doctor?.status === "ok" || doctor?.status === "success") &&
    doctor?.sidecarReady !== false;
  const sourceLabels: Record<string, { zh: string; en: string }> = {
    bundled: { zh: "内置科学内核", en: "Bundled kernel" },
    custom: { zh: "自定义 Python", en: "Custom Python" },
    env: { zh: "环境变量覆盖", en: "Env override" },
    "dev-venv": { zh: "开发虚拟环境", en: "Dev venv" },
    system: { zh: "系统 Python", en: "System Python" },
  };
  const sourceText = doctor?.pythonSource
    ? (sourceLabels[doctor.pythonSource]?.[zh ? "zh" : "en"] ??
      doctor.pythonSource)
    : "—";
  const versionsSummary =
    doctor?.versions && typeof doctor.versions === "object"
      ? Object.entries(doctor.versions)
          .filter(([, v]) => v && v !== "unavailable")
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")
      : "";
  const gStats = doctor?.global_kb_stats;
  const gDomainsCount = Array.isArray(gStats?.domains)
    ? gStats.domains.length
    : 0;
  const globalStatsSummary = gStats
    ? zh
      ? `${gStats.documents ?? 0} 篇文献 · ${gStats.blocks ?? 0} 知识块 · ${gStats.method_cards ?? 0} 张四元方法卡 · ${gDomainsCount} 个领域`
      : `${gStats.documents ?? 0} docs · ${gStats.blocks ?? 0} blocks · ${gStats.method_cards ?? 0} MethodCards · ${gDomainsCount} domains`
    : undefined;

  return (
    <section
      className="settings-card full-width sci-kernel-settings"
      aria-label={zh ? "科学计算与全局知识库" : "Scientific Kernel & Global KB"}
    >
      <div className="settings-card-head">
        <h3>
          {zh
            ? "科学计算内核与全局科研知识库"
            : "Scientific Kernel & Global Knowledge Base"}
        </h3>
        <StatusBadge
          status={busy ? "running" : healthy ? "success" : "error"}
          label={
            busy
              ? zh
                ? "检测中"
                : "Checking"
              : healthy
                ? zh
                  ? "就绪"
                  : "Ready"
                : zh
                  ? "异常"
                  : "Unavailable"
          }
        />
      </div>
      <p className="settings-card-subhead">
        {zh
          ? "内置 SymPy / SciPy / Matplotlib / LanceDB 持久驻留引擎；全局文献库跨所有项目共享，Agent 对话时自动调取文献与跨界方法卡辅助求解。"
          : "Built-in persistent SymPy / SciPy / Matplotlib / LanceDB engine. The Global Knowledge Base is shared across all projects and automatically grounds agent turns."}
      </p>
      <dl className="maintenance-facts sci-kernel-facts">
        <div className="maintenance-fact">
          <dt>{zh ? "内核来源" : "Runtime source"}</dt>
          <dd>{sourceText}</dd>
        </div>
        <div className="maintenance-fact">
          <dt>{zh ? "Python 可执行路径" : "Python executable"}</dt>
          <dd className="sci-mono-break">{doctor?.pythonExecutable ?? "—"}</dd>
        </div>
        {doctor?.global_kb_root ? (
          <div className="maintenance-fact">
            <dt>{zh ? "全局知识库存储路径" : "Global KB storage"}</dt>
            <dd className="sci-mono-break">{doctor.global_kb_root}</dd>
          </div>
        ) : null}
        {globalStatsSummary ? (
          <div className="maintenance-fact">
            <dt>{zh ? "全局知识库规模" : "Global KB scale"}</dt>
            <dd>{globalStatsSummary}</dd>
          </div>
        ) : null}
        {versionsSummary ? (
          <div className="maintenance-fact">
            <dt>{zh ? "核心科学包" : "Core packages"}</dt>
            <dd className="sci-mono-break">{versionsSummary}</dd>
          </div>
        ) : null}
        {doctor?.runtime_network_policy ? (
          <div className="maintenance-fact">
            <dt>{zh ? "网络隔离策略" : "Network policy"}</dt>
            <dd>{doctor.runtime_network_policy}</dd>
          </div>
        ) : null}
      </dl>
      <form className="settings-form" onSubmit={(e) => void saveConfig(e)}>
        <div className="sci-kernel-form-grid">
          <label className="settings-field">
            {zh
              ? "自定义 Python 路径（留空则使用内置内核）"
              : "Custom Python executable (blank = bundled kernel)"}
            <input
              type="text"
              value={pythonPath}
              onChange={(event) => setPythonPath(event.target.value)}
              placeholder={
                window.tsunami?.platform === "darwin"
                  ? "/opt/homebrew/bin/python3"
                  : window.tsunami?.platform === "win32"
                    ? "C:\\path\\to\\python.exe"
                    : "/usr/bin/python3"
              }
            />
          </label>
          <label className="settings-field">
            {zh
              ? "默认向量 Embedding Profile ID（可选）"
              : "Default vector embedding profile ID (optional)"}
            <input
              type="text"
              value={embeddingProfile}
              onChange={(event) => setEmbeddingProfile(event.target.value)}
              placeholder={
                zh
                  ? "如 local-bge-small 或留空"
                  : "e.g. local-bge-small or blank"
              }
            />
          </label>
          <label className="settings-field" style={{ gridColumn: "1 / -1" }}>
            {zh
              ? "自定义全局知识库目录（留空则默认存放在应用数据目录 sci-global-kb）"
              : "Custom Global Knowledge Base directory (blank = default app data sci-global-kb)"}
            <div className="sci-row">
              <input
                type="text"
                style={{ flex: 1 }}
                value={globalKbPath}
                onChange={(event) => setGlobalKbPath(event.target.value)}
                placeholder={
                  doctor?.global_kb_root ??
                  (zh
                    ? "默认应用数据目录/sci-global-kb"
                    : "Default userData/sci-global-kb")
                }
              />
              <button
                type="button"
                className="settings-secondary-action"
                disabled={busy}
                onClick={() => void pickGlobalKbFolder()}
              >
                {zh ? "选择目录" : "Browse"}
              </button>
            </div>
          </label>
        </div>
        <label className="sci-settings-toggle">
          <input
            type="checkbox"
            checked={autoGroundAllModes}
            onChange={(event) => setAutoGroundAllModes(event.target.checked)}
          />
          <span>
            {zh
              ? "全局对话自动检索知识库辅助（在 Execute / Plan / Goal / Solve 全部模式自动调取相关文献与方法卡）"
              : "Auto-retrieve Global Knowledge Base across all agent modes (Execute / Plan / Goal / Solve)"}
          </span>
        </label>
        <div className="settings-action-row">
          <button
            type="submit"
            className="settings-primary-action"
            disabled={busy}
          >
            {zh ? "保存并重连内核" : "Save & reconnect kernel"}
          </button>
          <button
            type="button"
            className="settings-secondary-action"
            disabled={busy}
            onClick={() => void checkDoctor()}
          >
            {zh ? "重新自检" : "Re-run doctor"}
          </button>
        </div>
      </form>
      {doctorFaults(doctor, language).map((fault) => (
        <p key={fault} className="maintenance-alert" role="alert">
          {fault}
        </p>
      ))}
      {error ? (
        <p className="maintenance-alert" role="alert">
          {error}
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
