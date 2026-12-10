import {
  Children,
  Fragment,
  isValidElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export type SelectOption = {
  value: string;
  label: ReactNode;
  disabled?: boolean;
};

type Placement = {
  left: number;
  minWidth: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node))
    return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** Reads `<option>` children (also inside fragments or arrays) into data. */
function collectOptions(children: ReactNode, out: SelectOption[] = []) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as {
      value?: string | number;
      disabled?: boolean;
      children?: ReactNode;
    };
    if (child.type === "option") {
      out.push({
        value: String(props.value ?? textOf(props.children)),
        label: props.children,
        disabled: props.disabled,
      });
    } else if (child.type === Fragment) {
      collectOptions(props.children, out);
    }
  });
  return out;
}

export type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  /** Either pass `options`, or `<option>` children like a native select. */
  options?: SelectOption[];
  children?: ReactNode;
  id?: string;
  /** Renders a hidden input so the value still takes part in form data. */
  name?: string;
  className?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  title?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

function stepEnabled(items: SelectOption[], from: number, dir: 1 | -1) {
  const count = items.length;
  for (let i = 1; i <= count; i++) {
    const index = (((from + dir * i) % count) + count) % count;
    if (!items[index]?.disabled) return index;
  }
  return from;
}

function edgeEnabled(items: SelectOption[], last: boolean) {
  const order = items.map((_, index) => index);
  if (last) order.reverse();
  return order.find((index) => !items[index]?.disabled) ?? -1;
}

/**
 * Themed replacement for a native `<select>`. The list is drawn by the app, so
 * it follows the theme, sits above dialogs, and flips upward near the bottom
 * edge. Focus stays on the trigger (select-only combobox pattern).
 */
export function Select({
  value,
  onChange,
  options,
  children,
  id,
  name,
  className = "",
  disabled = false,
  size = "md",
  title,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: SelectProps) {
  const items = useMemo(
    () => options ?? collectOptions(children),
    [options, children],
  );
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", timer: 0 });
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [placement, setPlacement] = useState<Placement>();
  const selectedIndex = items.findIndex((item) => item.value === value);
  const selected = selectedIndex >= 0 ? items[selectedIndex] : undefined;

  const close = useCallback(() => {
    setOpen(false);
    setPlacement(undefined);
  }, []);
  const openList = (target?: number) => {
    if (disabled || items.length === 0) return;
    setHighlighted(
      target ??
        (selectedIndex >= 0 ? selectedIndex : edgeEnabled(items, false)),
    );
    setOpen(true);
  };
  const choose = (index: number) => {
    const item = items[index];
    if (!item || item.disabled) return;
    if (item.value !== value) onChange(item.value);
    close();
  };

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const below = window.innerHeight - rect.bottom - margin - gap;
    const above = rect.top - margin - gap;
    const popup = popupRef.current;
    const width = popup?.offsetWidth ?? rect.width;
    const wanted = Math.min(280, popup?.scrollHeight ?? 280);
    const openUp = below < Math.min(wanted, 160) && above > below;
    setPlacement({
      left: Math.max(
        margin,
        Math.min(rect.left, window.innerWidth - width - margin),
      ),
      minWidth: rect.width,
      maxHeight: Math.max(96, Math.min(280, openUp ? above : below)),
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
    });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !triggerRef.current?.contains(target) &&
        !popupRef.current?.contains(target)
      )
        close();
    };
    const onScroll = (event: Event) => {
      if (!popupRef.current?.contains(event.target as Node)) place();
    };
    document.addEventListener("mousedown", onPointer);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open, close, place]);

  useEffect(() => {
    if (!open || highlighted < 0) return;
    document
      .getElementById(`${listId}-${highlighted}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, highlighted, listId]);

  useEffect(() => () => window.clearTimeout(typed.current.timer), []);

  // Native listener: the surrounding dialog closes on Escape from its own
  // native keydown listener, which runs before React's handlers do.
  useEffect(() => {
    const trigger = triggerRef.current;
    if (!open || !trigger) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    trigger.addEventListener("keydown", onEscape);
    return () => trigger.removeEventListener("keydown", onEscape);
  }, [open, close]);

  const typeahead = (character: string) => {
    window.clearTimeout(typed.current.timer);
    typed.current.text += character.toLowerCase();
    typed.current.timer = window.setTimeout(() => {
      typed.current.text = "";
    }, 600);
    const text = typed.current.text;
    const start = open ? highlighted : selectedIndex;
    for (let i = 1; i <= items.length; i++) {
      const index =
        (((start + i) % items.length) + items.length) % items.length;
      const item = items[index];
      if (
        item &&
        !item.disabled &&
        textOf(item.label).toLowerCase().startsWith(text)
      ) {
        if (open) setHighlighted(index);
        else openList(index);
        return;
      }
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openList();
        return;
      }
      setHighlighted((current) =>
        stepEnabled(items, current, key === "ArrowDown" ? 1 : -1),
      );
    } else if (key === "Home" || key === "End") {
      event.preventDefault();
      const edge = edgeEnabled(items, key === "End");
      if (open) setHighlighted(edge);
      else if (edge >= 0) choose(edge);
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      if (open) choose(highlighted);
      else openList();
    } else if (key === "Tab") {
      if (open) close();
    } else if (key.length === 1) {
      event.preventDefault();
      typeahead(key);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && highlighted >= 0 ? `${listId}-${highlighted}` : undefined
        }
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        title={title}
        data-open={open ? "true" : undefined}
        className={`ui-select ui-select-${size} ui-focus-ring ${className}`.trim()}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        // Space activates a button on keyup; keydown already handled it.
        onKeyUp={(event) => {
          if (event.key === " ") event.preventDefault();
        }}
      >
        <span className="ui-select-value">{selected?.label}</span>
        <svg
          className="ui-select-chevron"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      {open
        ? createPortal(
            <div
              ref={popupRef}
              id={listId}
              role="listbox"
              aria-label={ariaLabel}
              aria-labelledby={ariaLabelledBy}
              className="ui-select-popup"
              style={{
                left: placement?.left ?? 0,
                top: placement?.top,
                bottom: placement?.bottom,
                minWidth: placement?.minWidth,
                maxHeight: placement?.maxHeight,
                visibility: placement ? "visible" : "hidden",
              }}
              // Keep focus on the trigger while the pointer works the list.
              onMouseDown={(event) => event.preventDefault()}
            >
              {items.map((item, index) => (
                <div
                  key={item.value}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === selectedIndex}
                  aria-disabled={item.disabled || undefined}
                  data-highlighted={index === highlighted ? "true" : undefined}
                  className="ui-select-option"
                  onMouseEnter={() => {
                    if (!item.disabled) setHighlighted(index);
                  }}
                  onClick={() => choose(index)}
                >
                  <span className="ui-select-option-label">{item.label}</span>
                  {index === selectedIndex ? (
                    <svg
                      className="ui-select-check"
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  ) : null}
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
