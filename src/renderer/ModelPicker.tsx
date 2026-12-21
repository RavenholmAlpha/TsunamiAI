import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Language, ProviderConfig } from "../shared/contracts";
import { AppIcon } from "./AppIcons";

type PopoverPlacement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
  origin: "top" | "bottom";
};

export function nextModelIndex(
  current: number,
  length: number,
  key: "ArrowDown" | "ArrowUp" | "Home" | "End",
): number {
  if (length < 1) return -1;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") return (current + 1 + length) % length;
  return (current - 1 + length) % length;
}

/** Grouped, searchable model picker used by the topbar and composer. */
export function ModelPicker({
  providers,
  activeId,
  language,
  label,
  onChange,
  onOpenManagement,
}: {
  providers: ProviderConfig[];
  activeId?: string;
  language: Language;
  label: string;
  onChange: (id: string) => void;
  onOpenManagement?: () => void;
}) {
  const zh = language === "zh-CN";
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const [placement, setPlacement] = useState<PopoverPlacement>();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = useMemo(
    () => providers.filter((provider) => provider.enabled),
    [providers],
  );
  const active =
    enabled.find((provider) => provider.id === activeId) ?? enabled[0];

  const close = useCallback(() => {
    setOpen(false);
    setPlacement(undefined);
  }, []);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const width = Math.min(336, window.innerWidth - margin * 2);
    const below = window.innerHeight - rect.bottom - margin - gap;
    const above = rect.top - margin - gap;
    const preferUp = Boolean(trigger.closest(".composer")) || below < 240;
    const openUp = preferUp
      ? above >= Math.min(220, below)
      : below < 200 && above > below;
    const alignedLeft = rect.right - width;
    const left = Math.max(
      margin,
      Math.min(alignedLeft, window.innerWidth - width - margin),
    );
    setPlacement({
      left,
      width,
      maxHeight: Math.max(180, Math.min(380, openUp ? above : below)),
      origin: openUp ? "bottom" : "top",
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
    });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  // The popover is hidden until it is placed, and a hidden field takes no focus.
  const placed = placement !== undefined;
  useEffect(() => {
    if (placed) searchRef.current?.focus();
  }, [placed]);

  useEffect(() => {
    if (!open) {
      composingRef.current = false;
      return;
    }
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        close();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        close();
        triggerRef.current?.focus();
      }
    };
    const onScroll = (event: Event) => {
      if (!popoverRef.current?.contains(event.target as Node)) place();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open, close, place]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? enabled.filter((provider) =>
          (provider.name + " " + provider.modelId + " " + provider.protocol)
            .toLowerCase()
            .includes(q),
        )
      : enabled;
  }, [enabled, query]);

  const groups = useMemo(() => {
    const byProtocol = new Map<string, ProviderConfig[]>();
    for (const provider of filtered) {
      const list = byProtocol.get(provider.protocol) ?? [];
      list.push(provider);
      byProtocol.set(provider.protocol, list);
    }
    return [...byProtocol.entries()];
  }, [filtered]);

  useEffect(() => {
    if (!open) return;
    const id = filtered[highlighted]?.id;
    if (id) optionRefs.current.get(id)?.scrollIntoView({ block: "nearest" });
  }, [filtered, highlighted, open]);

  const choose = (id: string) => {
    onChange(id);
    close();
    setQuery("");
    setHighlighted(0);
  };

  const handleKey = (event: React.KeyboardEvent) => {
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      event.preventDefault();
      setHighlighted((current) =>
        nextModelIndex(
          current,
          filtered.length,
          event.key as "ArrowDown" | "ArrowUp" | "Home" | "End",
        ),
      );
      return;
    }
    if (
      event.key === "Enter" &&
      !composingRef.current &&
      !event.nativeEvent.isComposing &&
      event.nativeEvent.keyCode !== 229 &&
      filtered[highlighted]
    ) {
      event.preventDefault();
      choose(filtered[highlighted].id);
    }
  };

  const popover = open ? (
    <div
      ref={popoverRef}
      className="model-picker-popover model-picker-portal"
      data-origin={placement?.origin ?? "top"}
      style={{
        left: placement?.left ?? 0,
        right: "auto",
        top: placement?.top !== undefined ? placement.top : "auto",
        bottom: placement?.bottom !== undefined ? placement.bottom : "auto",
        width: placement?.width ?? 320,
        maxHeight: placement?.maxHeight ?? 360,
        visibility: placement ? "visible" : "hidden",
      }}
      onKeyDown={handleKey}
    >
      <div className="model-picker-search">
        <AppIcon name="search" size={13} />
        <input
          ref={searchRef}
          type="search"
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlighted(0);
          }}
          placeholder={zh ? "搜索模型…" : "Search models…"}
          aria-label={zh ? "搜索模型" : "Search models"}
          role="combobox"
          aria-expanded={open}
          aria-controls="model-picker-options"
          aria-activedescendant={
            filtered[highlighted]
              ? `model-option-${filtered[highlighted].id}`
              : undefined
          }
        />
      </div>
      <div
        className="model-picker-list"
        id="model-picker-options"
        role="listbox"
        aria-label={label}
      >
        {groups.length === 0 && (
          <p className="model-picker-empty">
            {enabled.length === 0
              ? zh
                ? "尚未配置可用模型"
                : "No enabled models configured yet"
              : zh
                ? "没有匹配的模型"
                : "No matching models"}
          </p>
        )}
        {groups.map(([protocol, items]) => (
          <div key={protocol} className="model-picker-group">
            <div className="model-picker-group-label">{protocol}</div>
            {items.map((provider) => {
              const isSelected = provider.id === active?.id;
              const isHighlighted = filtered[highlighted]?.id === provider.id;
              return (
                <button
                  key={provider.id}
                  type="button"
                  role="option"
                  id={`model-option-${provider.id}`}
                  aria-selected={isSelected}
                  className={
                    "model-picker-option" +
                    (isSelected ? " selected" : "") +
                    (isHighlighted ? " highlighted" : "")
                  }
                  ref={(node) => {
                    if (node) optionRefs.current.set(provider.id, node);
                    else optionRefs.current.delete(provider.id);
                  }}
                  tabIndex={isHighlighted ? 0 : -1}
                  onMouseEnter={() =>
                    setHighlighted(
                      filtered.findIndex((item) => item.id === provider.id),
                    )
                  }
                  onClick={() => choose(provider.id)}
                >
                  <div className="model-picker-option-row">
                    <span className="model-picker-option-name">
                      {provider.name}
                    </span>
                    {isSelected && (
                      <span
                        className="model-picker-option-check"
                        aria-hidden="true"
                      >
                        <AppIcon name="check" size={13} />
                      </span>
                    )}
                  </div>
                  <span className="model-picker-option-model">
                    {provider.modelId}
                  </span>
                  <span className="model-picker-option-meta">
                    {provider.contextWindow && (
                      <span>{Math.round(provider.contextWindow / 1000)}k</span>
                    )}
                    {provider.capabilities.images && (
                      <span>{zh ? "图像" : "Images"}</span>
                    )}
                    {provider.capabilities.tools && (
                      <span>{zh ? "工具" : "Tools"}</span>
                    )}
                    {provider.capabilities.reasoning && (
                      <span>{zh ? "推理" : "Reasoning"}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {onOpenManagement && (
        <button
          type="button"
          className="model-picker-manage"
          onClick={() => {
            close();
            onOpenManagement();
          }}
        >
          <AppIcon name="settings" size={13} />
          <span>{zh ? "管理模型" : "Manage models"}</span>
        </button>
      )}
    </div>
  ) : null;

  return (
    <div
      className={`model-picker${active ? "" : " is-empty"}`}
      ref={rootRef}
      onKeyDownCapture={(event) => {
        if (!open || event.key !== "Escape" || event.defaultPrevented) return;
        // Consume Escape before an enclosing dialog's native bubble listener.
        event.preventDefault();
        event.stopPropagation();
        close();
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="model-picker-trigger"
        data-open={open ? "true" : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => {
          if (open) {
            close();
          } else {
            setOpen(true);
            setHighlighted(
              Math.max(
                0,
                enabled.findIndex((provider) => provider.id === active?.id),
              ),
            );
          }
        }}
      >
        <span
          className="model-picker-dot"
          data-active={active ? "true" : "false"}
          aria-hidden="true"
        />
        <span
          className="model-picker-model"
          title={active ? `${active.name} · ${active.modelId}` : undefined}
        >
          {active
            ? active.modelId.includes("/")
              ? active.modelId.split("/").pop()
              : active.modelId
            : zh
              ? "选择模型"
              : "Select model"}
        </span>
        {active && (
          <span className="model-picker-name" title={active.name}>
            {active.name}
          </span>
        )}
        <span className="model-picker-caret" aria-hidden="true">
          <AppIcon name="chevronDown" size={13} />
        </span>
      </button>
      {popover &&
        (typeof document !== "undefined"
          ? createPortal(popover, document.body)
          : popover)}
    </div>
  );
}
