import * as bundledTsunamiAgentCore from "@tsunami/agent-core";
import * as bundledTsunamiAiCompat from "@tsunami/ai/compat";
import * as bundledTsunamiAiOauth from "@tsunami/ai/oauth";
import * as bundledTsunamiAiProviders from "@tsunami/ai/providers/all";
import * as bundledTsunamiTui from "@tsunami/tui";
import * as bundledTypebox from "typebox";
import * as bundledTypeboxCompile from "typebox/compile";
import * as bundledTypeboxValue from "typebox/value";
// This import is safe because loader.ts exports are not re-exported from index.ts.
// Extensions can therefore import from @tsunami/coding-agent.
import * as bundledTsunamiCodingAgent from "../../index.ts";

/** Modules available to extensions in source and compiled binary runtimes. */
export const VIRTUAL_MODULES: Record<string, unknown> = {
	typebox: bundledTypebox,
	"typebox/compile": bundledTypeboxCompile,
	"typebox/value": bundledTypeboxValue,
	"@sinclair/typebox": bundledTypebox,
	"@sinclair/typebox/compile": bundledTypeboxCompile,
	"@sinclair/typebox/value": bundledTypeboxValue,
	"@tsunami/agent-core": bundledTsunamiAgentCore,
	"@tsunami/tui": bundledTsunamiTui,
	// Extensions resolve the tsunami-ai root to the compat entrypoint (a strict
	// superset of the core entrypoint): existing extensions using the old
	// global API keep working at runtime until compat is removed.
	"@tsunami/ai": bundledTsunamiAiCompat,
	"@tsunami/ai/compat": bundledTsunamiAiCompat,
	"@tsunami/ai/oauth": bundledTsunamiAiOauth,
	"@tsunami/ai/providers/all": bundledTsunamiAiProviders,
	"@tsunami/coding-agent": bundledTsunamiCodingAgent,
	"@mariozechner/pi-agent-core": bundledTsunamiAgentCore,
	"@mariozechner/pi-tui": bundledTsunamiTui,
	"@mariozechner/pi-ai": bundledTsunamiAiCompat,
	"@mariozechner/pi-ai/compat": bundledTsunamiAiCompat,
	"@mariozechner/pi-ai/oauth": bundledTsunamiAiOauth,
	"@mariozechner/pi-ai/providers/all": bundledTsunamiAiProviders,
	"@mariozechner/pi-coding-agent": bundledTsunamiCodingAgent,
};
