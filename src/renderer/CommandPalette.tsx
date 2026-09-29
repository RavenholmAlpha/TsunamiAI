import { useEffect, useMemo, useRef, useState } from "react";
import type { Language } from "../shared/contracts";
import { filterSlashCommands, type SlashCommand } from "./slashCommands";

export type PaletteItem =
  | { kind: "command"; id: string; label: string; command: SlashCommand }
  | { kind: "session"; id: string; label: string; projectId: string }
  | { kind: "new-session"; id: string; label: string };

/** Commands first (slash ranking), then sessions whose title matches. */
export function paletteItems(
  query: string,
  sessions: ReadonlyArray<{ id: string; title: string; projectId: string }>,
  language: Language,
  limit = 12,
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
  const commands: PaletteItem[] = filterSlashCommands(q).map((command) => ({
    kind: "command",
    id: `command:${command.id}`,
    label: `/${command.name} · ${command.label[language]}`,
    command,
  }));
  // Reserve up to half the list for sessions so the many slash commands can
  // never push every session out of view.
  const sessionSlots = Math.min(matchedSessions.length, Math.floor(limit / 2));
  const commandSlots = Math.max(0, limit - items.length - sessionSlots);
  items.push(...commands.slice(0, commandSlots));
  items.push(...matchedSessions);
  return items.slice(0, limit);
}

export function CommandPalette({
  open,
  onClose,
  onPick,
  sessions,
  language,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (item: PaletteItem) => void;
  sessions: ReadonlyArray<{ id: string; title: string; projectId: string }>;
  language: Language;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const items = useMemo(
    () => paletteItems(query, sessions, language),
    [query, sessions, language],
  );
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);
  useEffect(() => setIndex(0), [query]);
  if (!open) return null;
  const active = items[Math.min(index, items.length - 1)];
  const pick = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    onPick(item);
  };
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label={language === "zh-CN" ? "命令面板" : "Command palette"}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={active ? `palette-${active.id}` : undefined}
          placeholder={
            language === "zh-CN"
              ? "搜索命令或会话…"
              : "Search commands and sessions…"
          }
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (items.length === 0) return;
              const delta = event.key === "ArrowDown" ? 1 : -1;
              setIndex(
                (current) => (current + delta + items.length) % items.length,
              );
            } else if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              pick(active);
            }
          }}
        />
        <div id="palette-list" role="listbox" className="palette-list">
          {items.map((item) => (
            <div
              key={item.id}
              id={`palette-${item.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={item === active}
              className={`palette-item ${item === active ? "active" : ""}`}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(item);
              }}
              onKeyDown={() => {}}
            >
              <span className="palette-kind">
                {item.kind === "session"
                  ? language === "zh-CN"
                    ? "会话"
                    : "Session"
                  : item.kind === "new-session"
                    ? "+"
                    : language === "zh-CN"
                      ? "命令"
                      : "Command"}
              </span>
              <span className="truncate">{item.label}</span>
            </div>
          ))}
          {items.length === 0 && (
            <div className="palette-empty">
              {language === "zh-CN" ? "没有匹配项" : "No matches"}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
