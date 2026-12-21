import type { EventEmitter } from "node:events";
import { Client, EnvHttpProxyAgent, Pool } from "undici";

/**
 * The way that the Engine takes to another computer: through the proxy of the
 * environment, set up as in its packages/coding-agent/src/core/http-dispatcher.ts.
 */
export function environmentDispatcher(): EnvHttpProxyAgent {
  const client = (origin: string | URL, options: object) => {
    const made = new Client(origin, options as Client.Options);
    // undici reports a failure while it ends a stream as an "error" event of
    // the client, which nobody else listens to.
    (made as EventEmitter).on("error", () => {});
    return made;
  };
  return new EnvHttpProxyAgent({
    allowH2: false,
    proxyTunnel: true,
    connect: { autoSelectFamilyAttemptTimeout: 2_000 },
    clientFactory: client,
    factory: (origin, options) =>
      new Pool(origin, { ...options, factory: client }),
  });
}
