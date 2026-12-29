import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";
import { type Language, PRODUCT } from "../shared/contracts.js";

type Item = MenuItemConstructorOptions;
const separator: Item = { type: "separator" };

/**
 * The macOS menu bar. Cmd+C, Cmd+W, Cmd+Q and the like only exist through
 * these items.
 */
export function macMenuTemplate(
  language: Language,
  actions: { openSettings: () => void; quitAndStopWork: () => void },
): Item[] {
  const text = (zh: string, en: string) => (language === "zh-CN" ? zh : en);
  const { name } = PRODUCT;
  return [
    {
      label: name,
      submenu: [
        { role: "about", label: text(`关于 ${name}`, `About ${name}`) },
        separator,
        {
          label: text("设置…", "Settings…"),
          accelerator: "Command+,",
          click: actions.openSettings,
        },
        separator,
        { role: "services", label: text("服务", "Services") },
        separator,
        { role: "hide", label: text(`隐藏 ${name}`, `Hide ${name}`) },
        { role: "hideOthers", label: text("隐藏其他", "Hide Others") },
        { role: "unhide", label: text("全部显示", "Show All") },
        separator,
        { role: "quit", label: text(`退出 ${name}`, `Quit ${name}`) },
        {
          label: text("退出并停止后台任务", "Quit and Stop Background Work"),
          click: actions.quitAndStopWork,
        },
      ],
    },
    {
      label: text("文件", "File"),
      submenu: [{ role: "close", label: text("关闭窗口", "Close Window") }],
    },
    {
      label: text("编辑", "Edit"),
      submenu: [
        { role: "undo", label: text("撤销", "Undo") },
        { role: "redo", label: text("重做", "Redo") },
        separator,
        { role: "cut", label: text("剪切", "Cut") },
        { role: "copy", label: text("复制", "Copy") },
        { role: "paste", label: text("粘贴", "Paste") },
        { role: "selectAll", label: text("全选", "Select All") },
      ],
    },
    {
      label: text("显示", "View"),
      submenu: [
        { role: "reload", label: text("重新载入", "Reload") },
        {
          role: "toggleDevTools",
          label: text("开发者工具", "Developer Tools"),
        },
        separator,
        { role: "resetZoom", label: text("实际大小", "Actual Size") },
        { role: "zoomIn", label: text("放大", "Zoom In") },
        // The role itself needs Shift on keyboards with "+" above "=".
        { role: "zoomIn", accelerator: "Command+=", visible: false },
        { role: "zoomOut", label: text("缩小", "Zoom Out") },
        separator,
        {
          role: "togglefullscreen",
          label: text("切换全屏幕", "Toggle Full Screen"),
        },
      ],
    },
    {
      role: "window",
      label: text("窗口", "Window"),
      submenu: [
        { role: "minimize", label: text("最小化", "Minimize") },
        { role: "zoom", label: text("缩放", "Zoom") },
        separator,
        {
          role: "front",
          label: text("前置全部窗口", "Bring All to Front"),
        },
      ],
    },
  ];
}

/**
 * Application menu for Windows and Linux. Frameless windows hide the menu bar
 * while still honoring accelerators such as Ctrl+, for Settings.
 */
export function desktopMenuTemplate(
  language: Language,
  actions: { openSettings: () => void; quitAndStopWork: () => void },
): Item[] {
  const text = (zh: string, en: string) => (language === "zh-CN" ? zh : en);
  const { name } = PRODUCT;
  return [
    {
      label: text("文件", "File"),
      submenu: [
        {
          label: text("设置…", "Settings…"),
          accelerator: "CommandOrControl+,",
          click: actions.openSettings,
        },
        separator,
        { role: "close", label: text("关闭窗口", "Close Window") },
        separator,
        { role: "quit", label: text(`退出 ${name}`, `Quit ${name}`) },
        {
          label: text("退出并停止后台任务", "Quit and Stop Background Work"),
          click: actions.quitAndStopWork,
        },
      ],
    },
    {
      label: text("编辑", "Edit"),
      submenu: [
        { role: "undo", label: text("撤销", "Undo") },
        { role: "redo", label: text("重做", "Redo") },
        separator,
        { role: "cut", label: text("剪切", "Cut") },
        { role: "copy", label: text("复制", "Copy") },
        { role: "paste", label: text("粘贴", "Paste") },
        { role: "selectAll", label: text("全选", "Select All") },
      ],
    },
    {
      label: text("显示", "View"),
      submenu: [
        { role: "reload", label: text("重新载入", "Reload") },
        {
          role: "toggleDevTools",
          label: text("开发者工具", "Developer Tools"),
        },
        separator,
        { role: "resetZoom", label: text("实际大小", "Actual Size") },
        { role: "zoomIn", label: text("放大", "Zoom In") },
        {
          role: "zoomIn",
          accelerator: "CommandOrControl+=",
          visible: false,
        },
        { role: "zoomOut", label: text("缩小", "Zoom Out") },
        separator,
        {
          role: "togglefullscreen",
          label: text("切换全屏幕", "Toggle Full Screen"),
        },
      ],
    },
    {
      label: text("窗口", "Window"),
      submenu: [{ role: "minimize", label: text("最小化", "Minimize") }],
    },
  ];
}

/** Menu of the icon in the menu bar or notification area. */
export function trayMenuTemplate(
  language: Language,
  actions: {
    show: () => void;
    quit: () => void;
    quitAndStopWork?: () => void;
  },
): Item[] {
  const text = (zh: string, en: string) => (language === "zh-CN" ? zh : en);
  const { name } = PRODUCT;
  return [
    { label: text(`显示 ${name}`, `Show ${name}`), click: actions.show },
    separator,
    { label: text("退出", "Quit"), click: actions.quit },
    ...(actions.quitAndStopWork
      ? [
          {
            label: text("退出并停止后台任务", "Quit and Stop Background Work"),
            click: actions.quitAndStopWork,
          },
        ]
      : []),
  ];
}

/** Right-click menu for text fields and selected text; empty for the rest. */
export function textMenuTemplate(
  params: Pick<
    ContextMenuParams,
    "isEditable" | "selectionText" | "misspelledWord" | "dictionarySuggestions"
  > & {
    editFlags: Pick<
      ContextMenuParams["editFlags"],
      "canCut" | "canCopy" | "canPaste"
    >;
  },
  language: Language,
  replaceMisspelling: (word: string) => void,
): Item[] {
  const text = (zh: string, en: string) => (language === "zh-CN" ? zh : en);
  const copy: Item = {
    role: "copy",
    label: text("复制", "Copy"),
    enabled: params.editFlags.canCopy,
  };
  if (!params.isEditable) return params.selectionText.trim() ? [copy] : [];
  const suggestions = params.misspelledWord
    ? params.dictionarySuggestions.map((word) => ({
        label: word,
        click: () => replaceMisspelling(word),
      }))
    : [];
  return [
    ...suggestions,
    ...(suggestions.length ? [separator] : []),
    {
      role: "cut",
      label: text("剪切", "Cut"),
      enabled: params.editFlags.canCut,
    },
    copy,
    {
      role: "paste",
      label: text("粘贴", "Paste"),
      enabled: params.editFlags.canPaste,
    },
    separator,
    { role: "selectAll", label: text("全选", "Select All") },
  ];
}
