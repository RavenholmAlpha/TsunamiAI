import type { AssistantMessage, ToolResultMessage, UserMessage } from "@tsunami/ai";
import type { Entry, EntryKind, Id, JsonValue, SystemMessage, ToolControl } from "../types.ts";

export type UserEntry = Entry & { kind: "tsunami.user"; model: [UserMessage]; data?: { continuation: true; from: Id } };
export type AssistantEntry = Entry & { kind: "tsunami.assistant"; model: [AssistantMessage]; data: { attempt: number } };
export type ToolResultEntry = Entry & {
	kind: "tsunami.tool_result";
	model: [ToolResultMessage];
	data: {
		details?: JsonValue;
		diagnostics?: JsonValue;
		control?: ToolControl;
		truncated?: { bytes: number; lines: number };
	};
};
export type SystemEntry = Entry & { kind: "tsunami.system"; model: [SystemMessage]; data: { baseline: boolean } };
export type NoticeEntry = Entry & { kind: "tsunami.notice"; model: [UserMessage] };
export type UsageEntry = Entry & {
	kind: "tsunami.usage";
	data: { attempt: number; usage?: AssistantMessage["usage"]; error: string };
};
export type SummaryEntry = Entry & { kind: "tsunami.summary"; model: [UserMessage]; data: { through: Id }; head: Id };
export type HandoffEntry = Entry & { kind: "tsunami.handoff"; model: [UserMessage]; head: Id };
export type ResetEntry = Entry & { kind: "tsunami.reset"; head: Id };

const coreEntry = <E extends Entry>(kind: string): EntryKind<E> =>
	Object.freeze({ kind, is: (entry: Entry | undefined): entry is E => entry?.kind === kind });

export const entries = {
	user: coreEntry<UserEntry>("tsunami.user"),
	assistant: coreEntry<AssistantEntry>("tsunami.assistant"),
	toolResult: coreEntry<ToolResultEntry>("tsunami.tool_result"),
	system: coreEntry<SystemEntry>("tsunami.system"),
	notice: coreEntry<NoticeEntry>("tsunami.notice"),
	usage: coreEntry<UsageEntry>("tsunami.usage"),
	summary: coreEntry<SummaryEntry>("tsunami.summary"),
	handoff: coreEntry<HandoffEntry>("tsunami.handoff"),
	reset: coreEntry<ResetEntry>("tsunami.reset"),
} as const;
