import type { InputHTMLAttributes, ReactNode } from "react";
import { AppIcon } from "../AppIcons";

export type SliderProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "defaultValue" | "onChange"
> & {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  label?: ReactNode;
  valueText?: ReactNode;
  /** Default value used to render a subtle marker dot and optional reset action. */
  defaultMarker?: number;
  resetLabel?: string;
  /** "stacked" puts label + value above the track; "inline" places them side by side. */
  layout?: "stacked" | "inline";
};

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  valueText,
  defaultMarker,
  resetLabel = "Reset",
  layout = "stacked",
  className = "",
  disabled,
  id,
  "aria-label": ariaLabel,
  ...props
}: SliderProps) {
  const span = Math.max(1e-6, max - min);
  const clamped = Math.min(max, Math.max(min, value));
  const pct = ((clamped - min) / span) * 100;
  const markerPct =
    defaultMarker !== undefined
      ? Math.min(100, Math.max(0, ((defaultMarker - min) / span) * 100))
      : undefined;
  const isModified =
    defaultMarker !== undefined && Math.abs(clamped - defaultMarker) > 1e-6;

  const track = (
    <div
      className="ui-slider-track-wrap"
      style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
    >
      {markerPct !== undefined && (
        <span
          className="ui-slider-default-mark"
          style={{ left: `${markerPct}%` }}
          aria-hidden="true"
        />
      )}
      <input
        {...props}
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        className="ui-slider-input ui-focus-ring"
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => {
          if (!disabled && defaultMarker !== undefined) {
            onChange(defaultMarker);
          }
        }}
      />
    </div>
  );

  if (layout === "inline") {
    return (
      <div
        className={`ui-slider ui-slider-inline${disabled ? " is-disabled" : ""} ${className}`.trim()}
      >
        {label ? <span className="ui-slider-label">{label}</span> : null}
        {track}
        <span className="ui-slider-value-group">
          {valueText !== undefined ? (
            <strong className="ui-slider-value">{valueText}</strong>
          ) : null}
          {isModified && !disabled ? (
            <button
              type="button"
              className="ui-slider-reset"
              title={resetLabel}
              aria-label={resetLabel}
              onClick={() => onChange(defaultMarker!)}
            >
              <AppIcon name="undo" size={12} />
            </button>
          ) : null}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`ui-slider ui-slider-stacked${disabled ? " is-disabled" : ""} ${className}`.trim()}
    >
      {(label || valueText !== undefined) && (
        <div className="ui-slider-head">
          {label ? <span className="ui-slider-label">{label}</span> : <span />}
          <span className="ui-slider-value-group">
            {isModified && !disabled ? (
              <button
                type="button"
                className="ui-slider-reset"
                title={resetLabel}
                aria-label={resetLabel}
                onClick={() => onChange(defaultMarker!)}
              >
                <AppIcon name="undo" size={11} />
              </button>
            ) : null}
            {valueText !== undefined ? (
              <strong className="ui-slider-value">{valueText}</strong>
            ) : null}
          </span>
        </div>
      )}
      {track}
    </div>
  );
}
