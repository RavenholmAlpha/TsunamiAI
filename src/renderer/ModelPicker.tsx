import { useEffect, useMemo, useRef, useState } from "react";
import type { Language, ProviderConfig } from "../shared/contracts";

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

/** Grouped, searchable model picker used by the composer. */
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
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const composingRef = useRef(false);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = useMemo(
    () => providers.filter((provider) => provider.enabled),
    [providers],
  );
  const active =
    enabled.find((provider) => provider.id === activeId) ?? enabled[0];

  useEffect(() => {
    if (!open) {
      composingRef.current = false;
      return;
    }
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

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
    setOpen(false);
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

  return (
    <div
      className="model-picker"
      ref={rootRef}
      onKeyDownCapture={(event) => {
        if (!open || event.key !== "Escape" || event.defaultPrevented) return;
        // Consume Escape before an enclosing dialog's native bubble listener.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="model-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => {
          setOpen((value) => !value);
          setHighlighted(
            Math.max(
              0,
              enabled.findIndex((provider) => provider.id === active?.id),
            ),
          );
        }}
      >
        <span className="model-picker-name">{active?.name ?? label}</span>
        <span className="model-picker-model">
          {active?.modelId ?? (zh ? "配置模型" : "Configure")}
        </span>
        <span className="model-picker-caret" aria-hidden="true">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open && (
        <div className="model-picker-popover" onKeyDown={handleKey}>
          <input
            type="search"
            autoFocus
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
            placeholder={zh ? "搜索模型" : "Search models"}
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
          <div
            className="model-picker-list"
            id="model-picker-options"
            role="listbox"
            aria-label={label}
          >
            {groups.length === 0 && (
              <p className="model-picker-empty">
                {zh ? "没有匹配的模型" : "No matching models"}
              </p>
            )}
            {groups.map(([protocol, items]) => (
              <div key={protocol} className="model-picker-group">
                <div className="model-picker-group-label">{protocol}</div>
                {items.map((provider) => (
                  <button
                    key={provider.id}
                    type="button"
                    role="option"
                    id={`model-option-${provider.id}`}
                    aria-selected={provider.id === active?.id}
                    className={
                      "model-picker-option" +
                      (provider.id === active?.id ? " selected" : "") +
                      (filtered[highlighted]?.id === provider.id
                        ? " highlighted"
                        : "")
                    }
                    ref={(node) => {
                      if (node) optionRefs.current.set(provider.id, node);
                      else optionRefs.current.delete(provider.id);
                    }}
                    tabIndex={
                      filtered[highlighted]?.id === provider.id ? 0 : -1
                    }
                    onMouseEnter={() =>
                      setHighlighted(
                        filtered.findIndex((item) => item.id === provider.id),
                      )
                    }
                    onClick={() => choose(provider.id)}
                  >
                    <span className="model-picker-option-name">
                      {provider.name}
                    </span>
                    <span className="model-picker-option-model">
                      {provider.modelId}
                    </span>
                    <span className="model-picker-option-meta">
                      {provider.contextWindow && (
                        <span>
                          {Math.round(provider.contextWindow / 1000)}k
                        </span>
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
                ))}
              </div>
            ))}
          </div>
          {onOpenManagement && (
            <button
              type="button"
              className="model-picker-manage"
              onClick={() => {
                setOpen(false);
                onOpenManagement();
              }}
            >
              {zh ? "管理模型" : "Manage models"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
