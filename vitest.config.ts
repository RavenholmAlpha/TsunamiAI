import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environment: "node",
    pool: "forks",
    // Many tests start Git, Python or the Engine dozens of times, and a Mac
    // needs 40 ms only to start a process.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
