import { bedrockProviderModule } from "@tsunami/ai/bedrock-provider";
import { registerBunOAuthFlows } from "@tsunami/ai/bun-oauth";
import { setBedrockProviderModule } from "@tsunami/ai/compat";
import { APP_NAME } from "../config.ts";

process.title = APP_NAME;
process.emitWarning = (() => {}) as typeof process.emitWarning;
registerBunOAuthFlows();
setBedrockProviderModule(bedrockProviderModule);
