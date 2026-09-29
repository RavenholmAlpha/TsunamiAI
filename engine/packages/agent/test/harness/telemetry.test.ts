import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTypedSpanStarter, NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@tsunami/telemetry";
import { describe, expect, expectTypeOf, it } from "vitest";
import { renderAgentTelemetrySchemaMarkdown } from "../../scripts/generate-telemetry-docs.ts";
import { BACKGROUND_CONTEXT, withTelemetryContext } from "../../src/harness/context.ts";
import {
	AGENT_TELEMETRY_SCHEMAS,
	AI_TELEMETRY_SCHEMA,
	type AiSpanEndAttributes,
	type AiSpanStartAttributes,
	HARNESS_TELEMETRY_SCHEMA,
	type HarnessSpanEndAttributes,
	type HarnessSpanStartAttributes,
	startAiSpan,
	startHarnessSpan,
} from "../../src/harness/telemetry.ts";

describe("agent telemetry schemas", () => {
	it("serializes both schemas and generates the checked-in reference", () => {
		expect(() => JSON.stringify(AI_TELEMETRY_SCHEMA)).not.toThrow();
		expect(() => JSON.stringify(HARNESS_TELEMETRY_SCHEMA)).not.toThrow();
		expect(AGENT_TELEMETRY_SCHEMAS).toEqual([AI_TELEMETRY_SCHEMA, HARNESS_TELEMETRY_SCHEMA]);
		expect(Object.keys(HARNESS_TELEMETRY_SCHEMA.spans)).toEqual([
			"tsunami.harness.run",
			"tsunami.harness.compaction",
			"tsunami.harness.navigation",
			"tsunami.harness.checkpoint",
			"tsunami.harness.turn",
			"tsunami.harness.step",
			"tsunami.harness.tool",
			"tsunami.harness.hook",
			"tsunami.harness.sleep",
			"tsunami.harness.event_handler",
			"tsunami.session.write",
		]);
		const actual = readFileSync(resolve(import.meta.dirname, "../../docs/telemetry-schema.md"), "utf8");
		expect(actual).toBe(renderAgentTelemetrySchemaMarkdown());
	});

	it("starts AI-request and harness spans through one composed typed starter", async () => {
		const startSpan = createTypedSpanStarter(NOOP_TELEMETRY_CONTEXT, AGENT_TELEMETRY_SCHEMAS);
		await startSpan(
			"tsunami.harness.step",
			{
				"tsunami.lane.name": "main",
				"tsunami.operation.id": "operation",
				"tsunami.step.kind": "assistant",
				"tsunami.step.attempt": 1,
			},
			async (stepSpan, startChildSpan) => {
				stepSpan.setAttributes({ "tsunami.step.outcome": "succeeded" });
				await startChildSpan(
					"tsunami.ai.request",
					{
						"tsunami.ai.operation": "stream",
						"tsunami.ai.provider": "provider",
						"tsunami.ai.model": "model",
						"tsunami.ai.api": "api",
						"tsunami.ai.streaming": true,
					},
					(requestSpan) => {
						requestSpan.setAttributes({ "tsunami.ai.response.stop_reason": "stop" });
					},
				);
			},
		);
	});

	it("infers exact AI start and optional end attributes", async () => {
		type Start = AiSpanStartAttributes<"tsunami.ai.request">;
		type End = AiSpanEndAttributes<"tsunami.ai.request">;
		expectTypeOf<Start>().toMatchTypeOf<{
			"tsunami.ai.operation": "stream" | "fetch_deferred" | "cancel_deferred" | "generate_images";
			"tsunami.ai.provider": string;
			"tsunami.ai.model": string;
			"tsunami.ai.api": string;
			"tsunami.ai.streaming": boolean;
			"tsunami.ai.deferred"?: boolean;
		}>();
		expectTypeOf<End["tsunami.ai.response.stop_reason"]>().toEqualTypeOf<
			"stop" | "length" | "tool_use" | "error" | "aborted" | "deferred" | undefined
		>();

		const telemetryContext: TelemetryContext = NOOP_TELEMETRY_CONTEXT;
		const context = withTelemetryContext(telemetryContext, BACKGROUND_CONTEXT);
		await startAiSpan(
			"tsunami.ai.request",
			{
				"tsunami.ai.operation": "stream",
				"tsunami.ai.provider": "provider",
				"tsunami.ai.model": "model",
				"tsunami.ai.api": "api",
				"tsunami.ai.streaming": true,
			},
			(span) => {
				span.setAttributes({ "tsunami.ai.response.stop_reason": "tool_use" });
				// @ts-expect-error tsunami.ai.request declares no span events
				span.addEvent("chunk");
			},
			context,
		);

		const compileTimeFailures = () => {
			const extraAttributes = {
				"tsunami.ai.operation": "stream",
				"tsunami.ai.provider": "provider",
				"tsunami.ai.model": "model",
				"tsunami.ai.api": "api",
				"tsunami.ai.streaming": true,
				"tsunami.ai.unknown": true,
			} as const;
			// @ts-expect-error variables with unknown attributes are rejected
			void startAiSpan("tsunami.ai.request", extraAttributes, () => {}, context);
			// @ts-expect-error missing required start attributes
			void startAiSpan("tsunami.ai.request", { "tsunami.ai.operation": "stream" }, () => {}, context);
		};
		expectTypeOf(compileTimeFailures).toBeFunction();
	});

	it("infers per-span harness literals and optional completion enrichment", async () => {
		type RunStart = HarnessSpanStartAttributes<"tsunami.harness.run">;
		type RunEnd = HarnessSpanEndAttributes<"tsunami.harness.run">;
		type WriteStart = HarnessSpanStartAttributes<"tsunami.session.write">;
		type WriteEnd = HarnessSpanEndAttributes<"tsunami.session.write">;
		expectTypeOf<RunStart["tsunami.operation.kind"]>().toEqualTypeOf<"run">();
		expectTypeOf<RunEnd["tsunami.operation.outcome"]>().toEqualTypeOf<
			"completed" | "aborted" | "failed" | "suspended" | undefined
		>();
		const writeStart = {
			"tsunami.session.id": "session",
			"tsunami.session.item_count": 2,
			"tsunami.session.item_kinds": ["entry", "value", "list"],
		} satisfies WriteStart;
		const writeEnd = {
			"tsunami.session.first_seq": 1,
			"tsunami.session.last_seq": 2,
		} satisfies WriteEnd;
		expectTypeOf(writeStart["tsunami.session.item_count"]).toEqualTypeOf<number>();
		expectTypeOf(writeEnd["tsunami.session.last_seq"]).toEqualTypeOf<number>();

		const telemetryContext: TelemetryContext = NOOP_TELEMETRY_CONTEXT;
		const context = withTelemetryContext(telemetryContext, BACKGROUND_CONTEXT);
		await startHarnessSpan(
			"tsunami.harness.run",
			{
				"tsunami.session.id": "session",
				"tsunami.lane.name": "main",
				"tsunami.operation.id": "operation",
				"tsunami.operation.kind": "run",
				"tsunami.operation.recovery": false,
			},
			(span) => {
				span.setAttributes({ "tsunami.operation.outcome": "completed" });
				span.setAttributes({});
				// @ts-expect-error the harness schema declares no span events
				span.addEvent("result");
			},
			context,
		);

		const compileTimeFailures = () => {
			const extraRunAttributes = {
				"tsunami.session.id": "session",
				"tsunami.lane.name": "main",
				"tsunami.operation.id": "operation",
				"tsunami.operation.kind": "run",
				"tsunami.operation.recovery": false,
				"tsunami.unknown": true,
			} as const;
			// @ts-expect-error variables with unknown attributes are rejected
			void startHarnessSpan("tsunami.harness.run", extraRunAttributes, () => {}, context);
			void startHarnessSpan(
				"tsunami.harness.checkpoint",
				{
					"tsunami.lane.name": "main",
					"tsunami.operation.id": "operation",
					"tsunami.checkpoint.kind": "normal",
				},
				(span) => {
					// @ts-expect-error empty end schemas reject every attribute
					span.setAttributes({ "tsunami.unknown": true });
				},
				context,
			);
			void startHarnessSpan(
				"tsunami.harness.run",
				{
					"tsunami.session.id": "session",
					"tsunami.lane.name": "main",
					"tsunami.operation.id": "operation",
					// @ts-expect-error run spans accept only the run operation kind
					"tsunami.operation.kind": "navigation",
					"tsunami.operation.recovery": false,
				},
				() => {},
				context,
			);
			// @ts-expect-error missing required run start attributes
			void startHarnessSpan("tsunami.harness.run", {}, () => {}, context);
		};
		expectTypeOf(compileTimeFailures).toBeFunction();
	});
});
