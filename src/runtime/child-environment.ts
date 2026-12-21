const SECRET_ENV =
  /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i;

/** Where the ssh agent listens; it holds no key. Windows needs no variable for it. */
const SSH_AGENT = "SSH_AUTH_SOCK";

const STARTUP_ENV = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "NPM_CONFIG_NODE_OPTIONS",
  "BASH_ENV",
  "ENV",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "RUBYLIB",
  "PERL5OPT",
  "PERL5LIB",
]);

/** Keep ambient Host credentials and interpreter startup hooks out of tool processes. */
export function scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env))
    if (
      key === SSH_AGENT ||
      (!SECRET_ENV.test(key) && !STARTUP_ENV.has(key.toUpperCase()))
    )
      out[key] = value;
  return out;
}
