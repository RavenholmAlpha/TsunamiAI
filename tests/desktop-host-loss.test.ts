import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The built app while its Host ends; needs `npm run build`. */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
const posix = it.skipIf(process.platform === "win32");
const onMac = it.runIf(process.platform === "darwin");

let root: string;
let app: ElectronApplication;
let page: Page;

/** Wait for Electron to exit even when a detached Host keeps inherited Windows stdio pipes open. */
async function quitApp(target: ElectronApplication | undefined): Promise<void> {
  if (!target) return;
  if (process.platform !== "win32") {
    await target.close().catch(() => undefined);
    return;
  }
  const proc = target.process();
  if (proc.exitCode === null && proc.signalCode === null) {
    const exited = once(proc, "exit");
    await target.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    if (proc.exitCode === null && proc.signalCode === null)
      proc.kill("SIGKILL");
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ts a b "));
  await fs.writeFile(path.join(root, "answer"), "稍后");
});
afterEach(async () => {
  await quitApp(app);
  for (const pid of await hosts()) if (alive(pid)) process.kill(pid, "SIGKILL");
  await app?.close().catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

function launch(): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      !["ELECTRON_RUN_AS_NODE", "VITE_DEV_SERVER_URL"].includes(key)
    )
      env[key] = value;
  return electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as string,
    args: [
      path.resolve("tests/desktop-host-loss.fixture.cjs"),
      `--user-data-dir=${root}`,
    ],
    env: {
      ...env,
      TSUNAMI_HOST_LOSS_DATA: root,
      TSUNAMI_HOST_LOSS_NODE: process.execPath,
      // The terminals of this test must not use the shell profile of the user.
      SHELL: "/bin/sh",
      HISTFILE: "/dev/null",
    },
  });
}

async function open(shows = ".app-shell"): Promise<void> {
  app = await launch();
  page = await app.firstWindow();
  await page.locator(shows).waitFor({ timeout: 45_000 });
}

