import type { ButtonHTMLAttributes, ReactNode } from "react";

export type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "role"
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  size?: "sm" | "md";
  /** Position of the optional label relative to the switch track. */
  labelPosition?: "start" | "end";
};

export function Switch({
  checked,
  onChange,
  label,
  size = "md",
  labelPosition = "end",
  disabled = false,
  className = "",
  onClick,
  ...props
}: SwitchProps) {
  return (
    <button
      {...props}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={`ui-switch ui-switch-${size}${checked ? " is-on" : ""}${label ? " has-label" : ""} ui-focus-ring ${className}`.trim()}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) {
          onChange(!checked);
        }
      }}
    >
      {label && labelPosition === "start" ? (
        <span className="ui-switch-label">{label}</span>
      ) : null}
      <span className="ui-switch-track" aria-hidden="true">
        <span className="ui-switch-thumb" />
      </span>
      {label && labelPosition === "end" ? (
        <span className="ui-switch-label">{label}</span>
      ) : null}
    </button>
  );
}
