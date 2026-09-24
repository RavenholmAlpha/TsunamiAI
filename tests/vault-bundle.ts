import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-bundle-"));
process.env.TSUNAMI_VAULT_DIST = path.resolve("dist-electron/vault-bundle.cjs");
const adapter = new VaultAdapter(path.join(root, "data"));
try {
  const status = adapter.initialize();
  assert.equal(status.available, true, status.message);
  const memory = adapter.remember({
    projectId: "proj_bundle",
    key: "vault.bundle",
    content: "embedded",
    confidence: 0.9,
  });
  assert.equal(memory.source, "vault");
  assert.equal(
    adapter.recall({ projectId: "proj_bundle" })[0]?.content,
    "embedded",
  );
  console.log(
    JSON.stringify({
      ok: true,
      status: status.message,
      source: memory.source,
      externalId: memory.externalId,
    }),
  );
} finally {
  adapter.close();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
