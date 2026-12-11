import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Language } from "../shared/contracts";
import { AppIcon, type AppIconName } from "./AppIcons";

export function TaskWorkflowNav({
  language,
  pending,
  active,
  onSelect,
}: {
  language: Language;
  pending: number;
  active: string;
  onSelect: (id: string) => void;
}) {
  const zh = language === "zh-CN";
  const navRef = useRef<HTMLElement>(null);
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState({ left: 0, width: 0, ready: false });

  const items: { id: string; icon: AppIconName; label: string }[] = [
    { id: "task", icon: "chat", label: zh ? "研究对话" : "Research" },
    {
      id: "pending",
      icon: "agents",
      label:
        (zh ? "待审批" : "Pending") + (pending ? " (" + pending + ")" : ""),
    },
    { id: "changes", icon: "changes", label: zh ? "变更" : "Changes" },
    {
      id: "verification",
      icon: "runs",
      label: zh ? "验证" : "Verification",
    },
    {
      id: "delivery",
      icon: "artifacts",
      label: zh ? "工件" : "Artifacts",
    },
  ];

  const measure = useCallback(() => {
    const btn = btnRefs.current.get(active);
    if (!btn || btn.offsetWidth <= 0) {
      setPill((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    setPill((prev) =>
      prev.ready && prev.left === left && prev.width === width
        ? prev
        : { left, width, ready: true },
    );
  }, [active]);

  useLayoutEffect(() => {
    measure();
  }, [measure, pending, language]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <nav
      ref={navRef}
      className={`task-workflow${pill.ready ? " has-indicator" : ""}`}
      aria-label={zh ? "任务工作流" : "Task workflow"}
    >
      {pill.ready && (
        <span
          className="task-workflow-indicator"
          aria-hidden="true"
          style={
            {
              width: `${pill.width}px`,
              transform: `translate3d(${pill.left}px, 0, 0)`,
            } as CSSProperties
          }
        />
      )}
      {items.map((item) => (
        <button
          key={item.id}
          ref={(node) => {
            if (node) btnRefs.current.set(item.id, node);
            else btnRefs.current.delete(item.id);
          }}
          type="button"
          aria-current={active === item.id ? "page" : undefined}
          onClick={() => onSelect(item.id)}
        >
          <AppIcon name={item.icon} />
          {item.label}
        </button>
      ))}
    </nav>
  );
}
