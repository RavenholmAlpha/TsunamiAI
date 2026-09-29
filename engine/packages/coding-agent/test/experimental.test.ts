import { afterEach, describe, expect, it } from "vitest";
import { areExperimentalFeaturesEnabled } from "../src/core/experimental.ts";

describe("areExperimentalFeaturesEnabled", () => {
	const originalTsunamiExperimental = process.env.TSUNAMI_EXPERIMENTAL;

	afterEach(() => {
		if (originalTsunamiExperimental === undefined) {
			delete process.env.TSUNAMI_EXPERIMENTAL;
		} else {
			process.env.TSUNAMI_EXPERIMENTAL = originalTsunamiExperimental;
		}
	});

	it("returns false when TSUNAMI_EXPERIMENTAL is unset", () => {
		delete process.env.TSUNAMI_EXPERIMENTAL;

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when TSUNAMI_EXPERIMENTAL is empty", () => {
		process.env.TSUNAMI_EXPERIMENTAL = "";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns true when TSUNAMI_EXPERIMENTAL is set to 1", () => {
		process.env.TSUNAMI_EXPERIMENTAL = "1";

		expect(areExperimentalFeaturesEnabled()).toBe(true);
	});

	it("returns false when TSUNAMI_EXPERIMENTAL is set to 0", () => {
		process.env.TSUNAMI_EXPERIMENTAL = "0";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when TSUNAMI_EXPERIMENTAL is set to a non-1 value", () => {
		process.env.TSUNAMI_EXPERIMENTAL = "true";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});
});
