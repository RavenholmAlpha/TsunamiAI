/**
 * Bash Spawn Hook Example
 *
 * Adjusts command, cwd, and env before execution.
 *
 * Usage:
 *   tsunami -e ./bash-spawn-hook.ts
 */

import type { ExtensionAPI } from "@tsunami/coding-agent";
import { createBashTool } from "@tsunami/coding-agent";

export default function (tsunami: ExtensionAPI) {
	const cwd = process.cwd();

	const bashTool = createBashTool(cwd, {
		spawnHook: ({ command, cwd, env }) => ({
			command: `source ~/.profile\n${command}`,
			cwd,
			env: { ...env, TSUNAMI_SPAWN_HOOK: "1" },
		}),
	});

	tsunami.registerTool({
		...bashTool,
		execute: async (id, params, signal, onUpdate, _ctx) => {
			return bashTool.execute(id, params, signal, onUpdate);
		},
	});
}
