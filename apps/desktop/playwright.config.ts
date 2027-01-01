import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "e2e",
	globalSetup: "./e2e/sync.ts",
	testMatch: "*.e2e.ts",
	timeout: 30_000,
	fullyParallel: Boolean(process.env.CI),
	workers: process.env.CI ? 2 : 1,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [["list"], ["github"]] : "list",
	use: { trace: "retain-on-failure" },
	outputDir: "test-results",
});
