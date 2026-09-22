import { defineConfig } from "@playwright/test";

/**
 * Real-stack sync suite: run through scripts/sync-e2e.sh, which boots an
 * isolated compose project on :8280 and tears it down afterwards. Never
 * point this at a real workspace.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: /sync\.spec\.ts/,
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: process.env.SYNC_BASE_URL ?? "http://localhost:8280",
  },
});
