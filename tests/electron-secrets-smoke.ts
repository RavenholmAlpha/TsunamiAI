import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app, safeStorage } from "electron";
import { SecretStore } from "../src/runtime/secrets.js";

// Run as an Electron main process, never ELECTRON_RUN_AS_NODE. No window needed.
async function smoke(): Promise<void> {
  assert.notEqual(process.env.ELECTRON_RUN_AS_NODE, "1");
  delete process.env.TSUNAMI_ALLOW_INSECURE_SECRETS;
  await app.whenReady();
  assert.equal(
    safeStorage.isEncryptionAvailable(),
    true,
    "OS keyring unavailable",
  );
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-os-secrets-"),
  );
  try {
    const plaintext = "tsunami-local-keyring-smoke-only";
    await new SecretStore(directory).set("fixture", plaintext);
    const contents = await fs.readFile(
      path.join(directory, "secrets.json"),
      "utf8",
    );
    assert.equal(contents.includes(plaintext), false);
    const parsed = JSON.parse(contents) as { fixture: { mode: string } };
    assert.equal(parsed.fixture.mode, "electron");
    assert.equal(await new SecretStore(directory).get("fixture"), plaintext);
    await new SecretStore(directory).delete("fixture");
    assert.equal(await new SecretStore(directory).has("fixture"), false);
    console.log("Electron OS-protected credential round-trip: PASS");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

smoke()
  .then(() => app.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