async function hosts(): Promise<number[]> {
  const text = await fs
    .readFile(path.join(root, "processes.log"), "utf8")
    .catch(() => "");
  return text.split("\n").filter(Boolean).map(Number);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function createProject(name: string): Promise<string> {
  const rootPath = path.join(root, name);
  await fs.mkdir(rootPath);
  return page.evaluate(
    (params) =>
      window.tsunami
        .request("createProject", params)
        .then((project) => (project as { name: string }).name, String),
    { rootPath, name },
  );
}
const texts = (selector: string) => page.locator(selector).allInnerTexts();

it("works again by itself after the Host was killed", async () => {
  await open();
  expect(await createProject("before")).toBe("before");
  // Every state of the banners, also those that are gone quickly.
  await page.evaluate(() => {
    const seen = new Set<string>();
    Object.assign(window, { seen });
    new MutationObserver(() => {
      for (const banner of document.querySelectorAll<HTMLElement>(
        ".host-status,.error-banner",
      ))
        seen.add(`${banner.className}: ${banner.innerText}`);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const [first] = await hosts();
  process.kill(first!, "SIGKILL");
  await page.locator(".host-status").waitFor();
  expect(await createProject("after")).toBe("after");
  await vi.waitFor(async () => expect(await texts(".host-status")).toEqual([]));
  expect(await texts(".error-banner")).toEqual([]);
  expect(await hosts()).toHaveLength(2);
  const seen = await page.evaluate(() => [
    ...(window as unknown as { seen: Set<string> }).seen,
  ]);
  expect(seen).toEqual([
    "host-status: 正在重新连接后台服务，连上后会自动继续…",
  ]);
});

it("says why the Host does not start and tries again when asked", async () => {
  await fs.writeFile(path.join(root, "refuse-start"), "the disk is full");
  await open();
  const banner = page.locator(".host-status");
  await banner.getByText("the disk is full").waitFor({ timeout: 45_000 });
  expect(await banner.count()).toBe(1);
  // It must not look as if all projects were gone.
  expect(await texts(".welcome")).toEqual([
    "后台服务恢复后，这里会显示你的项目。",
  ]);
  const given = (await hosts()).length;
  await page.waitForTimeout(2_000);
  expect(await hosts()).toHaveLength(given);

  await fs.rm(path.join(root, "refuse-start"));
  await banner.getByRole("button", { name: "重试" }).click();
  await banner.waitFor({ state: "detached", timeout: 30_000 });
  expect(await texts(".error-banner")).toEqual([]);
  expect(await createProject("later")).toBe("later");
});

it("leaves the Host at work when the app quits or crashes", async () => {
  await open();
  const [host] = await hosts();
  const closed =
    process.platform === "win32"
      ? once(app.process(), "exit")
      : app.waitForEvent("close");
  await app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  await closed;
  expect(alive(host!)).toBe(true);

  await open();
  const ended = once(app.process(), "exit");
  app.process().kill("SIGKILL");
  await ended;
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(alive(host!)).toBe(true);
  expect(await hosts()).toEqual([host]);
});

const questions = () =>
  fs.readFile(path.join(root, "questions.log"), "utf8").catch(() => "");

it("offers to replace a Host from before an update", async () => {
  // These Hosts know their build from a file, and at first there is none.
  await open();
  await vi.waitFor(async () =>
    expect(await questions()).toContain("正在运行的任务和文献导入会因此中断"),
  );
  const [old] = await hosts();
  expect(await createProject("with the old one")).toBe("with the old one");
  expect(await hosts()).toEqual([old]);
  await quitApp(app);

  await fs.writeFile(path.join(root, "answer"), "现在重新启动");
  const { size, mtimeMs } = await fs.stat("tests");
  await fs.writeFile(
    path.join(root, "build"),
    `${size}-${Math.floor(mtimeMs / 1000)}`,
  );
  await open();
  await vi.waitFor(() => expect(alive(old!)).toBe(false), 10_000);
  expect(await createProject("with the new one")).toBe("with the new one");
  expect(await hosts()).toHaveLength(2);
  await quitApp(app);

  const asked = await questions();
  await open();
  expect(await createProject("again")).toBe("again");
  expect(await questions()).toBe(asked);
});

it("offers it once, also when that Host answers long after the start", async () => {
  await fs.writeFile(path.join(root, "refuse-start"), "not yet");
  await open();
  const banner = page.locator(".host-status");
  await banner.getByText("not yet").waitFor({ timeout: 45_000 });
  expect(await questions()).toBe("");
  await fs.rm(path.join(root, "refuse-start"));
  await banner.getByRole("button", { name: "重试" }).click();
  await vi.waitFor(
    async () => expect(await questions()).toContain("后台服务"),
    20_000,
  );

  // After "later" it is not asked again whenever the connection comes back.
  const asked = await questions();
  process.kill((await hosts()).at(-1)!, "SIGKILL");
  await banner.waitFor();
  expect(await createProject("later")).toBe("later");
  await page.waitForTimeout(1_000);
  expect(await questions()).toBe(asked);
});

posix(
  "offers a way out when the Host hangs, at the start and later",
  async () => {
    await open();
    const [first] = await hosts();
    await page.evaluate(() =>
      window.tsunami.request("setSetting", { key: "language", value: "en-US" }),
    );
    await page.reload();
    await page.getByText("Three steps to start").waitFor();
    process.kill(first!, "SIGSTOP");
    const banner = () => page.locator(".host-status");
    await banner()
      .getByText(`(process ${first}) is running but has not answered`)
      .waitFor({ timeout: 40_000 });
    // Nothing else in the window says the opposite.
    expect(await texts(".welcome-note")).toEqual([
      "The Host runs independently; closing the window does not stop work.",
    ]);
    expect(await page.locator(".host-dot.ready").count()).toBe(0);
    // It is only a message: it goes away by itself.
    process.kill(first!, "SIGCONT");
    await banner().waitFor({ state: "detached" });
    await app.close();

    process.kill(first!, "SIGSTOP");
    await open(".loading-screen");
    await banner().getByText("Starting the background service").waitFor();
    await banner()
      .getByText(`(process ${first}) is running but has not answered`)
      .waitFor({ timeout: 40_000 });
    await banner().getByRole("button", { name: "End and restart" }).click();
    await banner().getByText("Ending the background service").waitFor();
    await page.locator(".app-shell").waitFor({ timeout: 45_000 });
    await vi.waitFor(async () =>
      expect(await texts(".host-status")).toEqual([]),
    );
    expect(alive(first!)).toBe(false);
    expect(await createProject("with the new one")).toBe("with the new one");
    expect(await hosts()).toHaveLength(2);
  },
  180_000,
);

/** A Host that hangs, left by an earlier session, and a host.json that names another program. */
async function hungHostAndStranger() {
  await open();
  const [host] = await hosts();
  await app.close();
  const stranger = spawn(process.execPath, [
    "-e",
    "setTimeout(() => {}, 300_000)",
  ]);
  const file = path.join(root, "host.json");
  const info = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...info, pid: stranger.pid }));
  process.kill(host!, "SIGSTOP");
  return { host: host!, stranger };
}

posix(
  "names the Host that hangs and ends it, whatever host.json says",
  async () => {
    const { host, stranger } = await hungHostAndStranger();
    try {
      await open(".loading-screen");
      const banner = page.locator(".host-status");
      await banner
        .getByText(`后台服务（进程 ${host}）正在运行`)
        .waitFor({ timeout: 40_000 });
      await banner.getByRole("button", { name: "结束并重新启动" }).click();
      await page.locator(".app-shell").waitFor({ timeout: 45_000 });
      expect(alive(host)).toBe(false);
      expect(stranger.exitCode ?? stranger.signalCode).toBeNull();
      expect(await createProject("with the new one")).toBe("with the new one");
    } finally {
      stranger.kill("SIGKILL");
    }
  },
  180_000,
);

posix(
  "names no process when it cannot tell which one is the Host",
  async () => {
    await fs.writeFile(path.join(root, "disguise"), "");
    const { host, stranger } = await hungHostAndStranger();
    try {
      await open(".loading-screen");
      const banner = page.locator(".host-status");
      await banner
        .getByText("后台服务没有回应，应用也无法确认它是哪个进程")
        .waitFor({ timeout: 40_000 });
      // Later attempts do not change that, and there is nothing to end.
      await page.waitForTimeout(15_000);
      const [text] = await texts(".host-status");
      expect(text).toContain("请重新启动电脑");
      expect(text).not.toMatch(/\d{2,}/);
      expect(await banner.getByRole("button").count()).toBe(0);
      expect(await hosts()).toEqual([host]);
      expect(stranger.exitCode ?? stranger.signalCode).toBeNull();
      // It was only busy.
      process.kill(host, "SIGCONT");
      await page.locator(".app-shell").waitFor({ timeout: 45_000 });
      await vi.waitFor(async () =>
        expect(await texts(".host-status")).toEqual([]),
      );
      expect(await hosts()).toEqual([host]);
    } finally {
      stranger.kill("SIGKILL");
    }
  },
  180_000,
);

it("says that a terminal has ended with its Host and offers a new one", async () => {
  await open();
  await createProject("project");
  await page.reload();
  await page.getByRole("button", { name: "终端" }).first().click();
  const run = async (command: string) => {
    await page.locator(".terminal-xterm.active .xterm").waitFor();
    await page.locator(".terminal-xterm.active .xterm").click();
    await page.keyboard.type(`${command}\n`);
  };
  const made = (name: string) =>
    vi.waitFor(() => fs.access(path.join(root, "project", name)), 10_000);
  await run("echo one > one.txt");
  await made("one.txt");
  const [host] = await hosts();
  process.kill(host!, "SIGKILL");
  const ended = page.locator(".terminal-ended");
  await ended.getByText("这个终端已经结束").waitFor({ timeout: 15_000 });
  await ended.getByRole("button", { name: "新建终端" }).click();
  await ended.waitFor({ state: "detached" });
  await run("echo two > two.txt");
  await made("two.txt");
});

const quitAndStopWork = () =>
  app
    .evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()!.items.flatMap(
        (item) => item.submenu?.items ?? [],
      );
      items.find((item) => item.label === "退出并停止后台任务")!.click();
    })
    .catch(() => undefined);

