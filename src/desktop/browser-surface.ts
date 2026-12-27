import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  BrowserSurfaceState,
  BrowserTabState,
} from "../shared/contracts.js";

type NavigationEvent = { preventDefault(): void };
export interface BrowserContentsLike {
  on(name: string, handler: (...args: any[]) => void): void;
  setWindowOpenHandler(
    handler: (details: { url: string }) => { action: "deny" },
  ): void;
  loadURL(url: string): Promise<void>;
  navigationHistory: {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
  };
  reload(): void;
  close(): void;
}
export interface BrowserViewLike {
  webContents: BrowserContentsLike;
  setBounds(bounds: BrowserBounds): void;
}
export interface BrowserWindowLike {
  contentView: {
    addChildView(view: BrowserViewLike): void;
    removeChildView(view: BrowserViewLike): void;
  };
}
export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface TabEntry {
  state: BrowserTabState;
  view: BrowserViewLike;
  projectRoot?: string;
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function validateBrowserTarget(
  input: string,
  projectRoot?: string,
): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Browser URL is required");
  const target = path.isAbsolute(trimmed)
    ? pathToFileURL(trimmed)
    : new URL(trimmed);
  if (target.protocol === "http:" || target.protocol === "https:")
    return target.href;
  if (target.protocol !== "file:" || !projectRoot)
    throw new Error("Browser URL protocol is not allowed");
  const root = canonicalPath(projectRoot);
  const file = canonicalPath(fileURLToPath(target));
  const relative = path.relative(root, file);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error("Browser file must stay inside the selected project");
  return pathToFileURL(file).href;
}

