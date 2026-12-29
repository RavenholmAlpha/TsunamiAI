import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Language, Message } from "../shared/contracts.js";

interface TickScrollbarProps {
  containerRef: RefObject<HTMLElement | null>;
  messages?: Message[];
  className?: string;
  /** Copy language; defaults to zh-CN to keep existing callers unchanged. */
  language?: Language;
}

interface UserAnchor {
  id: string;
  y: number;
  text: string;
  timeString: string;
}

export function TickScrollbar({
  containerRef,
  messages = [],
  className,
  language = "zh-CN",
}: TickScrollbarProps) {
  const zh = language === "zh-CN";
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerTargetRef = useRef<HTMLElement | null>(null);

  const [wrapperHeight, setWrapperHeight] = useState(400);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [scrollRatio, setScrollRatio] = useState(0);
  const [viewportRatio, setViewportRatio] = useState(1);
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [anchorYMap, setAnchorYMap] = useState<Record<string, number>>({});
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );

  // Track height of wrapper and container
  const updateLayoutAndScroll = useCallback(() => {
    const wrapper = wrapperRef.current;
    const container =
      containerRef.current ||
      containerTargetRef.current ||
      (wrapper?.parentElement?.querySelector(
        ".conversation-scroll",
      ) as HTMLElement | null);

    if (!container || !wrapper) return;

    const clientHeight = container.clientHeight;
    const scrollHeight = container.scrollHeight;
    const overflows = scrollHeight > clientHeight + 4;
    setIsOverflowing(overflows);

    // Compute dynamic height based on conversation content
    let computedH = clientHeight - 16;
    if (!overflows) {
      const contentEl = container.querySelector(".conversation-content");
      const contentH = contentEl
        ? contentEl.getBoundingClientRect().height
        : scrollHeight;
      computedH = Math.max(90, Math.min(clientHeight - 24, contentH - 8));
    }
    setWrapperHeight(computedH);

    // Compute scroll ratio & viewport thumb proportion
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const ratio =
      maxScroll > 0
        ? Math.min(1, Math.max(0, container.scrollTop / maxScroll))
        : 0;
    setScrollRatio(ratio);
    setViewportRatio(
      scrollHeight > 0
        ? Math.min(1, Math.max(0.08, clientHeight / scrollHeight))
        : 1,
    );
    setIsAwayFromBottom(overflows && maxScroll - container.scrollTop > 120);

    // Compute user message anchor positions
    const userMsgs = messages.filter((m) => m.role === "user");
    if (userMsgs.length > 0) {
      const paddingTop = 14;
      const paddingBottom = 14;
      const availableHeight = Math.max(
        10,
        computedH - paddingTop - paddingBottom,
      );
      const newMap: Record<string, number> = {};

      userMsgs.forEach((m) => {
        const el =
          document.getElementById(`message-${m.id}`) ||
          container.querySelector(`[data-message-id="${m.id}"]`);
        if (el) {
          const top = (el as HTMLElement).offsetTop;
          let r = 0;
          if (overflows && maxScroll > 0) {
            r = Math.min(1, Math.max(0, top / maxScroll));
          } else {
            const contentEl = container.querySelector(".conversation-content");
            const totalH = contentEl
              ? contentEl.getBoundingClientRect().height
              : scrollHeight;
            r = Math.min(1, Math.max(0, top / Math.max(1, totalH)));
          }
          newMap[m.id] = paddingTop + r * availableHeight;
        }
      });
      setAnchorYMap(newMap);
    }
  }, [containerRef, messages]);

  useEffect(() => {
    updateLayoutAndScroll();
  }, [updateLayoutAndScroll]);

  // Bind scroll and mutation observers with rAF throttling (stop polling once attached)
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    let attachedContainer: HTMLElement | null = null;
    let cleanup: (() => void) | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const bind = (target: HTMLElement) => {
      if (attachedContainer === target) return;
      if (cleanup) cleanup();
      attachedContainer = target;
      containerTargetRef.current = target;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }

      let scrollRaf = 0;
      const onScroll = () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          const maxScroll = target.scrollHeight - target.clientHeight;
          const ratio =
            maxScroll > 0
              ? Math.min(1, Math.max(0, target.scrollTop / maxScroll))
              : 0;
          setScrollRatio(ratio);
          setIsAwayFromBottom(
            maxScroll > 4 && maxScroll - target.scrollTop > 120,
          );
        });
      };

      let layoutRaf = 0;
      const scheduleLayout = () => {
        if (layoutRaf) return;
        layoutRaf = requestAnimationFrame(() => {
          layoutRaf = 0;
          updateLayoutAndScroll();
        });
      };

      target.addEventListener("scroll", onScroll, { passive: true });
      const ro = new ResizeObserver(scheduleLayout);
      ro.observe(target);
      const mo = new MutationObserver(scheduleLayout);
      mo.observe(target, { childList: true, subtree: true });

      cleanup = () => {
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        if (layoutRaf) cancelAnimationFrame(layoutRaf);
        target.removeEventListener("scroll", onScroll);
        ro.disconnect();
        mo.disconnect();
      };
      updateLayoutAndScroll();
    };

    const findTarget = () => {
      const target =
        containerRef.current ||
        (wrapper.parentElement?.querySelector(
          ".conversation-scroll",
        ) as HTMLElement | null);
      if (target && target !== attachedContainer) {
        bind(target);
      }
    };

    findTarget();
    if (!attachedContainer) {
      timer = setInterval(findTarget, 250);
    }

    return () => {
      if (timer) clearInterval(timer);
      if (cleanup) cleanup();
    };
  }, [containerRef, updateLayoutAndScroll]);

  // Scroll to ratio
  const scrollToRatio = useCallback(
    (ratio: number) => {
      const container =
        containerRef.current ||
        containerTargetRef.current ||
        (wrapperRef.current?.parentElement?.querySelector(
          ".conversation-scroll",
        ) as HTMLElement | null);

      if (!container) return;
      const maxScroll = Math.max(
        0,
        container.scrollHeight - container.clientHeight,
      );
      container.scrollTop = ratio * maxScroll;
      setScrollRatio(ratio);
    },
    [containerRef],
  );

  const calculateRatioFromEvent = useCallback((clientY: number) => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return 0;
    const rect = wrapper.getBoundingClientRect();
    const paddingTop = 14;
    const paddingBottom = 14;
    const availableHeight = Math.max(
      10,
      rect.height - paddingTop - paddingBottom,
    );
    const relY = clientY - rect.top - paddingTop;
    return Math.min(1, Math.max(0, relY / availableHeight));
  }, []);

  // Jump to specific message
  const scrollToMessage = useCallback(
    (messageId: string) => {
      const container =
        containerRef.current ||
        containerTargetRef.current ||
        (wrapperRef.current?.parentElement?.querySelector(
          ".conversation-scroll",
        ) as HTMLElement | null);

      const el =
        document.getElementById(`message-${messageId}`) ||
        container?.querySelector(`[data-message-id="${messageId}"]`);

      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.add("highlight-flash");
        setTimeout(() => el.classList.remove("highlight-flash"), 2000);
      }
    },
    [containerRef],
  );

  // User message anchors list
  const userAnchors: UserAnchor[] = useMemo(() => {
    return messages
      .filter((m) => m.role === "user")
      .map((m) => ({
        id: m.id,
        y: anchorYMap[m.id] ?? 0,
        text: m.text || "",
        timeString: new Date(m.createdAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      }))
      .filter((a) => a.y > 0);
  }, [messages, anchorYMap]);

  // Compute ticks and progress
  const { ticks, activeProgressY } = useMemo(() => {
    const paddingTop = 14;
    const paddingBottom = 14;
    const availableHeight = Math.max(
      10,
      wrapperHeight - paddingTop - paddingBottom,
    );
    const step = 6.4;
    const tickCount = Math.floor(availableHeight / step);

    const scrollY = paddingTop + scrollRatio * availableHeight;
    const focusY = isHovered && hoverY !== null ? hoverY : scrollY;

    const rightX = 46;
    const baseLength = isHovered || isDragging ? 4.5 : 3.2;
    const peakLength = isHovered || isDragging ? 20.0 : 12.0;
    const bumpScale = isHovered || isDragging ? 1.0 : 0.25;
    const maxBumpLength = baseLength + (peakLength - baseLength) * bumpScale;
    const waveRadius = isHovered || isDragging ? 34.0 : 24.0;

    // Keep the scrollbar tied to the active theme instead of baking in a
    // light/dark pair. The appearance editor can therefore change the
    // foreground and accent colors without leaving stale scrollbar colors.
    const tickColor = "var(--text)";

    const tickList = [];
    for (let i = 0; i <= tickCount; i++) {
      const y = paddingTop + i * step;
      const dist = Math.abs(y - focusY);

      let weight = 0;
      if (dist < waveRadius) {
        const factor = dist / waveRadius;
        weight = Math.cos(factor * (Math.PI / 2)) ** 2;
      }

      const length = baseLength + (maxBumpLength - baseLength) * weight;
      const x1 = rightX - length;
      const x2 = rightX;

      const isCenter = weight > 0.88;
      const strokeWidth =
        isHovered || isDragging
          ? isCenter
            ? 2.2
            : weight > 0.35
              ? 1.6
              : 1.1
          : isCenter
            ? 1.5
            : 1.0;

      let opacity = isHovered || isDragging ? 0.26 : 0.12;
      if (isCenter) {
        opacity = isHovered || isDragging ? 1 : 0.55;
      } else if (weight > 0.04) {
        opacity = (isHovered || isDragging ? 0.25 : 0.12) + 0.65 * weight;
      }

      tickList.push({
        id: i,
        y,
        x1,
        x2,
        strokeWidth,
        color: tickColor,
        opacity,
      });
    }

    return { ticks: tickList, activeProgressY: scrollY };
  }, [wrapperHeight, scrollRatio, hoverY, isHovered, isDragging]);

  // Identify hovered anchor if cursor is near one
  const hoveredAnchor = useMemo(() => {
    if (!isHovered || hoverY === null) return null;
    return userAnchors.find((a) => Math.abs(hoverY - a.y) <= 16) ?? null;
  }, [isHovered, hoverY, userAnchors]);

  // Mouse handlers
  const handleMouseEnter = () => {
    setIsHovered(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const localY = e.clientY - rect.top;
    setHoverY(localY);
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    setHoverY(null);
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    setIsDragging(true);
    const ratio = calculateRatioFromEvent(e.clientY);
    scrollToRatio(ratio);

    const onGlobalMouseMove = (moveEvent: MouseEvent) => {
      const r = calculateRatioFromEvent(moveEvent.clientY);
      scrollToRatio(r);
      if (wrapperRef.current) {
        setHoverY(
          moveEvent.clientY - wrapperRef.current.getBoundingClientRect().top,
        );
      }
    };

    const onGlobalMouseUp = () => {
      setIsDragging(false);
      window.removeEventListener("mousemove", onGlobalMouseMove);
      window.removeEventListener("mouseup", onGlobalMouseUp);
      window.removeEventListener("blur", onGlobalMouseUp);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current = onGlobalMouseUp;
    window.addEventListener("mousemove", onGlobalMouseMove);
    window.addEventListener("mouseup", onGlobalMouseUp);
    window.addEventListener("blur", onGlobalMouseUp);
  };

  const scrollToLatest = useCallback(() => {
    const container =
      containerRef.current ||
      containerTargetRef.current ||
      (wrapperRef.current?.parentElement?.querySelector(
        ".conversation-scroll",
      ) as HTMLElement | null);
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [containerRef]);

  // If no messages at all, hide scrollbar entirely
  if (messages.length === 0) {
    return null;
  }

  const tooltipRatio = Math.round(
    (hoverY !== null
      ? calculateRatioFromEvent(
          (wrapperRef.current?.getBoundingClientRect().top ?? 0) + hoverY,
        )
      : scrollRatio) * 100,
  );
  const tooltipYPos = hoverY !== null ? hoverY : activeProgressY;

  const paddingTop = 14;
  const paddingBottom = 14;
  const trackHeight = Math.max(10, wrapperHeight - paddingTop - paddingBottom);
  const thumbHeight = Math.max(
    24,
    Math.min(trackHeight, trackHeight * viewportRatio),
  );
  const thumbY =
    paddingTop + scrollRatio * Math.max(0, trackHeight - thumbHeight);

  return (
    <>
      {isAwayFromBottom && (
        <button
          type="button"
          className="tick-scrollbar-latest-pill"
          onClick={scrollToLatest}
          aria-label={zh ? "回到最新消息" : "Jump to latest messages"}
        >
          <span aria-hidden="true">↓</span>
          <span>{zh ? "回到最新" : "Latest"}</span>
        </button>
      )}
      <div
        ref={wrapperRef}
        className={`tick-scrollbar-wrapper ${isHovered || isDragging ? "hovered" : ""} ${className ?? ""}`}
        style={{
          height: isOverflowing ? "auto" : `${wrapperHeight}px`,
          top: isOverflowing ? "8px" : "12px",
          bottom: isOverflowing ? "8px" : "auto",
        }}
        onMouseEnter={handleMouseEnter}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        title={zh ? "拖拽或点击可快速滚动" : "Drag or click to scroll quickly"}
      >
        <svg
          className="tick-scrollbar-svg"
          width="100%"
          height="100%"
          style={{ pointerEvents: "none", overflow: "visible" }}
        >
          {/* Subtle viewport thumb showing visible proportion */}
          {isOverflowing && (
            <rect
              x={48}
              y={thumbY}
              width={isHovered || isDragging ? 4 : 3}
              height={thumbHeight}
              rx={2}
              fill="var(--text)"
              fillOpacity={isHovered || isDragging ? 0.38 : 0.2}
            />
          )}
          {/* All tick marks */}
          {ticks.map((t) => (
            <line
              key={t.id}
              x1={t.x1}
              y1={t.y}
              x2={t.x2}
              y2={t.y}
              stroke={t.color}
              strokeOpacity={t.opacity}
              strokeWidth={t.strokeWidth}
              strokeLinecap="round"
            />
          ))}

          {/* User message anchors (以用户发出消息为锚点) */}
          {userAnchors.map((a) => {
            const isNear = hoveredAnchor?.id === a.id;
            return (
              <g
                key={`anchor-${a.id}`}
                style={{ cursor: "pointer", pointerEvents: "auto" }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  scrollToMessage(a.id);
                }}
              >
                {/* Highlight anchor tick line */}
                <line
                  x1={34}
                  y1={a.y}
                  x2={46}
                  y2={a.y}
                  stroke="var(--accent)"
                  strokeWidth={isNear ? 2.8 : 2.2}
                  strokeLinecap="round"
                />
                {/* Anchor dot on right */}
                <circle
                  cx={44}
                  cy={a.y}
                  r={isNear ? 4.2 : 3.0}
                  fill="var(--accent)"
                />
                {isNear && (
                  <circle cx={44} cy={a.y} r={7.0} fill="var(--accent-glow)" />
                )}
              </g>
            );
          })}

          {/* When hovering elsewhere, draw a secondary marker at actual reading position */}
          {isHovered &&
            hoverY !== null &&
            Math.abs(hoverY - activeProgressY) > 20 && (
              <line
                x1={36}
                y1={activeProgressY}
                x2={46}
                y2={activeProgressY}
                stroke="var(--accent)"
                strokeWidth={2.2}
                strokeLinecap="round"
              />
            )}
        </svg>

        {/* Floating preview: Anchor Popover when near user message, or percentage tooltip otherwise */}
        {(isHovered || isDragging) &&
          (hoveredAnchor ? (
            <div
              className="tick-scrollbar-anchor-popover"
              style={{
                top: `${Math.max(28, Math.min(hoveredAnchor.y, wrapperHeight - 55))}px`,
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                scrollToMessage(hoveredAnchor.id);
              }}
            >
              <div className="anchor-popover-header">
                <span className="anchor-user-badge">
                  {zh ? "提问" : "Question"}
                </span>
                <span className="anchor-popover-time">
                  {hoveredAnchor.timeString}
                </span>
              </div>
              <div className="anchor-popover-text">{hoveredAnchor.text}</div>
              <div className="anchor-popover-hint">
                {zh ? "点击跳转至此提问 ›" : "Click to jump to this question ›"}
              </div>
            </div>
          ) : (
            <div
              className="tick-scrollbar-tooltip"
              style={{
                top: `${Math.max(14, Math.min(tooltipYPos, wrapperHeight - 18))}px`,
              }}
            >
              {tooltipRatio}%
            </div>
          ))}
      </div>
    </>
  );
}
