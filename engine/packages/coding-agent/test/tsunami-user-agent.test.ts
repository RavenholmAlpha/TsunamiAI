import { describe, expect, it } from "vitest";
import { getTsunamiUserAgent } from "../src/utils/tsunami-user-agent.ts";

describe("getTsunamiUserAgent", () => {
	it("formats the user agent expected by pi.dev", () => {
		const runtime = process.versions.bun ? `bun/${process.versions.bun}` : `node/${process.version}`;
		const userAgent = getTsunamiUserAgent("1.2.3");

		expect(userAgent).toBe(`tsunami/1.2.3 (${process.platform}; ${runtime}; ${process.arch})`);
		expect(userAgent).toMatch(/^tsunami\/[^\s()]+ \([^;()]+;\s*[^;()]+;\s*[^()]+\)$/);
	});
});