onMac("ends the Host when the user chooses to stop the work", async () => {
  await open();
  const [host] = await hosts();
  const closed = app.waitForEvent("close");
  await quitAndStopWork();
  await closed;
  expect(alive(host!)).toBe(false);
  expect(await hosts()).toEqual([host]);
  const log = await fs.readFile(path.join(root, "logs", "runtime.log"), "utf8");
  expect(log).toContain(
    `stopping Host process ${host} because the user asked for it`,
  );
  expect(log).toContain(`[host ${host}] stopped`);
});

const shownWindows = () =>
  app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((win) => win.isVisible()).length,
  );
const running = async () => (await hosts()).filter(alive);

onMac(
  "stays and starts a new Host when it is opened again while it quits",
  async () => {
    await fs.writeFile(path.join(root, "slow-stop"), "");
    await open();
    const [first] = await hosts();
    await createProject("project");
    await page.evaluate(async () => {
      const { projects } = (await window.tsunami.request("snapshot")) as {
        projects: { id: string }[];
      };
      const { id } = (await window.tsunami.request("createSession", {
        projectId: projects[0]!.id,
        title: "in a window of its own",
      })) as { id: string };
      await window.tsunami.openSessionWindow(id);
    });
    expect(await shownWindows()).toBe(2);

    // Everything is clicked twice: the menu item, then the icon in the Dock.
    await quitAndStopWork();
    await quitAndStopWork();
    await vi.waitFor(async () => expect(await shownWindows()).toBe(0));
    await app.evaluate(({ app }) => {
      app.emit("activate");
      app.emit("activate");
    });
    expect(await shownWindows()).toBe(1);
    // The old Host still answers for 13 seconds, but it is about to end.
    await page.getByText("正在重新连接后台服务").waitFor();
    expect(await createProject("asked meanwhile")).toBe("asked meanwhile");
    await vi.waitFor(async () =>
      expect(await texts(".host-status")).toEqual([]),
    );
    const log = await fs.readFile(
      path.join(root, "logs", "runtime.log"),
      "utf8",
    );
    expect(log).toContain(`[host ${first}] stopped`);
    const [second, ...more] = await running();
    expect(second).not.toBe(first);
    expect(more).toEqual([]);

    // Opened from Finder, which can start a second process.
    await quitAndStopWork();
    await vi.waitFor(async () => expect(await shownWindows()).toBe(0));
    await launch().catch(() => undefined);
    await vi.waitFor(async () => expect(await shownWindows()).toBe(1));
    // The end of the session of the user has to wait for nobody, and nothing comes back.
    const closed = app.waitForEvent("close");
    const asked = Date.now();
    await app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await closed;
    expect(Date.now() - asked).toBeLessThan(3_000);
    await vi.waitFor(async () => expect(await running()).toEqual([]), 20_000);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await hosts()).toEqual([first, second]);
  },
  120_000,
);
