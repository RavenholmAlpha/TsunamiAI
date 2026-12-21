import { describe, expect, it } from "vitest";
import { scrubbedEnv } from "../src/runtime/skills.js";

describe("scrubbedEnv", () => {
  it("strips startup injection settings case-insensitively without changing the input", () => {
    const original = {
      PATH: "/bin",
      TEMP: "/tmp",
      SystemRoot: "C:/Windows",
      LANG: "en_US.UTF-8",
      NODE_OPTIONS: "--require unwanted.js",
      node_path: "untrusted-modules",
      npm_config_node_options: "--import unwanted.mjs",
      BASH_ENV: "untrusted.sh",
      ENV: "untrusted.sh",
      LD_PRELOAD: "untrusted.so",
      LD_LIBRARY_PATH: "/untrusted",
      DYLD_INSERT_LIBRARIES: "untrusted.dylib",
      PYTHONPATH: "/untrusted-python",
      PYTHONSTARTUP: "untrusted.py",
      RUBYOPT: "-runtrusted",
      PERL5OPT: "-Muntrusted",
    };
    expect(scrubbedEnv(original)).toEqual({
      PATH: "/bin",
      TEMP: "/tmp",
      SystemRoot: "C:/Windows",
      LANG: "en_US.UTF-8",
    });
    expect(original.NODE_OPTIONS).toBe("--require unwanted.js");
  });

  it("drops credential-looking keys and keeps the rest", () => {
    const env = scrubbedEnv({
      PATH: "/bin",
      HOME: "/home/u",
      OPENAI_API_KEY: "x",
      GITHUB_TOKEN: "x",
      AWS_SECRET_ACCESS_KEY: "x",
      DB_PASSWORD: "x",
      NPM_CONFIG_AUTH: "x",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/u" });
  });

  it("keeps the address of the ssh agent, which git push and ssh need", () => {
    const env = { SSH_AUTH_SOCK: "/private/tmp/agent/Listeners" };
    expect(scrubbedEnv({ ...env, NPM_AUTH: "x" })).toEqual(env);
  });
});
