import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  desktopMenuTemplate,
  macMenuTemplate,
  textMenuTemplate,
  trayMenuTemplate,
} from "../src/desktop/menus.js";

type Item = MenuItemConstructorOptions;
const submenu = (item: Item) => (item.submenu ?? []) as Item[];
const all = (items: Item[]): Item[] =>
  items.flatMap((item) => [item, ...all(submenu(item))]);

describe("macOS menu bar", () => {
  const actions = {
    openSettings: () => undefined,
    quitAndStopWork: () => undefined,
  };

  it("carries the shortcuts that only exist through menu items", () => {
    const items = all(macMenuTemplate("zh-CN", actions));
    const roles = items.map((item) => item.role);
    for (const role of [
      "undo",
      "redo",
      "cut",
      "copy",
      "paste",
      "selectAll",
      "close",
      "minimize",
      "hide",
      "quit",
    ])
      expect(roles).toContain(role);
    // Cmd and the plus key, with and without Shift.
    expect(
      items
        .filter((item) => item.role === "zoomIn")
        .map((item) => item.accelerator),
    ).toEqual([undefined, "Command+="]);
  });

  it("opens the settings with Cmd+comma", () => {
    const openSettings = vi.fn();
    const item = all(
      macMenuTemplate("en-US", { ...actions, openSettings }),
    ).find(({ accelerator }) => accelerator === "Command+,")!;
    expect(item.label).toBe("Settings…");
    (item.click as () => void)();
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("hands the Window menu to macOS, which lists the open windows there", () => {
    expect(
      macMenuTemplate("zh-CN", actions).map((item) => item.role),
    ).toContain("window");
  });

  it("names every visible item in the language of the app", () => {
    const visible = (language: "zh-CN" | "en-US") =>
      all(macMenuTemplate(language, actions))
        .filter((item) => item.type !== "separator" && item.visible !== false)
        .map((item) => item.label ?? `${item.role} has no label`);
    const [, ...chinese] = visible("zh-CN");
    expect(chinese.filter((label) => !/[一-鿿]/.test(label))).toEqual([]);
    const english = visible("en-US");
    expect(english.filter((label) => !/^[\x20-\x7e…]+$/.test(label))).toEqual(
      [],
    );
    expect(english).toHaveLength(chinese.length + 1);
  });
});

describe("Windows and Linux application menu", () => {
  const actions = {
    openSettings: () => undefined,
    quitAndStopWork: () => undefined,
  };

  it("opens settings with CommandOrControl+comma and includes quitAndStopWork", () => {
    const openSettings = vi.fn();
    const quitAndStopWork = vi.fn();
    const items = all(
      desktopMenuTemplate("en-US", { openSettings, quitAndStopWork }),
    );
    const settings = items.find(
      ({ accelerator }) => accelerator === "CommandOrControl+,",
    )!;
    expect(settings.label).toBe("Settings…");
    (settings.click as () => void)();
    expect(openSettings).toHaveBeenCalledOnce();

    const stopIdx = items.findIndex(
      (item) => item.label === "Quit and Stop Background Work",
    );
    expect(stopIdx).toBeGreaterThan(0);
    expect(items[stopIdx - 1]?.role).toBe("quit");
    (items[stopIdx]!.click as () => void)();
    expect(quitAndStopWork).toHaveBeenCalledOnce();

    expect(
      items
        .filter((item) => item.role === "zoomIn")
        .map((item) => item.accelerator),
    ).toEqual([undefined, "CommandOrControl+="]);
  });

  it("localizes every visible item in zh-CN and en-US", () => {
    const visible = (language: "zh-CN" | "en-US") =>
      all(desktopMenuTemplate(language, actions))
        .filter((item) => item.type !== "separator" && item.visible !== false)
        .map((item) => item.label ?? `${item.role} has no label`);
    const chinese = visible("zh-CN");
    expect(chinese.filter((label) => !/[一-鿿]/.test(label))).toEqual([]);
    const english = visible("en-US");
    expect(english.filter((label) => !/^[\x20-\x7e…]+$/.test(label))).toEqual(
      [],
    );
    expect(english).toHaveLength(chinese.length);
  });
});

describe("ending the work in the background", () => {
  const quitAndStopWork = vi.fn();
  const inMenuBar = (language: "zh-CN" | "en-US") =>
    all(
      macMenuTemplate(language, {
        openSettings: () => undefined,
        quitAndStopWork,
      }),
    );
  const inTray = (language: "zh-CN" | "en-US") =>
    trayMenuTemplate(language, {
      show: () => undefined,
      quit: () => undefined,
      quitAndStopWork,
    });

  it.each([
    ["menu bar", inMenuBar],
    ["menu of the icon", inTray],
  ])("has an entry in the %s, right after the normal quit", (_place, menu) => {
    quitAndStopWork.mockClear();
    for (const [language, quit, label] of [
      ["zh-CN", "退出", "退出并停止后台任务"],
      ["en-US", "Quit", "Quit and Stop Background Work"],
    ] as const) {
      const items = menu(language);
      const at = items.findIndex((item) => item.label === label);
      expect(items[at - 1]?.label).toContain(quit);
      (items[at]!.click as () => void)();
    }
    expect(quitAndStopWork).toHaveBeenCalledTimes(2);
  });

  it("is missing where the background process cannot be asked to stop", () => {
    expect(
      trayMenuTemplate("en-US", {
        show: () => undefined,
        quit: () => undefined,
      }).map((item) => item.label ?? item.type),
    ).toEqual(["Show TSUNAMI Sci", "separator", "Quit"]);
  });
});

describe("right-click menu for text", () => {
  const can = { canCut: true, canCopy: true, canPaste: true };
  const labels = (items: Item[]) =>
    items.map((item) => item.label ?? item.type);

  it("offers the clipboard commands in a text field", () => {
    expect(
      labels(
        textMenuTemplate(
          {
            isEditable: true,
            selectionText: "光强",
            editFlags: can,
            misspelledWord: "",
            dictionarySuggestions: [],
          },
          "zh-CN",
          () => undefined,
        ),
      ),
    ).toEqual(["剪切", "复制", "粘贴", "separator", "全选"]);
  });

  it("puts the spelling suggestions first and applies the chosen one", () => {
    const replace = vi.fn();
    const items = textMenuTemplate(
      {
        isEditable: true,
        selectionText: "",
        editFlags: { ...can, canCut: false, canCopy: false },
        misspelledWord: "electorn",
        dictionarySuggestions: ["electron", "elector"],
      },
      "en-US",
      replace,
    );
    expect(labels(items).slice(0, 3)).toEqual([
      "electron",
      "elector",
      "separator",
    ]);
    (items[0]!.click as () => void)();
    expect(replace).toHaveBeenCalledWith("electron");
    expect(items.find((item) => item.role === "cut")?.enabled).toBe(false);
  });

  it("only copies from text that cannot be edited, and stays away otherwise", () => {
    const page = {
      isEditable: false,
      editFlags: can,
      misspelledWord: "",
      dictionarySuggestions: [],
    };
    expect(
      textMenuTemplate(
        { ...page, selectionText: "E = mc²" },
        "en-US",
        () => undefined,
      ).map((item) => item.role),
    ).toEqual(["copy"]);
    expect(
      textMenuTemplate(
        { ...page, selectionText: "  " },
        "en-US",
        () => undefined,
      ),
    ).toEqual([]);
  });
});
