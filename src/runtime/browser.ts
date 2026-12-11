import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright";

export interface BrowserResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}
export type BrowserActionInput =
  | { action: "snapshot" }
  | { action: "click"; selector: string }
  | { action: "fill"; selector: string; text: string }
  | { action: "screenshot"; outputPath?: string }
  | {
      action: "wait";
      selector?: string;
      state?: "attached" | "detached" | "visible" | "hidden";
      timeoutMs?: number;
      delayMs?: number;
    }
  | { action: "navigate"; url: string }
  | { action: "content"; selector?: string }
  | { action: "frame"; quality?: number };

interface BrowserManagerOptions {
  profileDir?: string;
  allowedOrigins?: string[];
  /** Directories file: URLs may open from; none means file: is refused. */
  fileRoots?: () => string[];
}

export class BrowserManager {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private readonly consoleErrors: string[] = [];
  private readonly pageErrors: string[] = [];
  private readonly failedRequests: string[] = [];
  private readonly options: BrowserManagerOptions;

  constructor(options: BrowserManagerOptions = {}) {
    this.options = options;
  }

  async open(url: string, headless = true): Promise<BrowserResult> {
    try {
      const target = validateUrl(
        url,
        this.options.allowedOrigins,
        this.options.fileRoots?.(),
      );
      this.browser ??= await chromium.launch({
        headless,
        executablePath: packagedChromiumPath(),
      });
      if (!this.context) {
        this.context = await this.browser.newContext({
          acceptDownloads: true,
          storageState: await this.loadStorageState(),
        });
        this.context.on("page", (page) => this.attachPage(page));
      }
      this.page ??= this.context.pages()[0] ?? (await this.context.newPage());
      this.attachPage(this.page);
      await this.page.goto(target, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      return { ok: true, value: await this.pageInfo() };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async action(input: BrowserActionInput): Promise<BrowserResult> {
    if (!this.page) return { ok: false, error: "Browser is not open" };
    try {
      if (input.action === "snapshot") {
        const accessibility = await this.page.accessibility
          .snapshot({ interestingOnly: false })
          .catch(() => null);
        return {
          ok: true,
          value: {
            ...(await this.pageInfo()),
            text: (
              await this.page
                .locator("body")
                .innerText()
                .catch(() => "")
            ).slice(0, 30_000),
            accessibility,
            consoleErrors: [...this.consoleErrors],
            pageErrors: [...this.pageErrors],
            failedRequests: [...this.failedRequests],
          },
        };
      }
      if (input.action === "frame") {
        // Viewport-only JPEG for the live preview; returned inline so the
        // renderer never needs file access.
        const image = await this.page.screenshot({
          type: "jpeg",
          quality: clampQuality(input.quality),
          fullPage: false,
        });
        return {
          ok: true,
          value: {
            ...(await this.pageInfo()),
            image: `data:image/jpeg;base64,${image.toString("base64")}`,
          },
        };
      }
      if (input.action === "navigate") {
        await this.page.goto(
          validateUrl(
            input.url,
            this.options.allowedOrigins,
            this.options.fileRoots?.(),
          ),
          { waitUntil: "domcontentloaded", timeout: 30_000 },
        );
      } else if (input.action === "click") {
        await this.page.locator(input.selector).click({ timeout: 30_000 });
      } else if (input.action === "fill") {
        await this.page
          .locator(input.selector)
          .fill(input.text, { timeout: 30_000 });
      } else if (input.action === "screenshot") {
        const outputPath = path.resolve(
          input.outputPath ??
            path.join(os.tmpdir(), "tsunami-browser-" + Date.now() + ".png"),
        );
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await this.page.screenshot({ path: outputPath, fullPage: true });
        return { ok: true, value: { ...(await this.pageInfo()), outputPath } };
      } else if (input.action === "wait") {
        if (input.selector) {
          await this.page.locator(input.selector).waitFor({
            state: input.state ?? "visible",
            timeout: input.timeoutMs ?? 30_000,
          });
        } else {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(0, input.delayMs ?? 100)),
          );
        }
      } else if (input.action === "content") {
        const locator = input.selector
          ? this.page.locator(input.selector)
          : this.page.locator("body");
        return {
          ok: true,
          value: {
            ...(await this.pageInfo()),
            text: (await locator.innerText()).slice(0, 30_000),
            html: (await locator.evaluate((node) => node.outerHTML)).slice(
              0,
              100_000,
            ),
          },
        };
      }
      return { ok: true, value: await this.pageInfo() };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async close(): Promise<void> {
    if (this.context) {
      const statePath = this.storageStatePath();
      // Shutdown is best-effort, but a lost session state should be visible.
      await fs
        .mkdir(path.dirname(statePath), { recursive: true })
        .catch(logCloseError("create state directory"));
      await this.context
        .storageState({ path: statePath })
        .catch(logCloseError("save storage state"));
      await this.context.close().catch(logCloseError("close context"));
    }
    await this.browser?.close().catch(logCloseError("close browser"));
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
  }

  private attachPage(page: Page): void {
    if (
      this.page === page &&
      (page as Page & { __tsunamiAttached?: boolean }).__tsunamiAttached
    )
      return;
    (page as Page & { __tsunamiAttached?: boolean }).__tsunamiAttached = true;
    page.on("console", (message) => {
      if (message.type() === "error") this.consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => this.pageErrors.push(error.message));
    page.on("requestfailed", (request) => {
      this.failedRequests.push(
        request.url() +
          ": " +
          (request.failure()?.errorText ?? "request failed"),
      );
    });
    this.page = page;
  }

  private async pageInfo(): Promise<{ url: string; title: string }> {
    return {
      url: this.page?.url() ?? "",
      title: (await this.page?.title().catch(() => "")) ?? "",
    };
  }
  private storageStatePath(): string {
    return path.join(
      this.options.profileDir ??
        path.join(os.tmpdir(), "tsunami-browser-profile"),
      "storage-state.json",
    );
  }
  private async loadStorageState(): Promise<string | undefined> {
    const statePath = this.storageStatePath();
    try {
      await fs.access(statePath);
      return statePath;
    } catch {
      return undefined;
    }
  }
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    return fsSync.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/** file: URLs may only open pages inside one of the given roots. */
export function validateUrl(
  value: string,
  allowedOrigins?: string[],
  fileRoots: string[] = [],
): string {
  const url = new URL(value);
  if (url.protocol === "file:") {
    const file = canonicalPath(fileURLToPath(url));
    const inside = fileRoots.some((root) => {
      const relative = path.relative(canonicalPath(root), file);
      return (
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      );
    });
    if (!inside)
      throw new Error("Browser file must stay inside an open project");
    return pathToFileURL(file).href;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("Browser only allows http, https, or project file URLs");
  if (allowedOrigins?.length && !allowedOrigins.includes(url.origin))
    throw new Error("Browser URL origin is not allowed");
  return url.toString();
}
/** JPEG quality for live frames: low enough to poll, high enough to read. */
export function clampQuality(value: unknown): number {
  const quality = typeof value === "number" ? Math.round(value) : 60;
  return Math.min(90, Math.max(20, Number.isFinite(quality) ? quality : 60));
}

function logCloseError(step: string): (error: unknown) => void {
  return (error) =>
    console.warn(`Browser shutdown: ${step} failed:`, errorMessage(error));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function packagedChromiumPath(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (!resourcesPath) return undefined;
  const base = path.join(
    resourcesPath,
    "upstream",
    "playwright",
    "chromium_headless_shell",
  );
  const candidates =
    process.platform === "win32"
      ? [
          path.join(base, "chrome-win", "headless_shell.exe"),
          path.join(
            base,
            "chrome-headless-shell-win64",
            "chrome-headless-shell.exe",
          ),
        ]
      : process.platform === "darwin"
        ? [
            path.join(
              base,
              `chrome-headless-shell-mac-${process.arch === "arm64" ? "arm64" : "x64"}`,
              "chrome-headless-shell",
            ),
            path.join(base, "chrome-mac", "headless_shell"),
            path.join(base, "chrome-mac-arm64", "headless_shell"),
          ]
        : [
            path.join(
              base,
              "chrome-headless-shell-linux64",
              "chrome-headless-shell",
            ),
            path.join(base, "chrome-linux", "headless_shell"),
          ];
  return candidates.find((candidate) => fsSync.existsSync(candidate));
}
