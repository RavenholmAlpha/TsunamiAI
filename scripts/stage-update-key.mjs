import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const out = path.resolve("dist-update", "update-public.pem");
const source = process.env.TSUNAMI_UPDATE_PUBLIC_KEY_FILE;
if (!source) {
  if (process.env.TSUNAMI_ALLOW_MISSING_UPDATE_KEY !== "1")
    throw new Error(
      "Set TSUNAMI_UPDATE_PUBLIC_KEY_FILE to the reviewed Ed25519 update public key PEM; never use the signing private key here. To package without a key, set TSUNAMI_ALLOW_MISSING_UPDATE_KEY=1: the app will refuse every update.",
    );
  // A key from an earlier build must not get into this package.
  await fs.rm(out, { force: true });
  console.warn(
    "No update key: TSUNAMI_UPDATE_PUBLIC_KEY_FILE is not set. The packaged app will refuse every update; new versions have to be installed by hand.",
  );
  process.exit(0);
}
const pem = await fs.readFile(path.resolve(source), "utf8");
if (!/^-----BEGIN PUBLIC KEY-----\s/.test(pem) || /PRIVATE KEY/.test(pem))
  throw new Error("Update key file must contain only an Ed25519 public key");
let key;
try {
  key = crypto.createPublicKey(pem);
} catch {
  throw new Error("Update verification public key is invalid PEM");
}
if (key.type !== "public" || key.asymmetricKeyType !== "ed25519")
  throw new Error("Update verification key must be an Ed25519 public key");
await fs.mkdir(path.dirname(out), { recursive: true });
await fs.writeFile(out, pem, "utf8");
console.log(
  "Staged Ed25519 update verification public key; private keys are not accepted.",
);
