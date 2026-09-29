import * as durable from "@tsunami/durable";
import * as environment from "@tsunami/durable/env";
import * as jsonl from "@tsunami/durable/storage/jsonl";
import * as sqlite from "@tsunami/durable/storage/sqlite";

// Keep runtime-neutral public entry points live so the browser smoke build
// catches accidental imports of Node-only adapters or built-ins.
console.log(Object.keys(durable), Object.keys(environment), Object.keys(jsonl), Object.keys(sqlite));
