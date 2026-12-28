import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environment: "node",
    pool: "forks",
    // Cap fork concurrency on CI runners (3-4 vCPUs) and Windows so Playwright/Electron/Python/Git tests do not starve CPU.
    ...(process.env.CI
      ? { maxWorkers: 2 }
      : process.platform === "win32"
        ? { maxWorkers: 4 }
        : {}),
    // Many tests start Git, Python or the Engine dozens of times, and a Mac
    // needs 40 ms only to start a process.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
