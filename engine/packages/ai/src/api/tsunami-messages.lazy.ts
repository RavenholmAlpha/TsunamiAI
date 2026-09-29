import type { ProviderStreams } from "../types.ts";
import { lazyApi } from "./lazy.ts";

export const tsunamiMessagesApi = (): ProviderStreams => lazyApi(() => import("./tsunami-messages.ts"));
