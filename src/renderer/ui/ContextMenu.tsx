import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../AppIcons";

export type ContextMenuItem =
  | { type: "separator" }
  | {
      type?: "item";
      label: string;
      /** Single-key accelerator shown on the right and handled while open. */
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect?: () => void;
      submenu?: ContextMenuItem[];
    };

type ActionItem = Exclude<ContextMenuItem, { type: "separator" }>;

const isAction = (item: ContextMenuItem): item is ActionItem =>
  item.type !== "separator";

/**
 * Floating context menu with one level of submenus, single-key shortcuts,
 * arrow-key navigation and viewport clamping. Closes on outside click,
 * Escape, blur, scroll or resize.
 */
export function ContextMenu({
  x,
  y,
  items,
  onClose,
  label,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [flipSub, setFlipSub] = useState(false);
  const [active, setActive] = useState(-1);
  const [openSub, setOpenSub] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const clampedLeft = Math.max(
      8,
      Math.min(x, window.innerWidth - r.width - 8),
    );
    const clampedTop = Math.max(
      8,
      Math.min(y, window.innerHeight - r.height - 8),
    );
    setPos({ left: clampedLeft, top: clampedTop });
    setFlipSub(clampedLeft + r.width + 196 > window.innerWidth);
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const close = () => onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", close, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", close);
    };
  }, [onClose]);

  const run = (item: ActionItem) => {
    if (item.disabled || !item.onSelect) return;
    onClose();
    item.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const actions = items
      .map((item, index) => ({ item, index }))
      .filter(
        (entry): entry is { item: ActionItem; index: number } =>
          isAction(entry.item) && !entry.item.disabled,
      );
    if (e.key === "Escape") {
      e.preventDefault();
      if (openSub !== null) setOpenSub(null);
      else onClose();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const at = actions.findIndex((entry) => entry.index === active);
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = actions[(at + step + actions.length) % actions.length];
      if (next) setActive(next.index);
      setOpenSub(null);
      return;
    }
    const current = items[active];
    if (
      e.key === "ArrowRight" &&
      current &&
      isAction(current) &&
      current.submenu
    ) {
      e.preventDefault();
      setOpenSub(active);
      return;
    }
    if (e.key === "ArrowLeft") {
      setOpenSub(null);
      return;
    }
    if (e.key === "Enter" && current && isAction(current)) {
      e.preventDefault();
      if (current.submenu) setOpenSub(active);
      else run(current);
      return;
    }
    // Shortcuts: search the open submenu first, then the top level.
    const key = e.key.toUpperCase();
    const sub = openSub !== null ? items[openSub] : undefined;
    const pools: ContextMenuItem[][] = [
      ...(sub && isAction(sub) && sub.submenu ? [sub.submenu] : []),
      items,
    ];
    for (const pool of pools) {
      const hit = pool.find(
        (item): item is ActionItem =>
          isAction(item) &&
          !item.disabled &&
          item.shortcut?.toUpperCase() === key,
      );
      if (hit) {
        e.preventDefault();
        run(hit);
        return;
      }
    }
  };

  const menu = (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList
        items={items}
        active={active}
        openSub={openSub}
        flipSub={flipSub}
        onHover={(index, hasSub) => {
          setActive(index);
          setOpenSub(hasSub ? index : null);
        }}
        onRun={run}
      />
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(menu, document.body)
    : menu;
}

function MenuList({
  items,
  active,
  openSub,
  flipSub,
  onHover,
  onRun,
}: {
  items: ContextMenuItem[];
  active: number;
  openSub: number | null;
  flipSub: boolean;
  onHover: (index: number, hasSub: boolean) => void;
  onRun: (item: ActionItem) => void;
}) {
  return (
    <>
      {items.map((item, index) => {
        if (!isAction(item))
          return (
            <div key={`sep-${index}`} className="ctx-sep" role="separator" />
          );
        const hasSub = Boolean(item.submenu?.length);
        return (
          <div key={item.label} className="ctx-item-wrap">
            <button
              type="button"
              role="menuitem"
              aria-haspopup={hasSub ? "menu" : undefined}
              aria-expanded={hasSub ? openSub === index : undefined}
              disabled={item.disabled}
              className={`ctx-item${item.danger ? " danger" : ""}${active === index ? " active" : ""}`}
              onMouseEnter={() => onHover(index, hasSub)}
              onClick={() => (hasSub ? onHover(index, true) : onRun(item))}
            >
              <span className="ctx-label">{item.label}</span>
              {hasSub ? (
                <span className="ctx-chevron" aria-hidden="true">
                  <AppIcon name="chevronRight" size={13} />
                </span>
              ) : item.shortcut ? (
                <kbd className="ctx-kbd">{item.shortcut}</kbd>
              ) : null}
            </button>
            {hasSub && openSub === index && item.submenu && (
              <div
                className={`ctx-menu ctx-submenu${flipSub ? " flip-left" : ""}`}
                role="menu"
              >
                {item.submenu.map((subItem, subIndex) =>
                  isAction(subItem) ? (
                    <button
                      key={subItem.label}
                      type="button"
                      role="menuitem"
                      disabled={subItem.disabled}
                      className={`ctx-item${subItem.danger ? " danger" : ""}`}
                      onClick={() => onRun(subItem)}
                    >
                      <span className="ctx-label">{subItem.label}</span>
                      {subItem.shortcut && (
                        <kbd className="ctx-kbd">{subItem.shortcut}</kbd>
                      )}
                    </button>
                  ) : (
                    <div
                      key={`sub-sep-${subIndex}`}
                      className="ctx-sep"
                      role="separator"
                    />
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