export class BrowserSurfaceManager {
  private readonly tabs = new Map<string, TabEntry>();
  private activeTabId?: string;
  private visible = false;
  private attached?: BrowserViewLike;
  private bounds: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };

  constructor(
    private readonly window: BrowserWindowLike,
    private readonly createView: () => BrowserViewLike,
    private readonly onChange: (state: BrowserSurfaceState) => void = () => {},
  ) {}

  state(): BrowserSurfaceState {
    return {
      activeTabId: this.activeTabId,
      tabs: [...this.tabs.values()].map(({ state }) => ({ ...state })),
    };
  }

  async createTab(
    target = "https://example.com",
    projectRoot?: string,
  ): Promise<BrowserTabState> {
    const url = validateBrowserTarget(target, projectRoot);
    const id = `web_${crypto.randomUUID()}`;
    const view = this.createView();
    const entry: TabEntry = {
      state: {
        id,
        url,
        title: new URL(url).hostname || path.basename(fileURLToPath(url)),
        loading: true,
        canGoBack: false,
        canGoForward: false,
      },
      view,
      projectRoot,
    };
    this.tabs.set(id, entry);
    this.installNavigationGuards(id, entry);
    this.selectTab(id);
    try {
      await view.webContents.loadURL(url);
    } catch (reason) {
      entry.state.loading = false;
      entry.state.error =
        reason instanceof Error ? reason.message : String(reason);
      this.emit();
    }
    return { ...entry.state };
  }

  selectTab(id: string): BrowserSurfaceState {
    if (!this.tabs.has(id)) throw new Error("Browser tab not found");
    this.activeTabId = id;
    this.syncView();
    this.emit();
    return this.state();
  }

  closeTab(id: string): BrowserSurfaceState {
    const entry = this.tabs.get(id);
    if (!entry) return this.state();
    if (this.attached === entry.view) this.detach();
    entry.view.webContents.close();
    this.tabs.delete(id);
    if (this.activeTabId === id)
      this.activeTabId = [...this.tabs.keys()].at(-1);
    this.syncView();
    this.emit();
    return this.state();
  }

  async navigate(id: string, target: string): Promise<BrowserSurfaceState> {
    const entry = this.tab(id);
    const url = validateBrowserTarget(target, entry.projectRoot);
    entry.state.error = undefined;
    entry.state.loading = true;
    this.emit();
    try {
      await entry.view.webContents.loadURL(url);
      entry.state.url = url;
    } catch (reason) {
      entry.state.error =
        reason instanceof Error ? reason.message : String(reason);
    } finally {
      entry.state.loading = false;
      this.refreshHistory(entry);
      this.emit();
    }
    return this.state();
  }

  goBack(id: string): BrowserSurfaceState {
    const entry = this.tab(id);
    if (entry.view.webContents.navigationHistory.canGoBack())
      entry.view.webContents.navigationHistory.goBack();
    return this.state();
  }

  goForward(id: string): BrowserSurfaceState {
    const entry = this.tab(id);
    if (entry.view.webContents.navigationHistory.canGoForward())
      entry.view.webContents.navigationHistory.goForward();
    return this.state();
  }

  reload(id: string): BrowserSurfaceState {
    this.tab(id).view.webContents.reload();
    return this.state();
  }

  setBounds(value: BrowserBounds): void {
    const bounds = Object.fromEntries(
      (["x", "y", "width", "height"] as const).map((key) => {
        const raw = value[key];
        if (!Number.isFinite(raw) || raw < 0 || raw > 20_000)
          throw new Error(`Invalid browser bounds: ${key}`);
        return [key, Math.round(raw)];
      }),
    ) as unknown as BrowserBounds;
    this.bounds = bounds;
    if (this.attached) this.attached.setBounds(bounds);
  }

  setVisible(value: boolean): void {
    this.visible = value;
    this.syncView();
  }

  dispose(): void {
    try {
      this.detach();
    } catch {
      this.attached = undefined;
    }
    for (const entry of this.tabs.values()) {
      try {
        entry.view.webContents.close();
      } catch {
        /* view may already be destroyed while the window is closing */
      }
    }
    this.tabs.clear();
    this.activeTabId = undefined;
  }

  private tab(id: string): TabEntry {
    const entry = this.tabs.get(id);
    if (!entry) throw new Error("Browser tab not found");
    return entry;
  }

  private detach(): void {
    if (!this.attached) return;
    this.window.contentView.removeChildView(this.attached);
    this.attached = undefined;
  }

  private syncView(): void {
    const view =
      this.visible && this.activeTabId
        ? this.tabs.get(this.activeTabId)?.view
        : undefined;
    if (view === this.attached) return;
    this.detach();
    if (view) {
      this.window.contentView.addChildView(view);
      view.setBounds(this.bounds);
      this.attached = view;
    }
  }

  private refreshHistory(entry: TabEntry): void {
    entry.state.canGoBack =
      entry.view.webContents.navigationHistory.canGoBack();
    entry.state.canGoForward =
      entry.view.webContents.navigationHistory.canGoForward();
  }

  private emit(): void {
    this.onChange(this.state());
  }

  private installNavigationGuards(id: string, entry: TabEntry): void {
    const contents = entry.view.webContents;
    const check = (event: NavigationEvent, url: string) => {
      try {
        validateBrowserTarget(url, entry.projectRoot);
      } catch {
        event.preventDefault();
        entry.state.error = "Navigation blocked";
        this.emit();
      }
    };
    contents.on("will-navigate", check);
    contents.on("will-redirect", check);
    contents.setWindowOpenHandler(({ url }) => {
      try {
        validateBrowserTarget(url, entry.projectRoot);
        void this.createTab(url, entry.projectRoot);
      } catch {
        entry.state.error = "Popup blocked";
        this.emit();
      }
      return { action: "deny" };
    });
    contents.on("did-start-loading", () => {
      entry.state.loading = true;
      this.emit();
    });
    contents.on("did-stop-loading", () => {
      entry.state.loading = false;
      this.refreshHistory(entry);
      this.emit();
    });
    contents.on("page-title-updated", (_event: unknown, title: string) => {
      entry.state.title = title;
      this.emit();
    });
    contents.on("did-navigate", (_event: unknown, url: string) => {
      try {
        entry.state.url = validateBrowserTarget(url, entry.projectRoot);
        this.refreshHistory(entry);
        this.emit();
      } catch {
        // The guard already rejected this navigation.
      }
    });
    contents.on(
      "did-fail-load",
      (_event: unknown, code: number, message: string) => {
        if (code === -3) return;
        entry.state.loading = false;
        entry.state.error = message;
        this.emit();
      },
    );
  }
}
