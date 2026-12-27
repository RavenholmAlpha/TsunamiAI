import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BrowserSurfaceManager,
  validateBrowserTarget,
} from "../src/desktop/browser-surface.js";

function fakeSurface() {
  const children: unknown[] = [];
  const loads: string[] = [];
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const view = {
    webContents: {
      on: (name: string, handler: (...args: unknown[]) => void) => {
        handlers.set(name, handler);
      },
      setWindowOpenHandler: () => {},
      loadURL: async (url: string) => {
        loads.push(url);
      },
      navigationHistory: {
        canGoBack: () => false,
        canGoForward: () => false,
        goBack: () => {},
        goForward: () => {},
      },
      reload: () => {},
      close: () => {},
    },
    setBounds: () => {},
  };
  return {
    window: {
      contentView: {
        addChildView: (child: unknown) => children.push(child),
        removeChildView: (child: unknown) => {
          const index = children.indexOf(child);
          if (index >= 0) children.splice(index, 1);
        },
      },
    },
    view,
    loads,
    handlers,
    children,
  };
}

describe("native browser surface", () => {
  it("rejects disallowed protocols and files outside the project root", () => {
    const root = path.join(os.tmpdir(), "tsunami-browser-root");
    expect(() => validateBrowserTarget("javascript:alert(1)", root)).toThrow();
    expect(() =>
      validateBrowserTarget(
        pathToFileURL(path.join(root, "..", "secret.html")).href,
        root,
      ),
    ).toThrow();
    expect(validateBrowserTarget("https://example.com", root)).toBe(
      "https://example.com/",
    );
  });

  it("creates, selects, and closes isolated tab state", async () => {
    const surface = fakeSurface();
    const manager = new BrowserSurfaceManager(
      surface.window,
      () => surface.view,
    );
    const first = await manager.createTab("https://example.com");
    const second = await manager.createTab("https://example.org");
    manager.selectTab(first.id);
    manager.closeTab(second.id);
    expect(manager.state().activeTabId).toBe(first.id);
    expect(manager.state().tabs).toMatchObject([{ id: first.id }]);
    expect(surface.loads).toEqual([
      "https://example.com/",
      "https://example.org/",
    ]);
  });

  it("blocks a disallowed redirect and malformed viewport bounds", async () => {
    const surface = fakeSurface();
    const manager = new BrowserSurfaceManager(
      surface.window,
      () => surface.view,
    );
    await manager.createTab("https://example.com");
    let prevented = false;
    surface.handlers.get("will-navigate")?.(
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      "javascript:alert(1)",
    );
    expect(prevented).toBe(true);
    expect(surface.loads).toHaveLength(1);
    expect(() =>
      manager.setBounds({ x: 0, y: 0, width: -1, height: 200 }),
    ).toThrow();
    expect(() =>
      manager.setBounds({ x: 0, y: 0, width: undefined as never, height: 200 }),
    ).toThrow();
    expect(() =>
      manager.setBounds({ x: 0, y: 0, height: 200 } as never),
    ).toThrow();
  });

  it("disposes cleanly even if the host window is already destroyed", async () => {
    const surface = fakeSurface();
    let closed = 0;
    let emittedAfterDispose = 0;
    let disposing = false;
    surface.view.webContents.close = () => {
      closed += 1;
    };
    const manager = new BrowserSurfaceManager(
      surface.window,
      () => surface.view,
      () => {
        if (disposing) emittedAfterDispose += 1;
      },
    );
    await manager.createTab("https://example.com");
    manager.setVisible(true);
    surface.window.contentView.removeChildView = () => {
      throw new TypeError("Object has been destroyed");
    };
    disposing = true;
    expect(() => manager.dispose()).not.toThrow();
    expect(closed).toBe(1);
    expect(emittedAfterDispose).toBe(0);
    expect(manager.state().tabs).toEqual([]);
  });
});
