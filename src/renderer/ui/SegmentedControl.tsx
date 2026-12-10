import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type SegmentedOption<T extends string = string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
};

export type SegmentedControlProps<T extends string = string> = {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  className?: string;
  role?: "group" | "tablist" | "radiogroup";
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

type IndicatorRect = {
  left: number;
  width: number;
  ready: boolean;
};

/**
 * Segmented control with a spring-animated sliding active pill.
 * Uses ResizeObserver + layout measurement so switching items glides smoothly
 * without causing layout shift.
 */
export function SegmentedControl<T extends string = string>({
  value,
  options,
  onChange,
  size = "md",
  className = "",
  role = "group",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: SegmentedControlProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<T, HTMLButtonElement>());
  const [indicator, setIndicator] = useState<IndicatorRect>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const active = itemRefs.current.get(value);
    if (!active) {
      setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = active.offsetLeft;
    const width = active.offsetWidth;
    if (width <= 0) return;
    setIndicator((prev) =>
      prev.ready && prev.left === left && prev.width === width
        ? prev
        : { left, width, ready: true },
    );
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options.length]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [measure]);

  const itemRole =
    role === "tablist" ? "tab" : role === "radiogroup" ? "radio" : undefined;

  return (
    <div
      ref={rootRef}
      role={role}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={`ui-segmented ui-segmented-${size} ${className}`.trim()}
    >
      {indicator.ready && (
        <span
          className="ui-segmented-indicator"
          aria-hidden="true"
          style={
            {
              width: `${indicator.width}px`,
              transform: `translate3d(${indicator.left}px, 0, 0)`,
            } as CSSProperties
          }
        />
      )}
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node) itemRefs.current.set(option.value, node);
              else itemRefs.current.delete(option.value);
            }}
            type="button"
            role={itemRole}
            aria-selected={role === "tablist" ? selected : undefined}
            aria-checked={role === "radiogroup" ? selected : undefined}
            aria-pressed={role === "group" ? selected : undefined}
            disabled={option.disabled}
            title={option.title}
            className={`ui-segmented-item ui-focus-ring${selected ? " selected active" : ""}`}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
