import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host.js";
import { adoptLoginShellEnvironment } from "../src/runtime/shell-environment.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function folder() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  return root;
}

/** A login shell with the given start-up file. */
async function shellWith(startup: string) {
  const root = await folder();
  const shell = path.join(root, "my shell");
  await fs.writeFile(shell, `#!/bin/sh\n${startup}\neval "$4"\n`, {
    mode: 0o755,
  });
  return { root, shell };
}

/** What launchd gives an app that is started from Finder. */
function finder(shell: string | undefined, home: string): NodeJS.ProcessEnv {
  return {
    HOME: home,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: os.tmpdir(),
    __CF_USER_TEXT_ENCODING: "0x1F5:0x19:0x34",
    ...(shell ? { SHELL: shell } : {}),
  };
}

describe.runIf(process.platform === "darwin")(
  "environment of an app started from Finder",
  () => {
    it("takes the environment of the user's login shell", async () => {
      const { root, shell } = await shellWith(
        [
          'echo "Welcome 欢迎"',
          'export PATH="/opt/tools/bin:$PATH" NOTE=\'两 行\n"text"\'',
          // Start-up files may leave a process behind that keeps the output open.
          "sleep 20 &",
        ].join("\n"),
      );
      const env = { ...finder(shell, root), KEPT: "yes" };
      const started = Date.now();
      await adoptLoginShellEnvironment(env);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(env).toEqual({
        ...finder(shell, root),
        KEPT: "yes",
        PATH: "/opt/tools/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        NOTE: '两 行\n"text"',
        LANG: "en_US.UTF-8",
      });
    });

    it.each(["/bin/zsh", "/bin/bash", "/usr/local/bin/fish"])(
      "reads the start-up files of %s",
      async (shell) => {
        if (
          !(await fs.access(shell).then(
            () => true,
            () => false,
          ))
        )
          return;
        const home = await folder();
        const config = path.join(home, ".config", "fish");
        await fs.mkdir(config, { recursive: true });
        const line = 'export PATH="$HOME/own bin:$PATH" LC_CTYPE=zh_CN.UTF-8\n';
        await fs.writeFile(path.join(home, ".zshrc"), line);
        await fs.writeFile(path.join(home, ".bash_profile"), line);
        await fs.writeFile(
          path.join(config, "config.fish"),
          'set -gx PATH "$HOME/own bin" $PATH; set -gx LC_CTYPE zh_CN.UTF-8\n',
        );
        const env = finder(shell, home);
        await adoptLoginShellEnvironment(env);
        expect(env.PATH?.split(":")).toContain(`${home}/own bin`);
        expect(env.PATH?.split(":")).toContain("/usr/local/bin");
        expect(env.LC_CTYPE).toBe("zh_CN.UTF-8");
        // The user's choice counts; /etc/zprofile of macOS 26 adds C.UTF-8.
        expect(env.LANG).not.toBe("en_US.UTF-8");
      },
    );

    it("does without the interactive start-up files if they end the shell", async () => {
      const home = await folder();
      await fs.writeFile(path.join(home, ".zprofile"), "export A=login\n");
      await fs.writeFile(path.join(home, ".zshrc"), "exec /usr/bin/true\n");
      const env = finder("/bin/zsh", home);
      await adoptLoginShellEnvironment(env);
      expect(env.A).toBe("login");
    });

    it("stops a login shell that hangs and asks zsh instead", async () => {
      const { root, shell } = await shellWith(
        'echo $$ > "$HOME/pid"\nsleep 100',
      );
      await fs.writeFile(
        path.join(root, ".zprofile"),
        'export PATH="/from/zsh:$PATH"\n',
      );
      const env = finder(shell, root);
      await adoptLoginShellEnvironment(env, 1_500);
      expect(env.PATH?.split(":")).toContain("/from/zsh");
      const pid = Number(await fs.readFile(path.join(root, "pid"), "utf8"));
      await expect
        .poll(() => {
          try {
            return process.kill(pid, 0);
          } catch {
            return false;
          }
        })
        .toBe(false);
    });

    it("leaves the environment of a terminal as it is", async () => {
      const { root, shell } = await shellWith('export PATH="/wrong:$PATH"');
      const env = { ...finder(shell, root), SHLVL: "1", LANG: "zh_CN.UTF-8" };
      const before = { ...env };
      await adoptLoginShellEnvironment(env);
      expect(env).toEqual(before);
    });

    it("is complete before the Host starts its first process", async () => {
      const { root, shell } = await shellWith(
        'export PATH="/opt/tools/bin:$PATH"',
      );
      for (const [key, value] of Object.entries(finder(shell, root)))
        vi.stubEnv(key, value);
      vi.stubEnv("SHLVL", undefined);
      const host = new RuntimeHost(path.join(root, "data"));
      cleanup.push(() => host.stop());
      await host.start();
      expect(process.env.PATH).toBe(
        "/opt/tools/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      );
    });
  },
);

describe("a proxy in the environment", () => {
  // Python's urllib looks for an IPv6 address in its brackets.
  const local = "127.0.0.1,localhost,::1,[::1]";
  it.each([
    [{ https_proxy: "http://proxy:1" }, { NO_PROXY: local, no_proxy: local }],
    [
      { ALL_PROXY: "socks5://proxy:1", no_proxy: "example.com localhost" },
      {
        NO_PROXY: "example.com,localhost,127.0.0.1,::1,[::1]",
        no_proxy: "example.com,localhost,127.0.0.1,::1,[::1]",
      },
    ],
    [{ HTTP_PROXY: "http://proxy:1", NO_PROXY: "*" }, {}],
    // "*" stands for every host only if it stands alone.
    [
      { HTTP_PROXY: "http://proxy:1", NO_PROXY: "*,corp.example" },
      {
        NO_PROXY: `*,corp.example,${local}`,
        no_proxy: `*,corp.example,${local}`,
      },
    ],
    [{ NO_PROXY: "example.com" }, {}],
  ])("is not asked for this computer: %j", async (given, added) => {
    const env = { SHLVL: "1", LANG: "C", ...given };
    await adoptLoginShellEnvironment(env);
    expect(env).toEqual({ SHLVL: "1", LANG: "C", ...given, ...added });
  });

  // Both stand for a proxy in curl and git, but stop the Engine when it starts.
  it.each([
    ["localhost:7890", "http://localhost:7890"],
    ["socks5h://proxy:1", "socks5://proxy:1"],
  ])("is named as the Engine can read it: %s", async (given, read) => {
    const env = {
      SHLVL: "1",
      LANG: "C",
      http_proxy: given,
      HTTPS_PROXY: given,
    };
    await adoptLoginShellEnvironment(env);
    expect(env).toMatchObject({ http_proxy: read, HTTPS_PROXY: read });
  });
});
