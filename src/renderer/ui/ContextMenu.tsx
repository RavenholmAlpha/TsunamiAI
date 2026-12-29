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
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [flipSub, setFlipSub] = useState(false);
  const [active, setActive] = useState(-1);
  const [openSub, setOpenSub] = useState<number | null>(null);
  const [subActive, setSubActive] = useState(-1);

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      const prev = previousFocusRef.current;
      if (prev?.isConnected) {
        prev.focus();
      }
    };
  }, []);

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

  const openSubmenuAt = (index: number, selectFirst = false) => {
    setOpenSub(index);
    if (!selectFirst) {
      setSubActive(-1);
      return;
    }
    const entry = items[index];
    if (entry && isAction(entry) && entry.submenu) {
      const firstIndex = entry.submenu.findIndex(
        (subItem) => isAction(subItem) && !subItem.disabled,
      );
      setSubActive(firstIndex);
    } else {
      setSubActive(-1);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const actions = items
      .map((item, index) => ({ item, index }))
      .filter(
        (entry): entry is { item: ActionItem; index: number } =>
          isAction(entry.item) && !entry.item.disabled,
      );
    const openSubOwner = openSub !== null ? items[openSub] : undefined;
    const subItems =
      openSubOwner && isAction(openSubOwner) ? openSubOwner.submenu : undefined;
    const subActions = (subItems ?? [])
      .map((item, index) => ({ item, index }))
      .filter(
        (entry): entry is { item: ActionItem; index: number } =>
          isAction(entry.item) && !entry.item.disabled,
      );

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (openSub !== null) {
        setOpenSub(null);
        setSubActive(-1);
      } else {
        onClose();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      if (openSub !== null && subActions.length > 0) {
        const at = subActions.findIndex((entry) => entry.index === subActive);
        const nextIndex =
          at < 0
            ? step > 0
              ? 0
              : subActions.length - 1
            : (at + step + subActions.length) % subActions.length;
        const next = subActions[nextIndex];
        if (next) setSubActive(next.index);
        return;
      }
      if (actions.length === 0) return;
      const at = actions.findIndex((entry) => entry.index === active);
      const next =
        actions[
          at < 0
            ? step > 0
              ? 0
              : actions.length - 1
            : (at + step + actions.length) % actions.length
        ];
      if (next) setActive(next.index);
      setOpenSub(null);
      setSubActive(-1);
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
      openSubmenuAt(active, true);
      return;
    }
    if (e.key === "ArrowLeft" && openSub !== null) {
      e.preventDefault();
      setOpenSub(null);
      setSubActive(-1);
      return;
    }
    if (e.key === "Enter") {
      if (openSub !== null && subItems && subActive >= 0) {
        const currentSub = subItems[subActive];
        if (currentSub && isAction(currentSub)) {
          e.preventDefault();
          run(currentSub);
          return;
        }
      }
      if (current && isAction(current)) {
        e.preventDefault();
        if (current.submenu) openSubmenuAt(active, true);
        else run(current);
        return;
      }
    }
    // Shortcuts: search the open submenu first, then the top level.
    const key = e.key.toUpperCase();
    const pools: ContextMenuItem[][] = [...(subItems ? [subItems] : []), items];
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
        subActive={subActive}
        flipSub={flipSub}
        onHover={(index, hasSub) => {
          setActive(index);
          setOpenSub(hasSub ? index : null);
          setSubActive(-1);
        }}
        onHoverSub={setSubActive}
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
  subActive,
  flipSub,
  onHover,
  onHoverSub,
  onRun,
}: {
  items: ContextMenuItem[];
  active: number;
  openSub: number | null;
  subActive: number;
  flipSub: boolean;
  onHover: (index: number, hasSub: boolean) => void;
  onHoverSub: (index: number) => void;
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
                      className={`ctx-item${subItem.danger ? " danger" : ""}${subActive === subIndex ? " active" : ""}`}
                      onMouseEnter={() => onHoverSub(subIndex)}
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
