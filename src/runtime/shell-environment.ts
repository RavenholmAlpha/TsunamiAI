import { spawn } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";

/** Variables that describe the helper process and not the user's environment. */
const HELPER_STATE = new Set([
  "SHLVL",
  "PWD",
  "OLDPWD",
  "_",
  "ELECTRON_RUN_AS_NODE",
]);

/** Python's urllib looks for an IPv6 address in its brackets. */
const LOOPBACK = ["127.0.0.1", "localhost", "::1", "[::1]"];

/**
 * macOS starts an app from Finder with PATH=/usr/bin:/bin:/usr/sbin:/sbin and
 * without a locale. Take over what a terminal window would have, so that agent
 * commands, MCP servers and the terminal find Homebrew, conda or LaTeX and
 * programs treat Chinese text as UTF-8.
 */
export async function adoptLoginShellEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 5_000,
): Promise<void> {
  if (process.platform === "darwin") {
    // Every shell sets SHLVL, so an app started from a terminal has it.
    if (env.SHLVL === undefined) {
      const shell = env.SHELL || os.userInfo().shell || "/bin/zsh";
      const found =
        (await readEnvironment(shell, ["-i", "-l", "-c"], env, timeoutMs)) ??
        // The start-up files of the user's shell may hang or end it.
        (await readEnvironment("/bin/zsh", ["-l", "-c"], env, timeoutMs));
      for (const [key, value] of Object.entries(found ?? {}))
        if (!HELPER_STATE.has(key)) env[key] = value;
    }
    if (!env.LC_ALL && !env.LC_CTYPE && !env.LANG) env.LANG = "en_US.UTF-8";
  }
  keepLoopbackDirect(env);
  nameProxiesForUndici(env);
}

/**
 * The Engine reaches the budget of a goal and local models on this computer,
 * and so do the user's own programs: a proxy named in the user's shell must
 * not be asked for these.
 */
function keepLoopbackDirect(env: NodeJS.ProcessEnv): void {
  const proxied = Object.keys(env).some(
    (key) => /^(?!no_)[a-z]+_proxy$/i.test(key) && env[key],
  );
  if (!proxied) return;
  // Programs differ in which spelling they read first.
  const given = [env.NO_PROXY, env.no_proxy];
  for (const [index, name] of ["NO_PROXY", "no_proxy"].entries()) {
    const hosts = (given[index] ?? given[1 - index] ?? "")
      .split(/[,\s]+/)
      .filter(Boolean);
    // "*" stands for every host only if it stands alone.
    if (hosts.join() === "*") continue;
    env[name] = [
      ...hosts,
      ...LOOPBACK.filter((host) => !hosts.includes(host)),
    ].join(",");
  }
}

/**
 * curl, git and pip take a proxy without its scheme, and know "socks5h". undici,
 * through which the Engine asks a model, refuses both, and the Engine ends.
 */
function nameProxiesForUndici(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    const proxy = env[key];
    if (!proxy || !/^https?_proxy$/i.test(key)) continue;
    env[key] = proxy.includes("://")
      ? proxy.replace(/^socks5h:/i, "socks5:")
      : `http://${proxy}`;
  }
}

/** The environment of a command in this shell; undefined if it gives none. */
function readEnvironment(
  shell: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<NodeJS.ProcessEnv | undefined> {
  // Start-up files may print something before and after the answer.
  const mark = crypto.randomUUID();
  const program = `'${process.execPath.replaceAll("'", "'\\''")}'`;
  const script = `process.stdout.write("${mark}" + JSON.stringify(process.env) + "${mark}")`;
  return new Promise((resolve) => {
    const child = spawn(shell, [...args, `${program} -e '${script}'`], {
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
      cwd: os.homedir(),
      // A session of its own: an interactive shell would stop in the background
      // of a terminal, and a hanging one can be ended with its children.
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    const finish = (found?: NodeJS.ProcessEnv) => {
      clearTimeout(timer);
      // A process left behind by a start-up file may keep the pipe open.
      child.stdout.destroy();
      resolve(found);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* never started or already gone */
      }
      finish();
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      output += text;
      const answer = new RegExp(`${mark}({.*})${mark}`, "s").exec(output)?.[1];
      if (answer) finish(JSON.parse(answer) as NodeJS.ProcessEnv);
    });
    child.stdout.on("end", () => finish());
    child.on("error", () => finish());
  });
}
