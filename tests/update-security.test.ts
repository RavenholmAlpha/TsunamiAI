import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readUrl, UpdateManager } from "../src/runtime/update-manager.js";

const roots: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise((resolve) => server.close(resolve));
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function serve(body: string): Promise<string> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return `http://127.0.0.1:${port}/manifest.json`;
}

async function dataDir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-upd-sec-"));
  roots.push(root);
  return root;
}

const unsigned = {
  version: "9.9.9",
  url: "https://example.invalid/a.exe",
  sha256: "a".repeat(64),
};

describe("update security", () => {
  it.each([
    null,
    [],
    42,
    { ...unsigned, version: "9007199254740992.1.0" },
    { ...unsigned, version: "1.0." + "9".repeat(309) },
    { ...unsigned, notes: {} },
    { ...unsigned, signature: [1, 2, 3] },
  ])("rejects malformed or unsafe manifest %j", async (manifest) => {
    const manager = new UpdateManager(await dataDir());
    const result = await manager.check(await serve(JSON.stringify(manifest)));
    expect(result.phase).toBe("failed");
    expect(result.error).toBe("Update manifest is invalid");
  });
  it("refuses file: and remote http: sources", async () => {
    const dir = await dataDir();
    const file = path.join(dir, "m.json");
    await fs.writeFile(file, "{}", "utf8");
    await expect(readUrl(pathToFileURL(file).href)).rejects.toThrow(/https/);
    await expect(readUrl("http://example.com/m.json")).rejects.toThrow(/https/);
  });

  it("refuses manifests when a signature is required but no key exists", async () => {
    const url = await serve(JSON.stringify(unsigned));
    const manager = new UpdateManager(await dataDir(), "0.1.0", {
      requireSignature: true,
    });
    const state = await manager.check(url);
    expect(state.phase).toBe("failed");
    expect(state.error).toMatch(/signing key/);
  });

  it("accepts only manifests signed by the configured key", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const signature = crypto
      .sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey)
      .toString("base64");
    const options = { manifestPublicKey: pem, requireSignature: true };

    const good = new UpdateManager(await dataDir(), "0.1.0", options);
    expect(
      (
        await good.check(
          await serve(JSON.stringify({ ...unsigned, signature })),
        )
      ).phase,
    ).toBe("available");

    const tampered = new UpdateManager(await dataDir(), "0.1.0", options);
    const state = await tampered.check(
      await serve(
        JSON.stringify({ ...unsigned, version: "9.9.10", signature }),
      ),
    );
    expect(state.phase).toBe("failed");
    expect(state.error).toMatch(/signature is invalid/);

    const missing = new UpdateManager(await dataDir(), "0.1.0", options);
    expect(
      (await missing.check(await serve(JSON.stringify(unsigned)))).error,
    ).toMatch(/signature is missing/);
  });
});
