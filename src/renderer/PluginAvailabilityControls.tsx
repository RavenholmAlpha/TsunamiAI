import type { Language } from "../shared/contracts.js";

export interface PluginAvailabilityControlsProps {
  language: Language;
  enabled: boolean;
  unavailableCapabilities: readonly string[];
  enableLabel: string;
  disableLabel: string;
  onToggle: () => void;
}

export function PluginAvailabilityControls({
  language,
  enabled,
  unavailableCapabilities,
  enableLabel,
  disableLabel,
  onToggle,
}: PluginAvailabilityControlsProps) {
  const unavailable = unavailableCapabilities.length > 0;
  return (
    <>
      {unavailable && (
        <small role="status" className="plugin-capability-warning">
          {language === "zh-CN"
            ? `无法运行：当前隔离不支持 ${unavailableCapabilities.join(", ")}`
            : `Unavailable: current isolation cannot enforce ${unavailableCapabilities.join(", ")}`}
        </small>
      )}
      <button
        className="secondary-button"
        disabled={!enabled && unavailable}
        title={
          unavailable
            ? language === "zh-CN"
              ? "当前运行时无法隔离此插件所需能力"
              : "The current runtime cannot isolate this plugin's requested capabilities"
            : undefined
        }
        onClick={onToggle}
      >
        {enabled ? disableLabel : enableLabel}
      </button>
    </>
  );
}
