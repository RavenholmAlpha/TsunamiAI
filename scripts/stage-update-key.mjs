import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const source = process.env.TSUNAMI_UPDATE_PUBLIC_KEY_FILE;
if (!source)
  throw new Error(
    "Set TSUNAMI_UPDATE_PUBLIC_KEY_FILE to the reviewed Ed25519 update public key PEM; never use the signing private key here.",
  );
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
const out = path.resolve("dist-update", "update-public.pem");
await fs.mkdir(path.dirname(out), { recursive: true });
await fs.writeFile(out, pem, { encoding: "utf8", mode: 0o600 });
console.log(
  "Staged Ed25519 update verification public key; private keys are not accepted.",
);
