// Vault's tsc output is CommonJS JavaScript without declaration files; the
// generated bundle is still type-checked at the adapter boundary.
// @ts-expect-error generated Vault dist has no declaration file
import { services } from "../../../vault/dist/src/core/index.js";
// @ts-expect-error generated Vault dist has no declaration file
import { closeDb } from "../../../vault/dist/src/storage/db.js";

export { services, closeDb };
