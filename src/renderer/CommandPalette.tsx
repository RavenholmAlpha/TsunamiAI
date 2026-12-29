import { useEffect, useMemo, useRef, useState } from "react";
import type { Language } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import { isImeComposingKeyEvent } from "./composition";
import { filterSlashCommands, type SlashCommand } from "./slashCommands";
import { useModalDialog } from "./ui/primitives";

export type PaletteItem =
  | { kind: "command"; id: string; label: string; command: SlashCommand }
  | { kind: "session"; id: string; label: string; projectId: string }
  | { kind: "new-session"; id: string; label: string };

/** Commands first (slash ranking), then sessions whose title matches. */
export function paletteItems(
  query: string,
  sessions: ReadonlyArray<{ id: string; title: string; projectId: string }>,
  language: Language,
  limit?: number,
): PaletteItem[] {
  const q = query.trim().toLowerCase();
  const items: PaletteItem[] = [];
  const newLabel = language === "zh-CN" ? "新建会话" : "New session";
  if (!q || newLabel.toLowerCase().includes(q) || "new".startsWith(q))
    items.push({ kind: "new-session", id: "new-session", label: newLabel });
  const matchedSessions: PaletteItem[] = sessions
    .filter((session) => !q || session.title.toLowerCase().includes(q))
    .map((session) => ({
      kind: "session",
      id: `session:${session.id}`,
      label: session.title,
      projectId: session.projectId,
    }));
  const commands: PaletteItem[] = filterSlashCommands(q, undefined, language)
    .slice()
    .sort((a, b) => {
      // Promote core TSUNAMI Sci commands (/solve, /literature, /compute, /reviews) when browsing
      if (q) return 0;
      const priority = (id: string) =>
        id === "solve"
          ? 0
          : id === "literature"
            ? 1
            : id === "compute"
              ? 2
              : id === "reviews"
                ? 3
                : 10;
      return priority(a.id) - priority(b.id);
    })
    .map((command) => ({
      kind: "command",
      id: `command:${command.id}`,
      label: `/${command.name} · ${command.label[language]}`,
      command,
    }));
  if (typeof limit === "number" && limit > 0) {
    // Reserve up to half the list for sessions when a caller enforces a cap.
    const sessionSlots = Math.min(
      matchedSessions.length,
      Math.floor(limit / 2),
    );
    const commandSlots = Math.max(0, limit - items.length - sessionSlots);
    items.push(...commands.slice(0, commandSlots));
    items.push(...matchedSessions);
    return items.slice(0, limit);
  }
  items.push(...commands);
  items.push(...matchedSessions);
  return items;
}

type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  onPick: (item: PaletteItem) => void;
  sessions: ReadonlyArray<{ id: string; title: string; projectId: string }>;
  language: Language;
};

export function CommandPalette({ open, ...props }: CommandPaletteProps) {
  return open ? <OpenCommandPalette {...props} /> : null;
}

function OpenCommandPalette({
  onClose,
  onPick,
  sessions,
  language,
}: Omit<CommandPaletteProps, "open">) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialogRef = useModalDialog<HTMLDivElement>(onClose);
  const activeOptionRef = useRef<HTMLDivElement | null>(null);
  const items = useMemo(
    () => paletteItems(query, sessions, language),
    [query, sessions, language],
  );
  useEffect(() => setIndex(0), [query]);
  const safeIndex = items.length > 0 ? Math.min(index, items.length - 1) : 0;
  const active = items[safeIndex];
  const itemIndexMap = useMemo(
    () => new Map(items.map((item, idx) => [item.id, idx])),
    [items],
  );
  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [active?.id]);
  const groups = useMemo(() => {
    const zh = language === "zh-CN";
    const sections = [
      {
        id: "quick",
        label: zh ? "快捷操作" : "Quick actions",
        items: items.filter((item) => item.kind === "new-session"),
      },
      {
        id: "commands",
        label: zh ? "命令" : "Commands",
        items: items.filter((item) => item.kind === "command"),
      },
      {
        id: "sessions",
        label: zh ? "会话" : "Sessions",
        items: items.filter((item) => item.kind === "session"),
      },
    ];
    return sections.filter((section) => section.items.length > 0);
  }, [items, language]);
  const pick = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    onPick(item);
  };
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="palette"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={language === "zh-CN" ? "命令面板" : "Command palette"}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="palette-search">
          <AppIcon name="search" size={14} />
          <input
            value={query}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={active ? `palette-${active.id}` : undefined}
            placeholder={
              language === "zh-CN"
                ? "搜索命令、中文关键词或会话…"
                : "Search commands and sessions…"
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (items.length === 0) return;
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setIndex(
                  (current) => (current + delta + items.length) % items.length,
                );
              } else if (
                event.key === "Enter" &&
                !isImeComposingKeyEvent(event.nativeEvent)
              ) {
                event.preventDefault();
                pick(active);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div id="palette-list" role="listbox" className="palette-list">
          {groups.map((group) => (
            <div className="palette-group" key={group.id}>
              <div className="palette-group-label">{group.label}</div>
              {group.items.map((item) => {
                const isSelected = item === active;
                const flatIdx = itemIndexMap.get(item.id) ?? 0;
                return (
                  <div
                    key={item.id}
                    ref={isSelected ? activeOptionRef : undefined}
                    id={`palette-${item.id}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    className={`palette-item${isSelected ? " active" : ""}`}
                    onMouseEnter={() => setIndex(flatIdx)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pick(item);
                    }}
                  >
                    <span className="palette-kind" aria-hidden="true">
                      <AppIcon
                        name={
                          item.kind === "session"
                            ? "chat"
                            : item.kind === "new-session"
                              ? "plus"
                              : "sparkles"
                        }
                        size={13}
                      />
                    </span>
                    <span className="truncate">{item.label}</span>
                  </div>
                );
              })}
            </div>
          ))}
          {items.length === 0 && (
            <div className="palette-empty">
              {language === "zh-CN" ? "没有匹配项" : "No matches"}
            </div>
          )}
        </div>
        <footer className="palette-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {language === "zh-CN" ? "选择" : "navigate"}
          </span>
          <span>
            <kbd>Enter</kbd> {language === "zh-CN" ? "打开" : "open"}
          </span>
          <span>
            <kbd>Esc</kbd> {language === "zh-CN" ? "关闭" : "close"}
          </span>
        </footer>
      </div>
    </div>
  );
}
